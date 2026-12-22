import { DurableObject } from 'cloudflare:workers';
import { Buffer } from 'node:buffer';
import { createHandler, type VercelResponse } from '../api/index.js';
import { adminConfigured } from '../server/security.js';
import { initialize, withStorage } from './storage.js';

interface Env {
  RESTAURANT: DurableObjectNamespace<Restaurant>;
  SESSION_SECRET?: string;
  ADMIN_PASSWORD?: string;
}
const fail = (error:string, status:number) => Response.json({error},{status,headers:{'Cache-Control':'no-store'}});

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (!['/api/index','/api/'].includes(url.pathname)) return fail('Not found',404);
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return fail('Origin rejected',403);
    const id = env.RESTAURANT.idFromName('thien-long');
    return env.RESTAURANT.get(id, {locationHint:'weur'}).fetch(request);
  }
} satisfies ExportedHandler<Env>;

export class Restaurant extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx,env);
    initialize(ctx.storage);
  }

  async fetch(request: Request) {
    const url = new URL(request.url);
    const query = Object.fromEntries(url.searchParams);
    const { ADMIN_PASSWORD, SESSION_SECRET } = this.env;
    const configured = adminConfigured(ADMIN_PASSWORD ?? '', SESSION_SECRET ?? '');
    if (!configured && request.method !== 'GET' && query.action !== 'logout')
      return fail('Admin not configured',503);
    const limit = ['admin-menu','admin-media','admin-posts','admin-page'].includes(query.action) ? 262144 : 65536;
    const chunks: Buffer[] = [];
    let length = 0;
    if (request.body) {
      const reader = request.body.getReader();
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        length += value.length;
        if (length > limit) { void reader.cancel(); return fail('Request too large',413); }
        chunks.push(Buffer.from(value));
      }
    }
    let body = {};
    try { if (length) body = JSON.parse(Buffer.concat(chunks).toString()); }
    catch { return fail('Invalid JSON',400); }
    const cookies = Object.fromEntries((request.headers.get('cookie') ?? '').split(/;\s*/).map(pair => pair.split('=')));
    const headers = {host:url.host,origin:request.headers.get('origin') ?? undefined,
      'x-real-ip':request.headers.get('CF-Connecting-IP') ?? 'unknown'};
    const handler = createHandler({worker:configured ? {ADMIN_PASSWORD,SESSION_SECRET} : {}});
    const output = new Headers();
    let status = 200;
    let response: Response | undefined;
    const res = {
      setHeader(name:string,value:string) { output.set(name,value); return res; },
      status(code:number) { status=code; return res; },
      json(value:unknown) {
        if (!configured && query.action==='restaurant' && status===200)
          value = {...(value as object),acceptingNow:false};
        response=Response.json(value,{status,headers:output});
        return res;
      },
      end(bytes: Uint8Array) { response=new Response(new Uint8Array(bytes),{status,headers:output}); return res; },
      get writableEnded() { return !!response; }
    };
    return this.ctx.blockConcurrencyWhile(() => withStorage(this.ctx.storage,async () => {
      await handler({method:request.method,headers,query,cookies,body},res as unknown as VercelResponse);
      return response ?? fail('Service unavailable',503);
    }));
  }
}
