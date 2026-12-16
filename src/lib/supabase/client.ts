import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  formatMissingSupabaseConfigMessage,
  isMaskedOrMalformedSupabaseKey,
  isSecretSupabaseKey,
  resolvePublicSupabaseFromRecord,
  type BrowserSupabaseConfigIssue,
} from '@/src/lib/supabase/public-env';
import type { Locale } from '@/src/types/domain';

export type { BrowserSupabaseConfigIssue };

interface PublicSupabaseConfig {
  url: string;
  anonKey: string;
}

export interface BrowserSupabaseConfigDiagnostics {
  reason: BrowserSupabaseConfigIssue | null;
  missingKeys: string[];
  endpointHttpStatus: number | null;
}

let browserClient: SupabaseClient | null = null;
let runtimeConfig: PublicSupabaseConfig | null = null;
let lastDiagnostics: BrowserSupabaseConfigDiagnostics = {
  reason: null,
  missingKeys: [],
  endpointHttpStatus: null,
};
let pendingConfigRequest: Promise<PublicSupabaseConfig | null> | null = null;

function getEmbeddedEnvConfig(): PublicSupabaseConfig | null {
  const resolved = resolvePublicSupabaseFromRecord({
    VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
    VITE_SUPABASE_ANON_KEY: import.meta.env.VITE_SUPABASE_ANON_KEY,
    VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  });

  if (resolved.supabaseUrl && resolved.supabaseAnonKey) {
    lastDiagnostics = { reason: null, missingKeys: [], endpointHttpStatus: null };
    return { url: resolved.supabaseUrl, anonKey: resolved.supabaseAnonKey };
  }

  if (resolved.hasMisconfiguredSecretKey) {
    lastDiagnostics = {
      reason: 'SECRET_KEY_IN_PUBLIC_ENV',
      missingKeys: resolved.missingKeys,
      endpointHttpStatus: null,
    };
  } else if (resolved.hasMaskedKeyPlaceholder) {
    lastDiagnostics = {
      reason: 'MASKED_KEY_PLACEHOLDER',
      missingKeys: resolved.missingKeys,
      endpointHttpStatus: null,
    };
  }

  return null;
}

const PUBLIC_CONFIG_STORAGE_KEY = 'retailpro_public_supabase_config';

function readCachedRuntimeConfig(): PublicSupabaseConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PUBLIC_CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { url?: unknown; anonKey?: unknown };
    if (
      typeof parsed.url === 'string' &&
      typeof parsed.anonKey === 'string' &&
      /^https?:\/\//i.test(parsed.url.trim()) &&
      parsed.anonKey.trim().length > 0 &&
      !isSecretSupabaseKey(parsed.anonKey) &&
      !isMaskedOrMalformedSupabaseKey(parsed.anonKey)
    ) {
      return { url: parsed.url.trim(), anonKey: parsed.anonKey.trim() };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function writeCachedRuntimeConfig(cfg: PublicSupabaseConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PUBLIC_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage write errors
  }
}

function resolveActiveConfig(): PublicSupabaseConfig | null {
  if (runtimeConfig) return runtimeConfig;
  const embedded = getEmbeddedEnvConfig();
  if (embedded) return embedded;
  const cached = readCachedRuntimeConfig();
  if (cached) {
    runtimeConfig = cached;
    lastDiagnostics = { reason: null, missingKeys: [], endpointHttpStatus: null };
    return cached;
  }
  return null;
}

export function getBrowserSupabaseConfigIssue(): BrowserSupabaseConfigIssue | null {
  if (resolveActiveConfig()) return null;
  return lastDiagnostics.reason ?? 'MISSING_PUBLIC_CONFIG';
}

export function getBrowserSupabaseConfigDiagnostics(): BrowserSupabaseConfigDiagnostics {
  if (resolveActiveConfig()) {
    return {
      reason: null,
      missingKeys: [],
      endpointHttpStatus: null,
    };
  }
  return {
    reason: lastDiagnostics.reason ?? 'MISSING_PUBLIC_CONFIG',
    missingKeys: lastDiagnostics.missingKeys,
    endpointHttpStatus: lastDiagnostics.endpointHttpStatus,
  };
}

export function getBrowserSupabaseConfigErrorMessage(locale: Locale): string {
  const diag = getBrowserSupabaseConfigDiagnostics();
  return formatMissingSupabaseConfigMessage({
    locale,
    reason: diag.reason,
    missingKeys: diag.missingKeys,
    endpointHttpStatus: diag.endpointHttpStatus,
  });
}

export function isBrowserSupabaseConfigured(): boolean {
  return Boolean(resolveActiveConfig());
}

export function getBrowserSupabaseClient(): SupabaseClient | null {
  const cfg = resolveActiveConfig();
  if (!cfg) {
    return null;
  }
  if (!browserClient) {
    browserClient = createClient(cfg.url, cfg.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return browserClient;
}

export async function ensureBrowserSupabaseClient(): Promise<SupabaseClient | null> {
  const existing = getBrowserSupabaseClient();
  if (existing) {
    return existing;
  }

  if (!pendingConfigRequest) {
    pendingConfigRequest = (async () => {
      try {
        const res = await fetch('/api/auth/public-config', {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          lastDiagnostics = {
            reason:
              lastDiagnostics.reason === 'SECRET_KEY_IN_PUBLIC_ENV'
                ? 'SECRET_KEY_IN_PUBLIC_ENV'
                : 'ENDPOINT_UNREACHABLE',
            missingKeys: [
              'VITE_SUPABASE_URL / SUPABASE_URL',
              'VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY',
            ],
            endpointHttpStatus: res.status,
          };
          return null;
        }
        const payload = (await res.json()) as {
          ok?: boolean;
          configured?: boolean;
          reason?: BrowserSupabaseConfigIssue | null;
          missingKeys?: string[];
          supabaseUrl?: string | null;
          supabaseAnonKey?: string | null;
        };
        if (
          payload.ok &&
          payload.configured &&
          payload.supabaseUrl?.trim() &&
          payload.supabaseAnonKey?.trim() &&
          !isSecretSupabaseKey(payload.supabaseAnonKey) &&
          !isMaskedOrMalformedSupabaseKey(payload.supabaseAnonKey)
        ) {
          lastDiagnostics = {
            reason: null,
            missingKeys: [],
            endpointHttpStatus: null,
          };
          runtimeConfig = {
            url: payload.supabaseUrl.trim(),
            anonKey: payload.supabaseAnonKey.trim(),
          };
          writeCachedRuntimeConfig(runtimeConfig);
          return runtimeConfig;
        }
        lastDiagnostics = {
          reason: payload.reason ?? lastDiagnostics.reason ?? 'MISSING_PUBLIC_CONFIG',
          missingKeys: Array.isArray(payload.missingKeys) ? payload.missingKeys : [],
          endpointHttpStatus: null,
        };
        return null;
      } catch {
        lastDiagnostics = {
          reason:
            lastDiagnostics.reason === 'SECRET_KEY_IN_PUBLIC_ENV'
              ? 'SECRET_KEY_IN_PUBLIC_ENV'
              : 'ENDPOINT_UNREACHABLE',
          missingKeys: [
            'VITE_SUPABASE_URL / SUPABASE_URL',
            'VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY',
          ],
          endpointHttpStatus: null,
        };
        return null;
      } finally {
        pendingConfigRequest = null;
      }
    })();
  }

  await pendingConfigRequest;
  return getBrowserSupabaseClient();
}
