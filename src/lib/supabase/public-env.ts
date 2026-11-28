import type { Locale } from '../../types/domain';

export type BrowserSupabaseConfigIssue =
  | 'SECRET_KEY_IN_PUBLIC_ENV'
  | 'MISSING_PUBLIC_CONFIG'
  | 'ENDPOINT_UNREACHABLE';

export interface ResolvedPublicSupabaseEnv {
  supabaseUrl: string;
  supabaseAnonKey: string;
  hasMisconfiguredSecretKey: boolean;
  missingKeys: string[];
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

export function resolvePublicSupabaseFromRecord(
  env: Record<string, string | undefined>,
): ResolvedPublicSupabaseEnv {
  const urlCandidates = [
    env.VITE_SUPABASE_URL?.trim() ?? '',
    env.SUPABASE_URL?.trim() ?? '',
    env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? '',
  ].filter(Boolean);

  const keyCandidates = [
    env.VITE_SUPABASE_ANON_KEY?.trim() ?? '',
    env.SUPABASE_ANON_KEY?.trim() ?? '',
    env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '',
    env.SUPABASE_PUBLISHABLE_KEY?.trim() ?? '',
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? '',
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '',
  ].filter(Boolean);

  const supabaseUrl = urlCandidates[0] ?? '';
  const supabaseAnonKey = keyCandidates.find((k) => !isSecretSupabaseKey(k)) ?? '';
  const hasMisconfiguredSecretKey =
    keyCandidates.length > 0 && !supabaseAnonKey && keyCandidates.some((k) => isSecretSupabaseKey(k));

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
    missingKeys,
  };
}

export function formatMissingSupabaseConfigMessage(params: {
  locale: Locale;
  reason: BrowserSupabaseConfigIssue | null;
  missingKeys?: string[];
  endpointHttpStatus?: number | null;
}): string {
  const { locale, reason, missingKeys = [], endpointHttpStatus } = params;

  if (reason === 'SECRET_KEY_IN_PUBLIC_ENV') {
    return locale === 'km'
      ? 'ការកំណត់ VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY កំពុងប្រើ service_role secret key។ សូមប្តូរទៅជា Public anon key ពី Supabase Dashboard → Project Settings → API។'
      : 'VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY is set to a service_role secret key. Replace it with your public anon key from Supabase Dashboard → Project Settings → API.';
  }

  const keyList =
    missingKeys.length > 0
      ? missingKeys.join(', ')
      : 'VITE_SUPABASE_URL / SUPABASE_URL, VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY';

  if (reason === 'ENDPOINT_UNREACHABLE') {
    const statusLabel = endpointHttpStatus ? ` (HTTP ${endpointHttpStatus})` : '';
    return locale === 'km'
      ? `មិនអាចទាញការកំណត់ Supabase ពី /api/auth/public-config${statusLabel} បានទេ។ សូមពិនិត្យ Environment Variables ក្នុង Vercel (Production/Preview): ${keyList} រួច Redeploy។`
      : `Unable to load Supabase config from /api/auth/public-config${statusLabel}. Check Vercel Environment Variables (Production/Preview): ${keyList}, then redeploy.`;
  }

  return locale === 'km'
    ? `ខ្វះ Environment Variable សម្រាប់ Supabase: ${keyList}។ សូមបន្ថែមក្នុង Vercel → Project Settings → Environment Variables (Production & Preview) រួច Redeploy។`
    : `Missing Supabase Environment Variable(s): ${keyList}. Add them in Vercel → Project Settings → Environment Variables (Production & Preview) and redeploy.`;
}
