import React, { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { AlertCircle, CheckCircle2, Monitor, Moon, Sun } from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { getBrowserSupabaseClient } from '@/src/lib/supabase/client';
import {
  bootstrapAdminSchema,
  changePasswordSchema,
  signInSchema,
} from '@/src/lib/validation/schemas';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { ThemeMode } from '@/src/types/domain';

type AuthScreen = 'signin' | 'forgot' | 'bootstrap';

const forgotSchema = z.object({
  email: z.string().trim().email(),
});

export function AuthGateView({
  theme,
  onChangeTheme,
}: {
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
}) {
  const { locale, setLocale, messages } = useI18n();
  const {
    accessToken,
    needsAdminSetup,
    isPasswordRecovery,
    authError,
    clearPasswordRecovery,
    refreshBootstrapStatus,
    signIn,
  } = useAuth();

  const [screen, setScreen] = useState<AuthScreen>(needsAdminSetup ? 'bootstrap' : 'signin');
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(authError);

  const effectiveScreen: AuthScreen =
    needsAdminSetup && screen !== 'signin' ? 'bootstrap' : screen;

  const signInForm = useForm<z.infer<typeof signInSchema>>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: '', password: '' },
  });

  const bootstrapForm = useForm<z.infer<typeof bootstrapAdminSchema>>({
    resolver: zodResolver(bootstrapAdminSchema),
    defaultValues: { email: '', password: '', fullNameEn: '', fullNameKm: '' },
  });

  const forgotForm = useForm<z.infer<typeof forgotSchema>>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: '' },
  });

  const resetForm = useForm<z.infer<typeof changePasswordSchema>>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { newPassword: '', confirmPassword: '' },
  });

  const handleSignIn = signInForm.handleSubmit(async (values) => {
    setBannerError(null);
    setBannerSuccess(null);
    try {
      await signIn(values.email, values.password);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : messages.auth.invalidCredentials);
    }
  });

  const handleBootstrapAdmin = bootstrapForm.handleSubmit(async (values) => {
    setBannerError(null);
    setBannerSuccess(null);
    try {
      await apiFetch('/api/auth/bootstrap-admin', {
        method: 'POST',
        locale,
        body: values,
      });
      await refreshBootstrapStatus();
      setBannerSuccess(messages.auth.adminCreatedSuccess);
      signInForm.setValue('email', values.email);
      setScreen('signin');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  });

  const handleForgot = forgotForm.handleSubmit(async (values) => {
    setBannerError(null);
    setBannerSuccess(null);
    const supabase = getBrowserSupabaseClient();
    if (!supabase) {
      setBannerError(messages.errors.CONFIG_MISSING);
      return;
    }
    await supabase.auth.resetPasswordForEmail(values.email, {
      redirectTo: window.location.origin,
    });
    setBannerSuccess(messages.auth.resetSent);
  });

  const handleResetPassword = resetForm.handleSubmit(async (values) => {
    setBannerError(null);
    setBannerSuccess(null);
    const supabase = getBrowserSupabaseClient();
    if (!supabase) {
      setBannerError(messages.errors.CONFIG_MISSING);
      return;
    }
    const { error } = await supabase.auth.updateUser({ password: values.newPassword });
    if (error) {
      setBannerError(error.message);
      return;
    }
    if (accessToken) {
      void apiFetch('/api/auth/password-changed', {
        method: 'POST',
        accessToken,
        locale,
        body: { source: 'recovery' },
      }).catch(() => undefined);
    }
    setBannerSuccess(messages.auth.passwordUpdated);
    clearPasswordRecovery();
  });

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="h-16 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-4">
        <span className="text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
          {messages.app.name}
        </span>

        <div className="flex items-center gap-3 shrink-0">
          <div className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setLocale('km')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                locale === 'km'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              ខ្មែរ
            </button>
            <button
              type="button"
              onClick={() => setLocale('en')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                locale === 'en'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              EN
            </button>
          </div>

          <div className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => onChangeTheme('light')}
              aria-label={messages.controls.light}
              className={`p-1.5 rounded-md cursor-pointer ${
                theme === 'light' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onChangeTheme('dark')}
              aria-label={messages.controls.dark}
              className={`p-1.5 rounded-md cursor-pointer ${
                theme === 'dark' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onChangeTheme('system')}
              aria-label={messages.controls.system}
              className={`p-1.5 rounded-md cursor-pointer ${
                theme === 'system' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 space-y-6">
          {isPasswordRecovery ? (
            <>
              <div className="space-y-1">
                <h1 className="text-xl font-bold tracking-tight">{messages.auth.resetTitle}</h1>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {messages.auth.resetSubtitle}
                </p>
              </div>
              <form onSubmit={handleResetPassword} className="space-y-4">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.auth.newPassword}
                  </span>
                  <input
                    type="password"
                    {...resetForm.register('newPassword')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.auth.confirmPassword}
                  </span>
                  <input
                    type="password"
                    {...resetForm.register('confirmPassword')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>
                <button
                  type="submit"
                  disabled={resetForm.formState.isSubmitting}
                  className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                >
                  {messages.auth.updatePasswordBtn}
                </button>
              </form>
            </>
          ) : effectiveScreen === 'bootstrap' ? (
            <>
              <div className="space-y-1">
                <h1 className="text-xl font-bold tracking-tight">{messages.auth.firstAdminTitle}</h1>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {messages.auth.firstAdminSubtitle}
                </p>
              </div>

              {bannerError && (
                <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{bannerError}</span>
                </div>
              )}

              <form onSubmit={handleBootstrapAdmin} className="space-y-4">
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.auth.fullNameEn}</span>
                  <input
                    type="text"
                    {...bootstrapForm.register('fullNameEn')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.auth.fullNameKm}</span>
                  <input
                    type="text"
                    {...bootstrapForm.register('fullNameKm')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.auth.email}</span>
                  <input
                    type="email"
                    {...bootstrapForm.register('email')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.auth.password}</span>
                  <input
                    type="password"
                    {...bootstrapForm.register('password')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>
                <button
                  type="submit"
                  disabled={bootstrapForm.formState.isSubmitting}
                  className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                >
                  {bootstrapForm.formState.isSubmitting
                    ? messages.auth.creatingAdmin
                    : messages.auth.createAdminBtn}
                </button>
              </form>
            </>
          ) : effectiveScreen === 'forgot' ? (
            <>
              <div className="space-y-1">
                <h1 className="text-xl font-bold tracking-tight">{messages.auth.forgotTitle}</h1>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {messages.auth.forgotSubtitle}
                </p>
              </div>
              {bannerSuccess && (
                <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{bannerSuccess}</span>
                </div>
              )}
              <form onSubmit={handleForgot} className="space-y-4">
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.auth.email}</span>
                  <input
                    type="email"
                    {...forgotForm.register('email')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>
                <button
                  type="submit"
                  disabled={forgotForm.formState.isSubmitting}
                  className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                >
                  {messages.auth.sendResetBtn}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBannerSuccess(null);
                    setBannerError(null);
                    setScreen('signin');
                  }}
                  className="w-full text-xs text-slate-600 dark:text-slate-400 hover:underline cursor-pointer"
                >
                  {messages.auth.backToSignIn}
                </button>
              </form>
            </>
          ) : (
            <>
              <div className="space-y-1">
                <h1 className="text-xl font-bold tracking-tight">{messages.auth.signInTitle}</h1>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {messages.auth.signInSubtitle}
                </p>
              </div>

              {bannerSuccess && (
                <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{bannerSuccess}</span>
                </div>
              )}

              {(bannerError || authError) && (
                <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{bannerError ?? authError}</span>
                </div>
              )}

              <form onSubmit={handleSignIn} className="space-y-4">
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.auth.email}</span>
                  <input
                    type="email"
                    autoComplete="email"
                    {...signInForm.register('email')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.auth.password}</span>
                  <input
                    type="password"
                    autoComplete="current-password"
                    {...signInForm.register('password')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </label>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setBannerError(null);
                      setBannerSuccess(null);
                      setScreen('forgot');
                    }}
                    className="text-xs text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                  >
                    {messages.auth.forgotLink}
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={signInForm.formState.isSubmitting}
                  className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                >
                  {signInForm.formState.isSubmitting
                    ? messages.auth.signingIn
                    : messages.auth.signInBtn}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
