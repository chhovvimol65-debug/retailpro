import { describe, expect, it } from 'vitest';
import {
  formatMissingSupabaseConfigMessage,
  isSecretSupabaseKey,
  resolvePublicSupabaseFromRecord,
} from '@/src/lib/supabase/public-env';

function makeJwt(role: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: 'supabase', role })).toString('base64url');
  return `${header}.${payload}.sig`;
}

describe('RetailPro Supabase Public Env Fallback & Diagnostics', () => {
  it('resolves SUPABASE_* and NEXT_PUBLIC_SUPABASE_* aliases when VITE_* vars are absent', () => {
    const anonJwt = makeJwt('anon');
    const fromServerVars = resolvePublicSupabaseFromRecord({
      SUPABASE_URL: 'https://demo.supabase.co',
      SUPABASE_ANON_KEY: anonJwt,
    });
    expect(fromServerVars.supabaseUrl).toBe('https://demo.supabase.co');
    expect(fromServerVars.supabaseAnonKey).toBe(anonJwt);
    expect(fromServerVars.missingKeys).toEqual([]);

    const fromNextPublic = resolvePublicSupabaseFromRecord({
      NEXT_PUBLIC_SUPABASE_URL: 'https://vercel.supabase.co',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_123',
    });
    expect(fromNextPublic.supabaseUrl).toBe('https://vercel.supabase.co');
    expect(fromNextPublic.supabaseAnonKey).toBe('sb_publishable_demo_123');
    expect(fromNextPublic.missingKeys).toEqual([]);
  });

  it('rejects service_role JWTs and sb_secret_ keys while tracking exact missingKeys', () => {
    expect(isSecretSupabaseKey(makeJwt('service_role'))).toBe(true);
    expect(isSecretSupabaseKey('sb_secret_abc')).toBe(true);
    expect(isSecretSupabaseKey(makeJwt('anon'))).toBe(false);

    const secretOnly = resolvePublicSupabaseFromRecord({
      SUPABASE_URL: 'https://demo.supabase.co',
      VITE_SUPABASE_ANON_KEY: makeJwt('service_role'),
    });
    expect(secretOnly.hasMisconfiguredSecretKey).toBe(true);
    expect(secretOnly.supabaseAnonKey).toBe('');

    const missingBoth = resolvePublicSupabaseFromRecord({});
    expect(missingBoth.missingKeys).toEqual([
      'VITE_SUPABASE_URL / SUPABASE_URL',
      'VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY',
    ]);
  });

  it('formats actionable missing Env Key diagnostics in Khmer and English', () => {
    const kmMsg = formatMissingSupabaseConfigMessage({
      locale: 'km',
      reason: 'MISSING_PUBLIC_CONFIG',
      missingKeys: ['VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY'],
    });
    expect(kmMsg).toContain('VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY');
    expect(kmMsg).toContain('Vercel');

    const endpointEn = formatMissingSupabaseConfigMessage({
      locale: 'en',
      reason: 'ENDPOINT_UNREACHABLE',
      missingKeys: ['VITE_SUPABASE_URL / SUPABASE_URL'],
      endpointHttpStatus: 500,
    });
    expect(endpointEn).toContain('HTTP 500');
    expect(endpointEn).toContain('VITE_SUPABASE_URL / SUPABASE_URL');
  });
});
