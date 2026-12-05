import fs from 'node:fs';
import path from 'node:path';

declare const __RETAILPRO_EXPECTED_MIGRATION_COUNT__: number | undefined;
declare const __RETAILPRO_VERCEL_REGIONS__: string[] | undefined;

export interface HealthWarningInputs {
  region: string;
  expectedRegions: string[];
  upstashConfigured: boolean;
  jwtSecretConfigured: boolean;
  appliedMigrationsCount: number;
  expectedMigrationCount: number;
  nodeEnv: string;
  sentryConfigured: boolean;
}

export function getExpectedDeploymentBaseline(rootDir = process.cwd()): {
  expectedMigrationCount: number;
  expectedRegions: string[];
} {
  let expectedMigrationCount =
    typeof __RETAILPRO_EXPECTED_MIGRATION_COUNT__ === 'number' &&
    __RETAILPRO_EXPECTED_MIGRATION_COUNT__ > 0
      ? __RETAILPRO_EXPECTED_MIGRATION_COUNT__
      : 0;

  if (expectedMigrationCount === 0) {
    try {
      const migrationsDir = path.resolve(rootDir, 'supabase/migrations');
      if (fs.existsSync(migrationsDir)) {
        expectedMigrationCount = fs
          .readdirSync(migrationsDir)
          .filter((name) => /^\d+_.*\.sql$/i.test(name)).length;
      }
    } catch {
      expectedMigrationCount = 0;
    }
  }

  let expectedRegions: string[] =
    typeof __RETAILPRO_VERCEL_REGIONS__ !== 'undefined' && Array.isArray(__RETAILPRO_VERCEL_REGIONS__)
      ? __RETAILPRO_VERCEL_REGIONS__
      : [];

  if (expectedRegions.length === 0) {
    try {
      const vercelJsonPath = path.resolve(rootDir, 'vercel.json');
      if (fs.existsSync(vercelJsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf8')) as {
          regions?: unknown;
        };
        if (Array.isArray(parsed.regions)) {
          expectedRegions = parsed.regions.filter(
            (r): r is string => typeof r === 'string' && r.trim().length > 0,
          );
        }
      }
    } catch {
      expectedRegions = [];
    }
  }

  return { expectedMigrationCount, expectedRegions };
}

export function computeHealthWarnings(input: HealthWarningInputs): string[] {
  const warnings: string[] = [];

  if (
    input.expectedRegions.length > 0 &&
    !input.expectedRegions.includes(input.region)
  ) {
    warnings.push(
      `VERCEL_REGION_MISMATCH: Runtime region "${input.region}" does not match vercel.json regions [${input.expectedRegions.join(', ')}].`,
    );
  }

  if (!input.upstashConfigured) {
    warnings.push(
      'UPSTASH_NOT_CONFIGURED: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are unset; rate limiting and auth-epoch invalidation fall back to per-instance memory.',
    );
  }

  if (!input.jwtSecretConfigured) {
    warnings.push(
      'JWT_SECRET_MISSING: SUPABASE_JWT_SECRET is unset; HS256 local verification is disabled and tokens fall back to JWKS/Auth API checks.',
    );
  }

  if (
    input.expectedMigrationCount > 0 &&
    input.appliedMigrationsCount < input.expectedMigrationCount
  ) {
    warnings.push(
      `MIGRATIONS_BEHIND: Applied migration count (${input.appliedMigrationsCount}) is lower than expected (${input.expectedMigrationCount}).`,
    );
  }

  if (input.nodeEnv !== 'production') {
    warnings.push(
      `NON_PRODUCTION_NODE_ENV: NODE_ENV is "${input.nodeEnv}" instead of "production".`,
    );
  }

  if (!input.sentryConfigured) {
    warnings.push(
      'SENTRY_NOT_CONFIGURED: SENTRY_DSN is unset; server-side 5xx exception reporting is disabled.',
    );
  }

  return warnings;
}
