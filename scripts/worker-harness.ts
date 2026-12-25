import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions, type V4FetchHandler } from 'miniflare';

// Run the built Worker (`npm run build:worker -- --outdir output/worker`) on a throwaway SQLite database.
// `internet` answers whatever the Worker itself calls. `folder` keeps the database for the next start, and
// `script` runs in place of the built Worker.
export async function startWorker(
  bindings: Record<string, string>,
  internet?: V4FetchHandler,
  { folder, script }: { folder?: string; script?: string } = {},
) {
  const worker = new Miniflare({
    ...convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      bindings,
      ...(internet && { outboundService: internet }),
      modules: script
        ? [{ type: 'ESModule', path: 'worker.js', contents: script }]
        : [
            { type: 'ESModule', path: 'output/worker/worker.js' },
            ...readdirSync('output/worker')
              .filter((x) => x.endsWith('.wasm'))
              .map((x) => ({ type: 'CompiledWasm' as const, path: 'output/worker/' + x })),
          ],
      compatibilityDate: '2026-06-01',
      compatibilityFlags: ['nodejs_compat'],
      durableObjects: { RESTAURANT: { className: 'Restaurant', useSQLite: true } },
    }),
    ...(folder && { resourcePersistencePath: folder }),
  });
  const { origin } = await worker.ready;
  return { worker, root: origin + '/api/index?action=', dispose: () => worker.dispose() };
}

export type Options = { method?: string; body?: unknown; cookie?: string; expected?: number; etag?: string; ip?: string };
/** Calls the API and checks the status: 200, unless something else is `expected`. */
export function client(root: string) {
  async function request(action: string, { method, body, cookie, expected = 200, etag, ip }: Options = {}) {
    const verb = method ?? (body === undefined ? 'GET' : 'POST');
    const res = await fetch(root + action, {
      method: verb,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
        ...(etag ? { 'If-None-Match': etag } : {}),
        ...(ip ? { 'CF-Connecting-IP': ip } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;
    assert.equal(res.status, expected, `${verb} ${action} got ${res.status} ${data?.error ?? ''} ${data?.reason ?? ''}`);
    return { data, headers: res.headers };
  }
  return {
    request,
    call: async (action: string, options?: Options) => (await request(action, options)).data,
    cookieOf: (headers: Headers) => headers.get('set-cookie')!.split(';')[0],
  };
}

export type Row = Record<string, unknown>;
export type Sql = (text: string) => Promise<Row[]>;
const direct = `
  export class Restaurant {
    constructor(state) { this.sql = state.storage.sql; }
    async fetch(request) {
      const rows = this.sql.exec(await request.text()).toArray();
      return new Response(JSON.stringify(rows, (_, x) => x instanceof ArrayBuffer ? [...new Uint8Array(x)] : x));
    }
  }
  export default { fetch: (request, env) => env.RESTAURANT.get(env.RESTAURANT.idFromName('thien-long')).fetch(request) };`;
/** Runs SQL on the database in `folder`, in place of the API and while the built Worker is not running. */
export async function database<T>(folder: string, work: (sql: Sql) => Promise<T>) {
  const { root, dispose } = await startWorker({}, undefined, { folder, script: direct });
  try {
    return await work(async (body) => {
      const res = await fetch(root, { method: 'POST', body });
      assert.equal(res.status, 200, `${body.slice(0, 200)}: ${res.status}`);
      return (await res.json()) as Row[];
    });
  } finally {
    await dispose();
  }
}
