import { describe, expect, it } from 'vitest';
import {
  formatMissingSupabaseConfigMessage,
  getSafeSupabaseEnvKeyNames,
  isSecretSupabaseKey,
  resolvePublicSupabaseFromRecord,
  resolveServerServiceRoleKey,
} from '@/src/lib/supabase/public-env';

function makeJwt(role: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: 'supabase', role })).toString('base64url');
  return `${header}.${payload}.sig`;
}

describe('RetailPro Supabase Public Env Fallback & Diagnostics', () => {
  it('resolves SUPABASE_*, NEXT_PUBLIC_SUPABASE_*, and custom-prefixed Vercel Integration vars', () => {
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

    const fromVercelIntegration = resolvePublicSupabaseFromRecord({
      SUPABASE_URL: 'https://integration.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_vercel_456',
      SUPABASE_SECRET_KEY: 'sb_secret_should_never_be_public',
    });
    expect(fromVercelIntegration.supabaseUrl).toBe('https://integration.supabase.co');
    expect(fromVercelIntegration.supabaseAnonKey).toBe('sb_publishable_vercel_456');
    expect(fromVercelIntegration.missingKeys).toEqual([]);

    const fromPrefixedIntegration = resolvePublicSupabaseFromRecord({
      POSTGRES_URL: 'postgres://user:pass@host:5432/db',
      RETAILPRO_SUPABASE_URL: 'https://prefixed.supabase.co',
      RETAILPRO_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_prefixed_789',
    });
    expect(fromPrefixedIntegration.supabaseUrl).toBe('https://prefixed.supabase.co');
    expect(fromPrefixedIntegration.supabaseAnonKey).toBe('sb_publishable_prefixed_789');
    expect(fromPrefixedIntegration.missingKeys).toEqual([]);
  });

  it('resolves server secret key aliases (SUPABASE_SERVICE_ROLE_KEY, SUPABASE_SECRET_KEY, prefixed)', () => {
    expect(
      resolveServerServiceRoleKey({
        SUPABASE_SERVICE_ROLE_KEY: 'sr_primary',
        SUPABASE_SECRET_KEY: 'sb_secret_secondary',
      }),
    ).toBe('sr_primary');

    expect(
      resolveServerServiceRoleKey({
        SUPABASE_SECRET_KEY: 'sb_secret_vercel_integration',
      }),
    ).toBe('sb_secret_vercel_integration');

    expect(
      resolveServerServiceRoleKey({
        RETAILPRO_SUPABASE_SECRET_KEY: 'sb_secret_prefixed_integration',
      }),
    ).toBe('sb_secret_prefixed_integration');

    expect(
      getSafeSupabaseEnvKeyNames({
        RETAILPRO_SUPABASE_SECRET_KEY: 'sb_secret_hidden_value',
        SUPABASE_URL: 'https://example.supabase.co',
        UNRELATED_KEY: 'foo',
        EMPTY_SUPABASE_KEY: '   ',
      }),
    ).toEqual(['RETAILPRO_SUPABASE_SECRET_KEY', 'SUPABASE_URL']);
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

  it('formats actionable missing Env Key diagnostics with vercelEnv and detectedEnvKeys', () => {
    const kmMsg = formatMissingSupabaseConfigMessage({
      locale: 'km',
      reason: 'MISSING_PUBLIC_CONFIG',
      missingKeys: ['VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY'],
      vercelEnv: 'preview',
      detectedEnvKeys: ['SUPABASE_URL', 'SUPABASE_SECRET_KEY'],
    });
    expect(kmMsg).toContain('VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY');
    expect(kmMsg).toContain('[preview]');
    expect(kmMsg).toContain('SUPABASE_URL, SUPABASE_SECRET_KEY');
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

  it('rejects masked bullet dot placeholders (••••) and falls back or reports MASKED_KEY_PLACEHOLDER', () => {
    const anonJwt = makeJwt('anon');
    const fallbackValid = resolvePublicSupabaseFromRecord({
      VITE_SUPABASE_URL: 'https://upvgvqflvxnqhnpgoxcr.supabase.co',
      VITE_SUPABASE_ANON_KEY: '••••••••••••••••••••••••',
      SUPABASE_ANON_KEY: anonJwt,
    });
    expect(fallbackValid.supabaseAnonKey).toBe(anonJwt);
    expect(fallbackValid.hasMaskedKeyPlaceholder).toBe(false);

    const onlyMasked = resolvePublicSupabaseFromRecord({
      SUPABASE_URL: 'https://upvgvqflvxnqhnpgoxcr.supabase.co',
      VITE_SUPABASE_ANON_KEY: '••••••••••••••••••••••••',
    });
    expect(onlyMasked.supabaseAnonKey).toBe('');
    expect(onlyMasked.hasMaskedKeyPlaceholder).toBe(true);

    expect(
      resolveServerServiceRoleKey({
        SUPABASE_SERVICE_ROLE_KEY: '••••••••••••••••••••••••',
      }),
    ).toBe('');

    const maskedMsgKm = formatMissingSupabaseConfigMessage({
      locale: 'km',
      reason: 'MASKED_KEY_PLACEHOLDER',
    });
    expect(maskedMsgKm).toContain('••••');
  });
});
