import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '@/server';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('RetailPro Phase 8 — Security Headers, Auth Guards, Print Rules & Production Config', () => {
  it('enforces 401 AUTH_UNAUTHORIZED on GET /api/admin/reconciliation and attaches security headers', async () => {
    const res = await fetch(`${baseUrl}/api/admin/reconciliation`, {
      headers: { 'x-locale': 'km' },
    });

    expect(res.status).toBe(401);
    expect(res.headers.get('x-powered-by')).toBeNull();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('x-permitted-cross-domain-policies')).toBe('none');
    expect(res.headers.get('permissions-policy')).toBe(
      'camera=(self), microphone=(), geolocation=()',
    );

    const json = (await res.json()) as { ok: boolean; error: { code: string; message: string } };
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe('AUTH_UNAUTHORIZED');
  });

  it('rejects >1mb JSON payloads on standard routes while allowing >1mb up to 4mb on legacy /api/files/upload', async () => {
    const oversizedPayload = JSON.stringify({ data: 'x'.repeat(1_300_000) });

    const standardRes = await fetch(`${baseUrl}/api/auth/login-failed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload,
    });
    expect(standardRes.status).toBe(413);

    const uploadRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload,
    });
    // Should pass the 4mb JSON parser and fail at auth guard (401), not 413
    expect(uploadRes.status).toBe(401);
  });

  it('keeps SUPABASE_SERVICE_ROLE_KEY strictly server-only in .env.example and blocks browser client usage', () => {
    const envTemplate = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8');
    expect(envTemplate).toContain('SUPABASE_SERVICE_ROLE_KEY=');
    expect(envTemplate).not.toContain('VITE_SUPABASE_SERVICE_ROLE_KEY');

    const browserSupabase = fs.readFileSync(
      path.resolve(process.cwd(), 'src/lib/supabase/client.ts'),
      'utf8',
    );
    expect(browserSupabase).not.toContain('SERVICE_ROLE');
  });

  it('includes Khmer A4 Portrait/Landscape and Thermal 58mm/80mm print rules in src/index.css', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toContain('@page portrait-a4');
    expect(css).toContain('@page landscape-a4');
    expect(css).toContain('@page thermal-58');
    expect(css).toContain('@page thermal-80');
    expect(css).toContain('.print-thermal-58');
    expect(css).toContain('.print-thermal-80');
    expect(css).toContain('.print-modal-backdrop');
  });

  it('provides valid Vercel deployment configuration with production security headers', () => {
    const vercelRaw = fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8');
    const vercel = JSON.parse(vercelRaw) as {
      buildCommand: string;
      outputDirectory: string;
      rewrites: Array<{ source: string; destination: string }>;
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    };
    expect(vercel.buildCommand).toBe('npm run build');
    expect(vercel.outputDirectory).toBe('dist');
    expect(vercel.rewrites.some((r) => r.source === '/api/(.*)')).toBe(true);

    const rootHeaders = vercel.headers.find((h) => h.source === '/(.*)')?.headers ?? [];
    const headerMap = Object.fromEntries(rootHeaders.map((h) => [h.key, h.value]));
    expect(headerMap['X-Frame-Options']).toBe('DENY');
    expect(headerMap['X-Content-Type-Options']).toBe('nosniff');
    expect(headerMap['Strict-Transport-Security']).toContain('max-age=');
    expect(headerMap['Content-Security-Policy']).toContain("frame-ancestors 'none'");
  });
});
