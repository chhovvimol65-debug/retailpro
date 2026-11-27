import { createClient, type SupabaseClient } from '@supabase/supabase-js';

interface PublicSupabaseConfig {
  url: string;
  anonKey: string;
}

export type BrowserSupabaseConfigIssue =
  | 'SECRET_KEY_IN_PUBLIC_ENV'
  | 'MISSING_PUBLIC_CONFIG';

let browserClient: SupabaseClient | null = null;
let runtimeConfig: PublicSupabaseConfig | null = null;
let lastConfigIssue: BrowserSupabaseConfigIssue | null = null;
let pendingConfigRequest: Promise<PublicSupabaseConfig | null> | null = null;

function isSecretSupabaseKeyBrowser(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('sb_secret_')) return true;
  const parts = trimmed.split('.');
  if (parts.length === 3 && parts[1]) {
    try {
      const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
      const payload = JSON.parse(atob(padded)) as { role?: unknown };
      if (payload.role === 'service_role') {
        return true;
      }
    } catch {
      // Ignore malformed base64
    }
  }
  return false;
}

function getEmbeddedEnvConfig(): PublicSupabaseConfig | null {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
  if (url && anonKey) {
    if (isSecretSupabaseKeyBrowser(anonKey)) {
      lastConfigIssue = 'SECRET_KEY_IN_PUBLIC_ENV';
      return null;
    }
    lastConfigIssue = null;
    return { url, anonKey };
  }
  return null;
}

function resolveActiveConfig(): PublicSupabaseConfig | null {
  return getEmbeddedEnvConfig() ?? runtimeConfig;
}

export function getBrowserSupabaseConfigIssue(): BrowserSupabaseConfigIssue | null {
  if (resolveActiveConfig()) return null;
  return lastConfigIssue ?? 'MISSING_PUBLIC_CONFIG';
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
          lastConfigIssue = lastConfigIssue ?? 'MISSING_PUBLIC_CONFIG';
          return null;
        }
        const payload = (await res.json()) as {
          ok?: boolean;
          configured?: boolean;
          reason?: BrowserSupabaseConfigIssue | null;
          supabaseUrl?: string | null;
          supabaseAnonKey?: string | null;
        };
        if (
          payload.ok &&
          payload.configured &&
          payload.supabaseUrl?.trim() &&
          payload.supabaseAnonKey?.trim() &&
          !isSecretSupabaseKeyBrowser(payload.supabaseAnonKey)
        ) {
          lastConfigIssue = null;
          runtimeConfig = {
            url: payload.supabaseUrl.trim(),
            anonKey: payload.supabaseAnonKey.trim(),
          };
          return runtimeConfig;
        }
        lastConfigIssue = payload.reason ?? lastConfigIssue ?? 'MISSING_PUBLIC_CONFIG';
        return null;
      } catch {
        lastConfigIssue = lastConfigIssue ?? 'MISSING_PUBLIC_CONFIG';
        return null;
      } finally {
        pendingConfigRequest = null;
      }
    })();
  }

  await pendingConfigRequest;
  return getBrowserSupabaseClient();
}
