import type { Locale } from '../../types/domain';

export type BrowserSupabaseConfigIssue =
  | 'SECRET_KEY_IN_PUBLIC_ENV'
  | 'MASKED_KEY_PLACEHOLDER'
  | 'MISSING_PUBLIC_CONFIG'
  | 'ENDPOINT_UNREACHABLE';

export interface ResolvedPublicSupabaseEnv {
  supabaseUrl: string;
  supabaseAnonKey: string;
  hasMisconfiguredSecretKey: boolean;
  hasMaskedKeyPlaceholder: boolean;
  missingKeys: string[];
}

export function isMaskedOrMalformedSupabaseKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (/[•*]/.test(trimmed)) return true;
  if (/[^\x21-\x7E]/.test(trimmed)) return true;
  return false;
}

function decodeBase64UrlToUtf8(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(padded, 'base64').toString('utf8');
  }
  return '';
}

export function isSecretSupabaseKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('sb_secret_')) return true;
  const parts = trimmed.split('.');
  if (parts.length === 3 && parts[1]) {
    try {
      const payloadJson = decodeBase64UrlToUtf8(parts[1]);
      if (payloadJson) {
        const payload = JSON.parse(payloadJson) as { role?: unknown };
        if (payload.role === 'service_role') {
          return true;
        }
      }
    } catch {
      // Ignore malformed JWT payloads
    }
  }
  return false;
}

const EXCLUDED_SUPABASE_URL_KEYS = new Set([
  'POSTGRES_URL',
  'POSTGRES_PRISMA_URL',
  'POSTGRES_URL_NON_POOLING',
]);

function isSafePrefixedPublicUrlKey(key: string): boolean {
  if (EXCLUDED_SUPABASE_URL_KEYS.has(key)) return false;
  return /^[A-Z0-9_]+_SUPABASE_URL$/.test(key);
}

function isSafePrefixedPublicAnonKey(key: string): boolean {
  return /^[A-Z0-9_]+_SUPABASE_(ANON|PUBLISHABLE)_KEY$/.test(key);
}

function isServerSecretKeyName(key: string): boolean {
  if (key === 'SUPABASE_SERVICE_ROLE_KEY' || key === 'SUPABASE_SECRET_KEY') {
    return true;
  }
  return /^[A-Z0-9_]+_SUPABASE_(SERVICE_ROLE|SECRET)_KEY$/.test(key);
}

export function getSafeSupabaseEnvKeyNames(
  env: Record<string, string | undefined>,
): string[] {
  return Object.entries(env)
    .filter(([key, val]) => key.includes('SUPABASE') && Boolean(val?.trim()))
    .map(([key]) => key)
    .sort();
}

export function resolveServerServiceRoleKey(
  env: Record<string, string | undefined>,
): string {
  const exactCandidates = [
    env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '',
    env.SUPABASE_SECRET_KEY?.trim() ?? '',
  ].filter((val) => Boolean(val) && !isMaskedOrMalformedSupabaseKey(val));

  const firstExact = exactCandidates[0];
  if (firstExact) {
    return firstExact;
  }

  for (const [key, value] of Object.entries(env)) {
    const trimmed = value?.trim() ?? '';
    if (trimmed && isServerSecretKeyName(key) && !isMaskedOrMalformedSupabaseKey(trimmed)) {
      return trimmed;
    }
  }

  return '';
}

