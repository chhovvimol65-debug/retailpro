import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppError } from '@/src/lib/errors/app-error';

export function getServerSupabaseConfigStatus(): {
  urlConfigured: boolean;
  anonKeyConfigured: boolean;
  serviceRoleConfigured: boolean;
} {
  return {
    urlConfigured: Boolean(process.env.SUPABASE_URL?.trim()),
    anonKeyConfigured: Boolean(process.env.SUPABASE_ANON_KEY?.trim()),
    serviceRoleConfigured: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
  };
}

/**
 * Server-only Supabase admin client. Never import this module into browser components.
 */
export function createServerAdminSupabaseClient(): SupabaseClient {
  if (typeof window !== 'undefined') {
    throw new AppError('AUTH_FORBIDDEN', {
      message: 'Server Supabase admin client cannot run in browser context.',
    });
  }

  const url = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceRoleKey) {
    throw new AppError('CONFIG_MISSING', {
      message: 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured on the server.',
    });
  }

  return createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export function createServerAnonSupabaseClient(accessToken?: string): SupabaseClient {
  if (typeof window !== 'undefined') {
    throw new AppError('AUTH_FORBIDDEN');
  }

  const url = process.env.SUPABASE_URL?.trim();
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey) {
    throw new AppError('CONFIG_MISSING', {
      message: 'SUPABASE_URL and SUPABASE_ANON_KEY must be configured on the server.',
    });
  }

  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    ...(accessToken
      ? {
          global: {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        }
      : {}),
  });
}
