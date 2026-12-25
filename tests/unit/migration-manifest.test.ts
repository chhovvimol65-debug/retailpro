import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = process.cwd();
const MIGRATIONS_DIR = path.resolve(ROOT_DIR, 'supabase/migrations');
const CONFIG_TOML_PATH = path.resolve(ROOT_DIR, 'supabase/config.toml');
const DOC_PATHS = [
  'docs/PROJECT_PROGRESS.md',
  'docs/database/MIGRATION_GUIDE.md',
  'docs/deployment/PRODUCTION_DEPLOYMENT.md',
];

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('Supabase migration manifest, CLI format & dependency order', () => {
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).sort();

  it('names every migration in strict sequential Supabase CLI format (0001_...sql) with zero gaps or duplicates', () => {
    expect(migrationFiles.length).toBeGreaterThanOrEqual(22);

    const seenVersions = new Set<number>();
    migrationFiles.forEach((file, index) => {
      const match = /^(\d{4})_([a-z0-9_]+)\.sql$/.exec(file);
      expect(
        match,
        `Invalid Supabase CLI migration filename: ${file} (expected NNNN_snake_case.sql)`,
      ).not.toBeNull();

      const version = Number(match![1]);
      expect(seenVersions.has(version), `Duplicate migration version ${version}`).toBe(false);
      seenVersions.add(version);
      expect(version, `Migration ${file} is out of sequential order`).toBe(index + 1);

      const content = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8').trim();
      expect(content.length, `Migration ${file} is empty`).toBeGreaterThan(0);
    });
  });

  it('isolates ALTER TYPE ... ADD VALUE migrations outside BEGIN/COMMIT and avoids CONCURRENTLY inside transactions', () => {
    for (const file of migrationFiles) {
      const raw = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      const sql = stripSqlComments(raw);
      const hasBegin = /\bBEGIN\s*;/i.test(sql);
      const hasCommit = /\bCOMMIT\s*;/i.test(sql);

      if (hasBegin || hasCommit) {
        expect(hasBegin && hasCommit, `Unbalanced BEGIN/COMMIT in ${file}`).toBe(true);
        expect(
          /\bCONCURRENTLY\b/i.test(sql),
          `CONCURRENTLY cannot run inside transaction in ${file}`,
        ).toBe(false);
      }

      const addValueMatches = [
        ...sql.matchAll(/ALTER\s+TYPE\s+(?:public\.)?[a-z0-9_]+\s+ADD\s+VALUE\b[\s\S]*?'([^']+)'/gi),
      ];
      if (addValueMatches.length > 0) {
        expect(
          hasBegin,
          `Enum expansion migration ${file} must not wrap ALTER TYPE ADD VALUE in BEGIN/COMMIT`,
        ).toBe(false);
        const nonAlterSql = sql.replace(/ALTER\s+TYPE\s+[^;]+;/gi, '');
        for (const m of addValueMatches) {
          const literal = m[1];
          expect(
            nonAlterSql.includes(`'${literal}'`),
            `Enum expansion migration ${file} must not reference newly added value '${literal}' in the same file (SQLSTATE 55P04)`,
          ).toBe(false);
        }
      }
    }
  });

  it('defines tables, triggers, indexes, policies, and foreign keys in valid dependency order from an empty database', () => {
    const createdTables = new Set<string>();
    const createdFuncs = new Set<string>();

    for (const file of migrationFiles) {
      const sql = stripSqlComments(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));

      for (const m of sql.matchAll(
        /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z0-9_]+)/gi,
      )) {
        if (m[1]) createdTables.add(m[1].toLowerCase());
      }
      for (const m of sql.matchAll(
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?([a-z0-9_]+)/gi,
      )) {
        if (m[1]) createdFuncs.add(m[1].toLowerCase());
      }

      for (const m of sql.matchAll(
        /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?([a-z0-9_]+)/gi,
      )) {
        const tbl = m[1]!;
        expect(
          createdTables.has(tbl.toLowerCase()),
          `${file}: ALTER TABLE references missing table '${tbl}'`,
        ).toBe(true);
      }

      for (const m of sql.matchAll(/REFERENCES\s+public\.([a-z0-9_]+)/gi)) {
        const tbl = m[1]!;
        expect(
          createdTables.has(tbl.toLowerCase()),
          `${file}: Foreign key references missing table '${tbl}'`,
        ).toBe(true);
      }

      for (const m of sql.matchAll(
        /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[a-z0-9_]+\s+ON\s+(?:public\.)?([a-z0-9_]+)/gi,
      )) {
        const tbl = m[1]!;
        expect(
          createdTables.has(tbl.toLowerCase()),
          `${file}: CREATE INDEX references missing table '${tbl}'`,
        ).toBe(true);
      }

      for (const m of sql.matchAll(/CREATE\s+POLICY\s+[a-z0-9_]+\s+ON\s+(?:public\.)?([a-z0-9_]+)/gi)) {
        const tbl = m[1]!;
        expect(
          createdTables.has(tbl.toLowerCase()),
          `${file}: CREATE POLICY references missing table '${tbl}'`,
        ).toBe(true);
      }

      for (const m of sql.matchAll(
        /CREATE\s+TRIGGER\s+[a-z0-9_]+[\s\S]*?\bON\s+(?:public\.)?([a-z0-9_]+)[\s\S]*?EXECUTE\s+FUNCTION\s+(?:public\.)?([a-z0-9_]+)/gi,
      )) {
        const tbl = m[1]!;
        const fn = m[2]!;
        expect(
          createdTables.has(tbl.toLowerCase()),
          `${file}: CREATE TRIGGER references missing table '${tbl}'`,
        ).toBe(true);
        expect(
          createdFuncs.has(fn.toLowerCase()),
          `${file}: CREATE TRIGGER references missing function '${fn}'`,
        ).toBe(true);
      }
    }
  });

  it('registers all phase seed scripts in supabase/config.toml and documents every migration across progress, migration, and deployment docs', () => {
    const configToml = fs.readFileSync(CONFIG_TOML_PATH, 'utf8');
    for (const seedFile of [
      './seed.sql',
      './seed_phase3.sql',
      './seed_phase4.sql',
      './seed_phase5.sql',
      './seed_phase6.sql',
      './seed_phase7.sql',
    ]) {
      expect(
        configToml.includes(seedFile),
        `supabase/config.toml [db.seed] missing '${seedFile}'`,
      ).toBe(true);
    }

    const docContents = DOC_PATHS.map((relPath) => ({
      relPath,
      text: fs.readFileSync(path.resolve(ROOT_DIR, relPath), 'utf8'),
    }));

    for (const file of migrationFiles) {
      for (const doc of docContents) {
        expect(
          doc.text.includes(file),
          `${doc.relPath} is missing migration reference '${file}'`,
        ).toBe(true);
      }
    }
  });

  it('replaces consume_waybill_ai_daily_quota in 0038 without ambiguous usage_date ON CONFLICT (SQLSTATE 42702)', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0038_fix_waybill_ai_quota_ambiguous_usage_date.sql'),
      'utf8',
    );
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.consume_waybill_ai_daily_quota');
    expect(sql).toContain('SET search_path = public, pg_temp');
    expect(sql).toContain('#variable_conflict use_column');
    expect(sql).toContain('ON CONFLICT ON CONSTRAINT waybill_ai_daily_usage_pkey DO NOTHING');
    expect(stripSqlComments(sql)).not.toMatch(/ON\s+CONFLICT\s*\(\s*usage_date\s*,/i);
    expect(sql).toContain('REVOKE EXECUTE ON FUNCTION public.consume_waybill_ai_daily_quota(UUID, DATE)');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.consume_waybill_ai_daily_quota(UUID, DATE)');
  });

  it('adds Facebook name columns in 0039 and drops 25-arg confirm_pos_checkout before recreating 26-arg RPC', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0039_cod_invoices_fb_name_and_linked_waybills.sql'),
      'utf8',
    );
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS facebook_name TEXT NULL');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS recipient_fb_name_snapshot TEXT NULL');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS recipient_fb_name TEXT NULL');
    expect(sql).toContain('DROP FUNCTION IF EXISTS public.confirm_pos_checkout');
    expect(sql).toContain('p_recipient_fb_name TEXT DEFAULT NULL');
    expect(sql).toContain('SET search_path = public, pg_temp');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.confirm_pos_checkout(');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(');
  });

  it('adds receipt audit columns in 0040, enforces linked p_sale_id, and updates waybill_image_file_id on edit', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0040_cod_waybill_linkage_receipt_tracking.sql'),
      'utf8',
    );
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ NULL');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS received_by UUID NULL REFERENCES public.user_profiles(id)');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS received_note TEXT NULL');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_courier_shipments_received_at');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.attach_courier_waybill_atomic');
    expect(sql).toContain('IF p_sale_id IS NULL THEN');
    expect(sql).toContain('IF p_update_sale_id AND p_sale_id IS NULL THEN');
    expect(sql).toContain("WHEN v_payload ? 'waybill_image_file_id' THEN");
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(');
  });

  it('syncs variant WAC from opening/adjustment stock and backfills COGS in 0041 while preserving service_role-only grants', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0041_sync_wac_from_opening_stock_and_backfill_cogs.sql'),
      'utf8',
    );
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.apply_stock_movement');
    expect(sql).toContain("p_movement_type IN ('OPENING_STOCK', 'ADJUSTMENT_IN', 'COUNT_SURPLUS')");
    expect(sql).toContain('UPDATE public.product_variants');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.confirm_pos_checkout');
    expect(sql).toContain('v_effective_cost_wac');
    expect(sql).toContain('UPDATE public.sale_items si');
    expect(sql).toContain('UPDATE public.sales_return_items sri');
    expect(sql).toContain('REVOKE EXECUTE ON FUNCTION public.apply_stock_movement(');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.apply_stock_movement(');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.confirm_pos_checkout(');
  });

  it('hardens apply_stock_movement search_path to public, pg_temp in 0042 via metadata-only ALTER FUNCTION', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0042_harden_apply_stock_movement_search_path.sql'),
      'utf8',
    );
    expect(sql).toContain('ALTER FUNCTION public.apply_stock_movement(');
    expect(sql).toContain('SET search_path = public, pg_temp');
    expect(stripSqlComments(sql)).not.toMatch(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION/i);
  });

  it('creates service_role-only atomic COD received/not-received RPCs in 0043', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0043_atomic_cod_received_and_not_received.sql'),
      'utf8',
    );
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.mark_cod_received_atomic');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.mark_cod_not_received_atomic');
    expect(sql).toContain('SET search_path = public, pg_temp');
    expect(sql).toContain('REVOKE EXECUTE ON FUNCTION public.mark_cod_received_atomic(');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.mark_cod_received_atomic(');
    expect(sql).toContain('REVOKE EXECUTE ON FUNCTION public.mark_cod_not_received_atomic(');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.mark_cod_not_received_atomic(');
  });

  it('validates waybill_image_file_id integrity and ownership in 0044 while preserving service_role-only grants', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0044_validate_waybill_image_file_id.sql'),
      'utf8',
    );
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.attach_courier_waybill_atomic');
    expect(sql).toContain('FROM public.file_metadata');
    expect(sql).toContain("v_file.entity_type IS DISTINCT FROM 'COURIER_WAYBILL'");
    expect(sql).toContain('cs.waybill_image_file_id = v_waybill_image_file_id');
    expect(sql).toContain('SET search_path = public, pg_temp');
    expect(sql).toContain('REVOKE EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(');
  });

  it('adds per-provider auto-link settings and gates attach_courier_waybill_atomic in 0045', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0045_provider_aware_waybill_scanning.sql'),
      'utf8',
    );
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS waybill_auto_link_provider_codes');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.attach_courier_waybill_atomic');
    expect(sql).toContain('v_auto_link_enabled');
    expect(sql).toContain('SET search_path = public, pg_temp');
    expect(sql).toContain('REVOKE EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(');
  });

  it('adds nullable products.image_file_id and image_url plus partial indexes in 0046', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0046_product_images_and_file_links.sql'),
      'utf8',
    );
    expect(sql).toContain('ALTER TABLE public.products');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS image_file_id UUID REFERENCES public.file_metadata(id) ON DELETE SET NULL');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS image_url TEXT');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_products_image_file_id');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_product_variants_image_file_id');
  });
});
