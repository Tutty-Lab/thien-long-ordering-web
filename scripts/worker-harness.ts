import { readdirSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions, type V4FetchHandler } from 'miniflare';

// Run the built Worker (`npm run build:worker -- --outdir output/worker`) on a throwaway SQLite database.
// `internet` answers whatever the Worker itself calls.
export async function startWorker(bindings: Record<string, string>, internet?: V4FetchHandler) {
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      bindings,
      ...(internet && { outboundService: internet }),
      modules: [
        { type: 'ESModule', path: 'output/worker/worker.js' },
        ...readdirSync('output/worker')
          .filter((x) => x.endsWith('.wasm'))
          .map((x) => ({ type: 'CompiledWasm' as const, path: 'output/worker/' + x })),
      ],
      compatibilityDate: '2026-06-01',
      compatibilityFlags: ['nodejs_compat'],
      durableObjects: { RESTAURANT: { className: 'Restaurant', useSQLite: true } },
    }),
  );
  const { origin } = await worker.ready;
  return { worker, root: origin + '/api/index?action=', dispose: () => worker.dispose() };
}
