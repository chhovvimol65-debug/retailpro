import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const rootDir = process.cwd();

const migrationsDir = path.resolve(rootDir, 'supabase/migrations');
const expectedMigrationCount = fs.existsSync(migrationsDir)
  ? fs.readdirSync(migrationsDir).filter((name) => /^\d+_.*\.sql$/i.test(name)).length
  : 0;

let vercelRegions = [];
const vercelConfigPath = path.resolve(rootDir, 'vercel.json');
if (fs.existsSync(vercelConfigPath)) {
  const parsed = JSON.parse(fs.readFileSync(vercelConfigPath, 'utf8'));
  if (Array.isArray(parsed.regions)) {
    vercelRegions = parsed.regions.filter((r) => typeof r === 'string' && r.trim().length > 0);
  }
}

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
  define: {
    __RETAILPRO_EXPECTED_MIGRATION_COUNT__: JSON.stringify(expectedMigrationCount),
    __RETAILPRO_VERCEL_REGIONS__: JSON.stringify(vercelRegions),
  },
});

console.log('Built Vercel serverless API bundle: api/_app.mjs');
