import { createClient, type SupabaseClient } from '@supabase/supabase-js';

interface PublicSupabaseConfig {
  url: string;
  anonKey: string;
}

let browserClient: SupabaseClient | null = null;
let runtimeConfig: PublicSupabaseConfig | null = null;
let pendingConfigRequest: Promise<PublicSupabaseConfig | null> | null = null;

function getEmbeddedEnvConfig(): PublicSupabaseConfig | null {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
  if (url && anonKey) {
    return { url, anonKey };
  }
  return null;
}

function resolveActiveConfig(): PublicSupabaseConfig | null {
  return getEmbeddedEnvConfig() ?? runtimeConfig;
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
        if (!res.ok) return null;
        const payload = (await res.json()) as {
          ok?: boolean;
          configured?: boolean;
          supabaseUrl?: string | null;
          supabaseAnonKey?: string | null;
        };
        if (
          payload.ok &&
          payload.configured &&
          payload.supabaseUrl?.trim() &&
          payload.supabaseAnonKey?.trim()
        ) {
          runtimeConfig = {
            url: payload.supabaseUrl.trim(),
            anonKey: payload.supabaseAnonKey.trim(),
          };
          return runtimeConfig;
        }
        return null;
      } catch {
        return null;
      } finally {
        pendingConfigRequest = null;
      }
    })();
  }

  await pendingConfigRequest;
  return getBrowserSupabaseClient();
}