export function resolvePublicSupabaseFromRecord(
  env: Record<string, string | undefined>,
): ResolvedPublicSupabaseEnv {
  const prefixedUrlCandidates = Object.entries(env)
    .filter(([key, value]) => isSafePrefixedPublicUrlKey(key) && Boolean(value?.trim()))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, value]) => value!.trim());

  const urlCandidates = [
    env.VITE_SUPABASE_URL?.trim() ?? '',
    env.SUPABASE_URL?.trim() ?? '',
    env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? '',
    ...prefixedUrlCandidates,
  ].filter((u) => Boolean(u) && !isMaskedOrMalformedSupabaseKey(u));

  const prefixedKeyCandidates = Object.entries(env)
    .filter(([key, value]) => isSafePrefixedPublicAnonKey(key) && Boolean(value?.trim()))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, value]) => value!.trim());

  const keyCandidates = [
    env.VITE_SUPABASE_ANON_KEY?.trim() ?? '',
    env.SUPABASE_ANON_KEY?.trim() ?? '',
    env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '',
    env.SUPABASE_PUBLISHABLE_KEY?.trim() ?? '',
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? '',
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '',
    ...prefixedKeyCandidates,
  ].filter(Boolean);

  const supabaseUrl = urlCandidates[0] ?? '';
  const supabaseAnonKey =
    keyCandidates.find((k) => !isSecretSupabaseKey(k) && !isMaskedOrMalformedSupabaseKey(k)) ?? '';
  const hasMisconfiguredSecretKey =
    keyCandidates.length > 0 && !supabaseAnonKey && keyCandidates.some((k) => isSecretSupabaseKey(k));
  const hasMaskedKeyPlaceholder =
    keyCandidates.length > 0 &&
    !supabaseAnonKey &&
    !hasMisconfiguredSecretKey &&
    keyCandidates.some((k) => isMaskedOrMalformedSupabaseKey(k));

  const missingKeys: string[] = [];
  if (!supabaseUrl) {
    missingKeys.push('VITE_SUPABASE_URL / SUPABASE_URL');
  }
  if (!supabaseAnonKey && !hasMisconfiguredSecretKey) {
    missingKeys.push('VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY');
  }

  return {
    supabaseUrl,
    supabaseAnonKey,
    hasMisconfiguredSecretKey,
    hasMaskedKeyPlaceholder,
    missingKeys,
  };
}

export function formatMissingSupabaseConfigMessage(params: {
  locale: Locale;
  reason: BrowserSupabaseConfigIssue | null;
  missingKeys?: string[];
  endpointHttpStatus?: number | null;
  vercelEnv?: string | null;
  detectedEnvKeys?: string[];
}): string {
  const {
    locale,
    reason,
    missingKeys = [],
    endpointHttpStatus,
    vercelEnv,
    detectedEnvKeys = [],
  } = params;

  if (reason === 'SECRET_KEY_IN_PUBLIC_ENV') {
    return locale === 'km'
      ? 'ការកំណត់ VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY កំពុងប្រើ service_role secret key។ សូមប្តូរទៅជា Public anon key ពី Supabase Dashboard → Project Settings → API។'
      : 'VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY is set to a service_role secret key. Replace it with your public anon key from Supabase Dashboard → Project Settings → API.';
  }

  if (reason === 'MASKED_KEY_PLACEHOLDER') {
    return locale === 'km'
      ? 'តម្លៃ VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY ជាចំណុចលាក់ (••••) មិនមែនជា Key ពិតទេ។ សូមចុចប៊ូតុង Copy ពី Supabase Dashboard → Project Settings → API យកមកដាក់ក្នុង Vercel រួច Redeploy។'
      : 'VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY contains masked placeholder dots (••••) instead of the real key. Copy the actual key from Supabase Dashboard → Project Settings → API into Vercel and redeploy.';
  }

  const keyList =
    missingKeys.length > 0
      ? missingKeys.join(', ')
      : 'VITE_SUPABASE_URL / SUPABASE_URL, VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY';

  const envScopeLabel = vercelEnv ? ` [${vercelEnv}]` : '';
  const detectedLabel =
    detectedEnvKeys.length > 0
      ? locale === 'km'
        ? ` (រកឃើញតែ Key៖ ${detectedEnvKeys.join(', ')})`
        : ` (Detected keys: ${detectedEnvKeys.join(', ')})`
      : '';

  if (reason === 'ENDPOINT_UNREACHABLE') {
    const statusLabel = endpointHttpStatus ? ` (HTTP ${endpointHttpStatus})` : '';
    return locale === 'km'
      ? `មិនអាចទាញការកំណត់ Supabase ពី /api/auth/public-config${statusLabel}${envScopeLabel} បានទេ។ សូមពិនិត្យ Environment Variables ក្នុង Vercel (Production/Preview): ${keyList} រួច Redeploy។`
      : `Unable to load Supabase config from /api/auth/public-config${statusLabel}${envScopeLabel}. Check Vercel Environment Variables (Production/Preview): ${keyList}, then redeploy.`;
  }

  return locale === 'km'
    ? `ខ្វះ Environment Variable សម្រាប់ Supabase${envScopeLabel}: ${keyList}។${detectedLabel} សូមបន្ថែម ឬធីក Production & Preview ក្នុង Vercel → Project Settings → Environment Variables (ឬភ្ជាប់ Supabase Integration) រួច Redeploy។`
    : `Missing Supabase Environment Variable(s)${envScopeLabel}: ${keyList}.${detectedLabel} Add or enable Production & Preview in Vercel → Project Settings → Environment Variables (or Supabase Integration) and redeploy.`;
}
