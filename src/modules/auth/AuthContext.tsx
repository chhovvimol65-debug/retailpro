import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/src/i18n';
import { ApiClientError, apiFetch, registerSessionRevokedHandler } from '@/src/lib/api/client';
import {
  ensureBrowserSupabaseClient,
  getBrowserSupabaseClient,
  getBrowserSupabaseConfigErrorMessage,
} from '@/src/lib/supabase/client';
import {
  formatSupabaseAuthError,
  parseAuthRedirectUrl,
} from '@/src/modules/auth/recovery-url';
import type { AuthUserProfile, Locale, PermissionKey, ThemeMode } from '@/src/types/domain';

const PASSWORD_RECOVERY_STORAGE_KEY = 'retailpro_password_recovery';

function setStoredRecoveryFlag(enabled: boolean): void {
  try {
    if (enabled) {
      window.sessionStorage.setItem(PASSWORD_RECOVERY_STORAGE_KEY, '1');
    } else {
      window.sessionStorage.removeItem(PASSWORD_RECOVERY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors in restricted frames
  }
}

function getStoredRecoveryFlag(): boolean {
  try {
    return window.sessionStorage.getItem(PASSWORD_RECOVERY_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function cleanAuthRedirectUrl(): void {
  try {
    const url = new URL(window.location.href);
    for (const key of ['error', 'error_code', 'error_description', 'token_hash', 'type', 'code']) {
      url.searchParams.delete(key);
    }
    const cleanHash =
      url.hash.includes('error') ||
      url.hash.includes('type=recovery') ||
      url.hash.includes('access_token=')
        ? ''
        : url.hash;
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${cleanHash}`);
  } catch {
    // Ignore history API issues
  }
}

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
  signIn: (username: string, password: string) => Promise<void>;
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
  const initialUrlStateRef = useRef<{
    isRecovery: boolean;
    tokenHash: string | null;
    code: string | null;
    hasUrlAuthParams: boolean;
    initialError: string | null;
  } | null>(null);
  if (initialUrlStateRef.current === null) {
    if (typeof window !== 'undefined') {
      const parsed = parseAuthRedirectUrl(window.location.href);
      if (parsed.errorCode || parsed.errorDescription) {
        setStoredRecoveryFlag(false);
        cleanAuthRedirectUrl();
        initialUrlStateRef.current = {
          isRecovery: false,
          tokenHash: null,
          code: null,
          hasUrlAuthParams: parsed.hasUrlAuthParams,
          initialError: formatSupabaseAuthError(
            parsed.errorDescription ?? parsed.errorCode ?? 'Authentication error',
            locale,
            parsed.errorCode,
          ),
        };
      } else if (parsed.isRecovery) {
        setStoredRecoveryFlag(true);
        initialUrlStateRef.current = {
          isRecovery: true,
          tokenHash: parsed.tokenHash,
          code: parsed.code,
          hasUrlAuthParams: parsed.hasUrlAuthParams,
          initialError: null,
        };
      } else {
        initialUrlStateRef.current = {
          isRecovery: getStoredRecoveryFlag(),
          tokenHash: null,
          code: parsed.code,
          hasUrlAuthParams: parsed.hasUrlAuthParams,
          initialError: null,
        };
      }
    } else {
      initialUrlStateRef.current = {
        isRecovery: false,
        tokenHash: null,
        code: null,
        hasUrlAuthParams: false,
        initialError: null,
      };
    }
  }

  const [loading, setLoading] = useState(true);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(
    initialUrlStateRef.current.isRecovery,
  );
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthUserProfile | null>(null);
  const [effectivePermissions, setEffectivePermissions] = useState<PermissionKey[]>([]);
  const [authError, setAuthError] = useState<string | null>(
    initialUrlStateRef.current.initialError,
  );

  const localeRef = useRef(locale);
  localeRef.current = locale;
  const accountDisabledMsgRef = useRef(messages.auth.accountDisabled);
  accountDisabledMsgRef.current = messages.auth.accountDisabled;

  const clearPasswordRecovery = useCallback(() => {
    setStoredRecoveryFlag(false);
    setIsPasswordRecovery(false);
  }, []);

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

  const registerInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const lastHandledTokenRef = useRef<string | null>(null);

  const registerAndLoadProfile = useCallback((token: string): Promise<void> => {
    const existingPromise = registerInFlightRef.current.get(token);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = (async () => {
      const { deviceLabel, browserLabel } = detectDeviceAndBrowser();
      const res = await apiFetch<{
        ok: true;
        profile: AuthUserProfile;
        effectivePermissions: PermissionKey[];
      }>('/api/auth/sessions/register', {
        method: 'POST',
        accessToken: token,
        locale: localeRef.current,
        body: { deviceLabel, browserLabel },
      });
      lastHandledTokenRef.current = token;
      setProfile(res.profile);
      setEffectivePermissions(res.effectivePermissions);
      setAuthError(null);
    })().finally(() => {
      registerInFlightRef.current.delete(token);
    });

    registerInFlightRef.current.set(token, promise);
    return promise;
  }, []);

  const refreshBootstrapRef = useRef(refreshBootstrapStatus);
  refreshBootstrapRef.current = refreshBootstrapStatus;
  const registerProfileRef = useRef(registerAndLoadProfile);
  registerProfileRef.current = registerAndLoadProfile;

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
    setStoredRecoveryFlag(false);
    setIsPasswordRecovery(false);
    lastHandledTokenRef.current = null;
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
      setStoredRecoveryFlag(false);
      setIsPasswordRecovery(false);
      lastHandledTokenRef.current = null;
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
      // Run bootstrap check in parallel WITHOUT delaying Supabase auth subscription
      const bootstrapPromise = refreshBootstrapRef.current();
      const supabase = await ensureBrowserSupabaseClient();

      if (!mounted) return;

      if (!supabase) {
        await bootstrapPromise;
        if (mounted) setLoading(false);
        return;
      }

      const registerWithRefreshFallback = async (
        initialSession: { access_token?: string | null; expires_at?: number | null } | null,
      ): Promise<boolean> => {
        let activeToken = initialSession?.access_token ?? null;
        if (!activeToken) return false;

        const expiresAtMs = (initialSession?.expires_at ?? 0) * 1000;
        const isExpiringSoon = expiresAtMs > 0 && expiresAtMs - Date.now() < 60_000;

        if (isExpiringSoon) {
          try {
            const { data: refreshed } = await supabase.auth.refreshSession();
            if (refreshed.session?.access_token) {
              activeToken = refreshed.session.access_token;
            }
          } catch {
            // Fall through and try existing token before failing
          }
        }

        if (!mounted) return false;
        setAccessToken(activeToken);

        if (lastHandledTokenRef.current === activeToken) {
          return true;
        }

        try {
          await registerProfileRef.current(activeToken);
          return true;
        } catch (err) {
          const isRecoverableUnauthorized =
            err instanceof ApiClientError &&
            err.status === 401 &&
            err.code !== 'AUTH_SESSION_REVOKED';

          if (isRecoverableUnauthorized) {
            try {
              const { data: refreshed } = await supabase.auth.refreshSession();
              const freshToken = refreshed.session?.access_token ?? null;
              if (freshToken && freshToken !== activeToken && mounted) {
                setAccessToken(freshToken);
                await registerProfileRef.current(freshToken);
                return true;
              }
            } catch {
              // Fall through to normal error handling below
            }
          }

          if (mounted) {
            lastHandledTokenRef.current = null;
            setAuthError(err instanceof Error ? err.message : accountDisabledMsgRef.current);
            setAccessToken(null);
            setProfile(null);
            setEffectivePermissions([]);
          }
          return false;
        }
      };

      const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
        if (!mounted) return;
        if (event === 'PASSWORD_RECOVERY') {
          setStoredRecoveryFlag(true);
          setIsPasswordRecovery(true);
        } else if (event === 'SIGNED_OUT') {
          setStoredRecoveryFlag(false);
          setIsPasswordRecovery(false);
          lastHandledTokenRef.current = null;
        }

        if (event === 'INITIAL_SESSION') {
          return;
        }

        const nextToken = session?.access_token ?? null;
        setAccessToken(nextToken);
        if (nextToken) {
          if (lastHandledTokenRef.current === nextToken) {
            return;
          }
          void registerProfileRef.current(nextToken).catch((err) => {
            if (!mounted) return;
            lastHandledTokenRef.current = null;
            const isHardAuthRejection =
              err instanceof ApiClientError &&
              (err.status === 403 || err.code === 'AUTH_SESSION_REVOKED');
            if (isHardAuthRejection || event !== 'TOKEN_REFRESHED') {
              setAuthError(err instanceof Error ? err.message : accountDisabledMsgRef.current);
              setProfile(null);
              setEffectivePermissions([]);
            }
          });
        } else {
          lastHandledTokenRef.current = null;
          setProfile(null);
          setEffectivePermissions([]);
        }
      });
      unsubscribeAuth = () => sub.subscription.unsubscribe();

      const pendingTokenHash = initialUrlStateRef.current?.tokenHash;
      if (pendingTokenHash) {
        initialUrlStateRef.current!.tokenHash = null;
        const { error: otpError } = await supabase.auth.verifyOtp({
          token_hash: pendingTokenHash,
          type: 'recovery',
        });
        cleanAuthRedirectUrl();
        if (otpError && mounted) {
          setStoredRecoveryFlag(false);
          setIsPasswordRecovery(false);
          setAuthError(formatSupabaseAuthError(otpError.message, localeRef.current));
        }
      }

      const pendingCode = initialUrlStateRef.current?.code;
      let sessionData = (await supabase.auth.getSession()).data;

      if (pendingCode && !sessionData.session) {
        initialUrlStateRef.current!.code = null;
        const { error: exchangeErr } = await supabase.auth.exchangeCodeForSession(pendingCode);
        cleanAuthRedirectUrl();
        if (exchangeErr && mounted) {
          setStoredRecoveryFlag(false);
          setIsPasswordRecovery(false);
          setAuthError(formatSupabaseAuthError(exchangeErr.message, localeRef.current));
        } else {
          sessionData = (await supabase.auth.getSession()).data;
        }
      }

      if (initialUrlStateRef.current?.hasUrlAuthParams) {
        initialUrlStateRef.current.hasUrlAuthParams = false;
        cleanAuthRedirectUrl();
      }

      const hasSession = await registerWithRefreshFallback(sessionData.session);

      if (!hasSession) {
        await bootstrapPromise;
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
  }, []);

  const signIn = useCallback(
    async (username: string, password: string) => {
      const supabase = await ensureBrowserSupabaseClient();
      if (!supabase) {
        throw new Error(getBrowserSupabaseConfigErrorMessage(locale));
      }
      setAuthError(null);
      const res = await apiFetch<{
        ok: true;
        session: { access_token: string; refresh_token: string };
      }>('/api/auth/login-with-username', {
        method: 'POST',
        locale,
        body: { username: username.trim().toLowerCase(), password },
      });
      // Register session first (or share in-flight registration) so onAuthStateChange cannot race and duplicate rows
      const { data, error } = await supabase.auth.setSession({
        access_token: res.session.access_token,
        refresh_token: res.session.refresh_token,
      });
      if (error || !data.session?.access_token) {
        throw new Error(messages.auth.invalidCredentials);
      }
      setAccessToken(data.session.access_token);
      await registerAndLoadProfile(data.session.access_token);
    },
    [locale, messages.auth.invalidCredentials, registerAndLoadProfile],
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
      clearPasswordRecovery,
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
