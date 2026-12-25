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
