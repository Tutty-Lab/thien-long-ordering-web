import { DurableObject } from 'cloudflare:workers';
import { Buffer } from 'node:buffer';
import { createHandler, type VercelResponse } from '../api/index.js';
import { adminConfigured } from '../server/security.js';
import { initialize, withStorage } from './storage.js';
import { errorBody, SECURITY_HEADERS } from '../server/errors.js';
import { deliver, hello, newsOf, type Device, type News } from '../server/push.js';
import { nextWatch, watch } from '../server/waiting.js';
import { logRequest } from '../server/logger.js';
import { parseAllowedOrigins, corsHeadersFor, CORS_METHODS, CORS_ALLOWED_HEADERS, CORS_MAX_AGE } from '../server/cors.js';

interface Env {
  RESTAURANT: DurableObjectNamespace<Restaurant>;
  SESSION_SECRET?: string;
  ADMIN_PASSWORD?: string;
  PROVISION_SECRET?: string;
  CORS_ALLOWED_ORIGINS?: string;
}
const fail = (type:string, message:string, status:number) => Response.json(errorBody(type,message),{status,headers:{'Cache-Control':'no-store',...SECURITY_HEADERS}});

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    // Health probes (no auth, no rate limit): liveness answered here, readiness forwarded to the DO.
    if (url.pathname === '/health')
      return Response.json({status:'ok',service:'thienlong-api'},{headers:{'Cache-Control':'no-store',...SECURITY_HEADERS}});
    if (url.pathname === '/health/ready')
      return env.RESTAURANT.get(env.RESTAURANT.idFromName('thien-long'), {locationHint:'weur'}).fetch(request);
    if (!['/api/index','/api/'].includes(url.pathname)) return fail('/request/not-found','Not found',404);
    const origin = request.headers.get('origin');
    const allowedOrigins = parseAllowedOrigins(env.CORS_ALLOWED_ORIGINS);
    if (origin && origin !== url.origin && !allowedOrigins.includes(origin)) return fail('/request/forbidden-origin','Origin rejected',403);
    const cors = corsHeadersFor(origin, url.origin, allowedOrigins);
    if (request.method === 'OPTIONS')
      return new Response(null, {status:204, headers:{...SECURITY_HEADERS,'Cache-Control':'no-store',...cors,'Access-Control-Allow-Methods':CORS_METHODS,'Access-Control-Allow-Headers':CORS_ALLOWED_HEADERS,'Access-Control-Max-Age':CORS_MAX_AGE}});
    const id = env.RESTAURANT.idFromName('thien-long');
    const response = await env.RESTAURANT.get(id, {locationHint:'weur'}).fetch(request);
    if (Object.keys(cors).length === 0) return response;
    const merged = new Headers(response.headers);
    for (const [key,value] of Object.entries(cors)) merged.set(key,value);
    return new Response(response.body, {status:response.status, statusText:response.statusText, headers:merged});
  }
} satisfies ExportedHandler<Env>;

