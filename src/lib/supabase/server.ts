import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppError } from '@/src/lib/errors/app-error';
import {
  resolvePublicSupabaseFromRecord,
  resolveServerServiceRoleKey,
} from '@/src/lib/supabase/public-env';

export function getServerSupabaseConfigStatus(): {
  urlConfigured: boolean;
  anonKeyConfigured: boolean;
  serviceRoleConfigured: boolean;
} {
  const publicCfg = resolvePublicSupabaseFromRecord(process.env);
  return {
    urlConfigured: Boolean(publicCfg.supabaseUrl),
    anonKeyConfigured: Boolean(publicCfg.supabaseAnonKey),
    serviceRoleConfigured: Boolean(resolveServerServiceRoleKey(process.env)),
  };
}

let cachedAdminClient: { cacheKey: string; client: SupabaseClient } | null = null;
let cachedAnonClient: { cacheKey: string; client: SupabaseClient } | null = null;

/**
 * Server-only Supabase admin client. Never import this module into browser components.
 */
export function createServerAdminSupabaseClient(): SupabaseClient {
  if (typeof window !== 'undefined') {
    throw new AppError('AUTH_FORBIDDEN', {
      message: 'Server Supabase admin client cannot run in browser context.',
    });
  }

  const publicCfg = resolvePublicSupabaseFromRecord(process.env);
  const url = publicCfg.supabaseUrl;
  const serviceRoleKey = resolveServerServiceRoleKey(process.env);

  if (!url || !serviceRoleKey) {
    const missing: string[] = [];
    if (!url) missing.push('SUPABASE_URL / VITE_SUPABASE_URL');
    if (!serviceRoleKey) missing.push('SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SECRET_KEY');
    const joined = missing.join(', ');
    throw new AppError('CONFIG_MISSING', {
      messages: {
        en: `Missing server Supabase environment variable(s): ${joined}.`,
        km: `ខ្វះ Environment Variable នៅលើ Server: ${joined}។`,
      },
    });
  }

  const cacheKey = `${url}::${serviceRoleKey}`;
  if (cachedAdminClient?.cacheKey === cacheKey) {
    return cachedAdminClient.client;
  }

  const client = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  cachedAdminClient = { cacheKey, client };
  return client;
}

export function createServerAnonSupabaseClient(accessToken?: string): SupabaseClient {
  if (typeof window !== 'undefined') {
    throw new AppError('AUTH_FORBIDDEN');
  }

  const publicCfg = resolvePublicSupabaseFromRecord(process.env);
  const url = publicCfg.supabaseUrl;
  const anonKey = publicCfg.supabaseAnonKey;

  if (!url || !anonKey) {
    const missing = [...publicCfg.missingKeys];
    if (publicCfg.hasMisconfiguredSecretKey) {
      missing.push('SUPABASE_ANON_KEY (public anon key, not service_role)');
    } else if (publicCfg.hasMaskedKeyPlaceholder) {
      missing.push('SUPABASE_ANON_KEY (contains masked •••• dots instead of real key)');
    }
    const joined = missing.join(', ');
    throw new AppError('CONFIG_MISSING', {
      messages: {
        en: `Missing or invalid Supabase environment variable(s): ${joined}.`,
        km: `ខ្វះ ឬខុស Environment Variable សម្រាប់ Supabase: ${joined}។`,
      },
    });
  }

  if (!accessToken) {
    const cacheKey = `${url}::${anonKey}`;
    if (cachedAnonClient?.cacheKey === cacheKey) {
      return cachedAnonClient.client;
    }
    const client = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        flowType: 'implicit',
      },
    });
    cachedAnonClient = { cacheKey, client };
    return client;
  }

  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      flowType: 'implicit',
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}
