import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/src/i18n';
import { apiFetch, registerSessionRevokedHandler } from '@/src/lib/api/client';
import {
  ensureBrowserSupabaseClient,
  getBrowserSupabaseClient,
  getBrowserSupabaseConfigIssue,
} from '@/src/lib/supabase/client';
import type { AuthUserProfile, Locale, PermissionKey, ThemeMode } from '@/src/types/domain';

interface AuthContextValue {
  loading: boolean;
  needsAdminSetup: boolean;
  isPasswordRecovery: boolean;
  accessToken: string | null;
  profile: AuthUserProfile | null;
  effectivePermissions: PermissionKey[];
  authError: string | null;
  clearPasswordRecovery: () => void;
  refreshBootstrapStatus: () => Promise<void>;
  refreshSessionProfile: () => Promise<void>;
  updatePreferences: (prefs: {
    preferredLocale?: Locale;
    preferredTheme?: ThemeMode;
  }) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  hasPermission: (key: PermissionKey) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function detectDeviceAndBrowser(): { deviceLabel: string; browserLabel: string } {
  const ua = navigator.userAgent;
  const deviceLabel = /Mobile|Android|iPhone|iPad/i.test(ua)
    ? /iPad|Tablet/i.test(ua)
      ? 'Tablet'
      : 'Mobile'
    : 'Desktop';

  let browserLabel = 'Browser';
  if (/Edg\//i.test(ua)) browserLabel = 'Microsoft Edge';
  else if (/Chrome\//i.test(ua)) browserLabel = 'Google Chrome';
  else if (/Firefox\//i.test(ua)) browserLabel = 'Mozilla Firefox';
  else if (/Safari\//i.test(ua)) browserLabel = 'Apple Safari';

  return { deviceLabel, browserLabel };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { locale, messages } = useI18n();
  const [loading, setLoading] = useState(true);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthUserProfile | null>(null);
  const [effectivePermissions, setEffectivePermissions] = useState<PermissionKey[]>([]);
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshBootstrapStatus = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: true; needsAdminSetup: boolean }>(
        '/api/auth/bootstrap-status',
        { locale },
      );
      setNeedsAdminSetup(res.needsAdminSetup);
    } catch {
      setNeedsAdminSetup(false);
    }
  }, [locale]);

  const registerAndLoadProfile = useCallback(
    async (token: string) => {
      const { deviceLabel, browserLabel } = detectDeviceAndBrowser();
      const res = await apiFetch<{
        ok: true;
        profile: AuthUserProfile;
        effectivePermissions: PermissionKey[];
      }>('/api/auth/sessions/register', {
        method: 'POST',
        accessToken: token,
        locale,
        body: { deviceLabel, browserLabel },
      });
      setProfile(res.profile);
      setEffectivePermissions(res.effectivePermissions);
      setAuthError(null);
    },
    [locale],
  );

  const signOut = useCallback(async () => {
    const supabase = getBrowserSupabaseClient();
    if (accessToken) {
      try {
        await apiFetch('/api/auth/sessions/revoke-current', {
          method: 'POST',
          accessToken,
          locale,
        });
      } catch {
        // Proceed with client sign-out even if server session was already revoked
      }
    }
    if (supabase) {
      await supabase.auth.signOut();
    }
    setAccessToken(null);
    setProfile(null);
    setEffectivePermissions([]);
  }, [accessToken, locale]);

  useEffect(() => {
    return registerSessionRevokedHandler(() => {
      const supabase = getBrowserSupabaseClient();
      if (supabase) {
        void supabase.auth.signOut();
      }
      setAccessToken(null);
      setProfile(null);
      setEffectivePermissions([]);
      setAuthError(messages.errors.AUTH_SESSION_REVOKED);
    });
  }, [messages.errors.AUTH_SESSION_REVOKED]);

  useEffect(() => {
    let mounted = true;
    let unsubscribeAuth: (() => void) | null = null;

    async function init() {
      const [supabase] = await Promise.all([
        ensureBrowserSupabaseClient(),
        refreshBootstrapStatus(),
      ]);

      if (!mounted) return;

      if (!supabase) {
        setLoading(false);
        return;
      }

      const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
        if (!mounted) return;
        if (event === 'PASSWORD_RECOVERY') {
          setIsPasswordRecovery(true);
        }
        const nextToken = session?.access_token ?? null;
        setAccessToken(nextToken);
        if (nextToken) {
          void registerAndLoadProfile(nextToken).catch((err) => {
            setAuthError(err instanceof Error ? err.message : messages.auth.accountDisabled);
            setProfile(null);
            setEffectivePermissions([]);
          });
        } else {
          setProfile(null);
          setEffectivePermissions([]);
        }
      });
      unsubscribeAuth = () => sub.subscription.unsubscribe();

      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token ?? null;
      if (token && mounted) {
        setAccessToken(token);
        try {
          await registerAndLoadProfile(token);
        } catch (err) {
          if (mounted) {
            setAuthError(err instanceof Error ? err.message : messages.auth.accountDisabled);
            setAccessToken(null);
            setProfile(null);
          }
        }
      }
      if (mounted) setLoading(false);
    }

    void init();

    return () => {
      mounted = false;
      if (unsubscribeAuth) {
        unsubscribeAuth();
      }
    };
  }, [messages.auth.accountDisabled, refreshBootstrapStatus, registerAndLoadProfile]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const supabase = await ensureBrowserSupabaseClient();
      if (!supabase) {
        if (getBrowserSupabaseConfigIssue() === 'SECRET_KEY_IN_PUBLIC_ENV') {
          throw new Error(
            locale === 'km'
              ? 'ការកំណត់ VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY កំពុងប្រើ service_role key។ សូមប្តូរទៅជា Public anon key ពី Supabase Dashboard → Project Settings → API។'
              : 'VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY is set to a service_role secret key. Replace it with your public anon key from Supabase Dashboard → Project Settings → API.',
          );
        }
        throw new Error(messages.errors.CONFIG_MISSING);
      }
      setAuthError(null);
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error || !data.session?.access_token) {
        void apiFetch('/api/auth/login-failed', {
          method: 'POST',
          locale,
          body: { email },
        }).catch(() => undefined);
        throw new Error(messages.auth.invalidCredentials);
      }
      setAccessToken(data.session.access_token);
      await registerAndLoadProfile(data.session.access_token);
    },
    [locale, messages.auth.invalidCredentials, messages.errors.CONFIG_MISSING, registerAndLoadProfile],
  );

  const refreshSessionProfile = useCallback(async () => {
    if (!accessToken) return;
    const res = await apiFetch<{
      ok: true;
      profile: AuthUserProfile;
      effectivePermissions: PermissionKey[];
    }>('/api/auth/me', { accessToken, locale });
    setProfile(res.profile);
    setEffectivePermissions(res.effectivePermissions);
  }, [accessToken, locale]);

  const updatePreferences = useCallback(
    async (prefs: { preferredLocale?: Locale; preferredTheme?: ThemeMode }) => {
      if (!accessToken) return;
      setProfile((prev) => (prev ? { ...prev, ...prefs } : prev));
      await apiFetch('/api/auth/me/preferences', {
        method: 'PATCH',
        accessToken,
        locale,
        body: prefs,
      });
    },
    [accessToken, locale],
  );

  const hasPermission = useCallback(
    (key: PermissionKey) => effectivePermissions.includes(key),
    [effectivePermissions],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      loading,
      needsAdminSetup,
      isPasswordRecovery,
      accessToken,
      profile,
      effectivePermissions,
      authError,
      clearPasswordRecovery: () => setIsPasswordRecovery(false),
      refreshBootstrapStatus,
      refreshSessionProfile,
      updatePreferences,
      signIn,
      signOut,
      hasPermission,
    }),
    [
      accessToken,
      authError,
      effectivePermissions,
      hasPermission,
      isPasswordRecovery,
      loading,
      needsAdminSetup,
      profile,
      refreshBootstrapStatus,
      refreshSessionProfile,
      signIn,
      signOut,
      updatePreferences,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
