import { build } from 'esbuild';
import { resolve } from 'node:path';

// Reuse the complete API, swapping just its database and native Sharp adapters.
await build({
  entryPoints: ['worker/index.ts'], outfile: 'dist/worker.mjs',
  bundle: true, platform: 'neutral', format: 'esm', target: 'es2022',
  packages: 'external', loader: { '.sql': 'text' },
  plugins: [{
    name: 'cloudflare-runtime',
    setup(builder) {
      builder.onResolve({ filter: /\/(db|image)\.js$/ }, ({ path, importer }) => {
        if (!/[\\/](server|api)[\\/]/.test(importer)) return;
        return { path: resolve(path.endsWith('/db.js') ? 'worker/storage.ts' : 'worker/image.ts') };
      });
    }
  }]
});