export class Restaurant extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx,env);
    initialize(ctx.storage);
  }

  // In-memory request counters for this DO instance (the single instance all traffic flows through).
  // Dependency-free and off the hot path (no SQLite write per request, so cached 304s stay cheap);
  // resets when the DO is evicted/redeployed — a live snapshot, not a durable time series.
  private metrics = { startedAt: Date.now(), total: 0, status2xx: 0, status3xx: 0, status4xx: 0, status5xx: 0, rateLimited: 0, durationMsSum: 0 };
  private recordMetric(status: number, durationMs: number) {
    this.metrics.total++; this.metrics.durationMsSum += durationMs;
    if (status >= 500) this.metrics.status5xx++;
    else if (status >= 400) { this.metrics.status4xx++; if (status === 429) this.metrics.rateLimited++; }
    else if (status >= 300) this.metrics.status3xx++;
    else this.metrics.status2xx++;
  }
  metricsSnapshot(): Record<string, number> {
    const m = this.metrics;
    return { uptimeSeconds: Math.floor((Date.now()-m.startedAt)/1000), total: m.total,
      status2xx: m.status2xx, status3xx: m.status3xx, status4xx: m.status4xx, status5xx: m.status5xx,
      rateLimited: m.rateLimited, avgDurationMs: m.total ? Math.round(m.durationMsSum/m.total) : 0 };
  }

  /** Calls the phones. The guest already has the answer by then, so a slow push service holds up nobody. */
  private async announce(news: () => Promise<News[]> = async () => []) {
    await withStorage(this.ctx.storage, async () => {
      const found = await news();
      const next = await nextWatch();
      const planned = await this.ctx.storage.getAlarm();
      if (next && (planned === null || next < planned)) await this.ctx.storage.setAlarm(next);
      await deliver(found);
    });
  }
  /** Comes back for as long as an order waits for an answer. */
  async alarm() { await this.announce(watch); }

  async fetch(request: Request) {
    const startedAt = Date.now();
    const url = new URL(request.url);
    if (url.pathname === '/health/ready') {
      try { this.ctx.storage.sql.exec('SELECT 1'); return Response.json({status:'ready'},{headers:{'Cache-Control':'no-store',...SECURITY_HEADERS}}); }
      catch { return Response.json({status:'unavailable'},{status:503,headers:{'Cache-Control':'no-store',...SECURITY_HEADERS}}); }
    }
    const query = Object.fromEntries(url.searchParams);
    const { ADMIN_PASSWORD, SESSION_SECRET, PROVISION_SECRET } = this.env;
    const configured = adminConfigured(ADMIN_PASSWORD ?? '', SESSION_SECRET ?? '');
    if (!configured && request.method !== 'GET' && query.action !== 'logout')
      return fail('/service/unavailable','Admin not configured',503);
    const limit = ['admin-menu','admin-media','admin-posts','admin-page'].includes(query.action) ? 262144 : 65536;
    const chunks: Buffer[] = [];
    let length = 0;
    if (request.body) {
      const reader = request.body.getReader();
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        length += value.length;
        if (length > limit) { void reader.cancel(); return fail('/request/payload-too-large','Request too large',413); }
        chunks.push(Buffer.from(value));
      }
    }
    let body: Record<string,any> = {};
    try { if (length) body = JSON.parse(Buffer.concat(chunks).toString()); }
    catch { return fail('/request/invalid-json','Invalid JSON',400); }
    const cookies = Object.fromEntries((request.headers.get('cookie') ?? '').split(/;\s*/).map(pair => pair.split('=')));
    const headers = {host:url.host,origin:request.headers.get('origin') ?? undefined,
      'content-type':request.headers.get('content-type') ?? undefined,
      'x-request-id':request.headers.get('x-request-id') ?? undefined,
      'if-none-match':request.headers.get('if-none-match') ?? undefined,
      authorization:request.headers.get('authorization') ?? undefined,
      'x-tenant':request.headers.get('x-tenant') ?? undefined,
      'x-real-ip':request.headers.get('CF-Connecting-IP') ?? 'unknown'};
    const handler = createHandler({allowedOrigins:parseAllowedOrigins(this.env.CORS_ALLOWED_ORIGINS),metrics:()=>this.metricsSnapshot(),worker:configured ? {ADMIN_PASSWORD,SESSION_SECRET,PROVISION_SECRET} : {}});
    const output = new Headers();
    let status = 200;
    let response: Response | undefined;
    let answer: any;
    const res = {
      setHeader(name:string,value:string) { output.set(name,value); return res; },
      status(code:number) { status=code; return res; },
      json(value:unknown) {
        if (!configured && query.action==='restaurant' && status===200)
          value = {...(value as object),acceptingNow:false,closedReason:'off',opensAt:null,orderAhead:0};
        answer=value;
        response=status===304?new Response(null,{status,headers:output}):Response.json(value,{status,headers:output});
        return res;
      },
      end(bytes: Uint8Array) { response=new Response(new Uint8Array(bytes),{status,headers:output}); return res; },
      get writableEnded() { return !!response; }
    };
    const finalResponse = await this.ctx.blockConcurrencyWhile(() => withStorage(this.ctx.storage,async () => {
      await handler({method:request.method,headers,query,cookies,body},res as unknown as VercelResponse);
      return response ?? fail('/service/unavailable','Service unavailable',503);
    }));
    const { action } = query;
    // 201 only: a repeated request answers 200 and has been announced before.
    if (request.method === 'POST' && finalResponse.status === 201) {
      if (action === 'orders' || action === 'reservations') this.ctx.waitUntil(this.announce(() => newsOf(action, answer.id)));
      if ((action === 'admin-push' || action === 'super-push') && body.hello) this.ctx.waitUntil(this.announce(async () => [hello(body as Device, action === 'super-push')]));
    }
    // Other opening hours, or an order that waits again: its times are new as well.
    if (['admin-settings', 'admin-orders', 'admin-reservations'].includes(action) && request.method !== 'GET' && finalResponse.ok) this.ctx.waitUntil(this.announce());
    this.recordMetric(finalResponse.status, Date.now()-startedAt);
    logRequest({requestId:finalResponse.headers.get('X-Request-ID') ?? '',method:request.method ?? '',action:query.action ?? '',status:finalResponse.status,durationMs:Date.now()-startedAt,ip:request.headers.get('CF-Connecting-IP') ?? undefined});
    return finalResponse;
  }
}
