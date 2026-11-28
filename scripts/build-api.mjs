import path from 'node:path';
import { build } from 'esbuild';

const rootDir = process.cwd();

await build({
  entryPoints: [path.resolve(rootDir, 'src/vercel-entry.ts')],
  outfile: path.resolve(rootDir, 'api/_app.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  packages: 'external',
  sourcemap: false,
  alias: {
    '@': rootDir,
  },
});

console.log('Built Vercel serverless API bundle: api/_app.mjs');
