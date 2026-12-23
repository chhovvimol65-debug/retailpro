import React, { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Monitor,
  Moon,
  ShieldCheck,
  ShoppingBag,
  Sun,
  User,
} from 'lucide-react';
import { PWAInstallBanner } from '@/src/components/pwa/PWAInstallUI';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import {
  ensureBrowserSupabaseClient,
  getBrowserSupabaseConfigErrorMessage,
} from '@/src/lib/supabase/client';
import {
  bootstrapAdminSchema,
  changePasswordSchema,
  forgotPasswordRequestSchema,
  signInSchema,
} from '@/src/lib/validation/schemas';
import { useAuth } from '@/src/modules/auth/AuthContext';
import { formatSupabaseAuthError } from '@/src/modules/auth/recovery-url';
import type { ThemeMode } from '@/src/types/domain';

type AuthScreen = 'signin' | 'forgot' | 'bootstrap';

const SHOWCASE_IMAGE_PATH = '/src/assets/images/retailpro_bag_showcase_1795769023491.jpg';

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
    profile,
    needsAdminSetup,
    isPasswordRecovery,
    authError,
    clearPasswordRecovery,
    refreshBootstrapStatus,
    signIn,
    signOut,
  } = useAuth();

  const [screen, setScreen] = useState<AuthScreen>(needsAdminSetup ? 'bootstrap' : 'signin');
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(authError);
  const [resetCompleted, setResetCompleted] = useState(false);
  const [showSignInPassword, setShowSignInPassword] = useState(false);
  const [showBootstrapPassword, setShowBootstrapPassword] = useState(false);
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);

  const effectiveScreen: AuthScreen =
    needsAdminSetup && screen === 'bootstrap' ? 'bootstrap' : screen;

  const signInForm = useForm<z.infer<typeof signInSchema>>({
    resolver: zodResolver(signInSchema),
    defaultValues: { username: '', password: '' },
  });

  const bootstrapForm = useForm<z.infer<typeof bootstrapAdminSchema>>({
    resolver: zodResolver(bootstrapAdminSchema),
    defaultValues: { username: '', email: '', password: '', fullNameEn: '', fullNameKm: '' },
  });

  const forgotForm = useForm<z.infer<typeof forgotPasswordRequestSchema>>({
    resolver: zodResolver(forgotPasswordRequestSchema),
    defaultValues: { identifier: '' },
  });

  const resetForm = useForm<z.infer<typeof changePasswordSchema>>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { newPassword: '', confirmPassword: '' },
  });

  const handleSignIn = signInForm.handleSubmit(async (values) => {
    setBannerError(null);
    setBannerSuccess(null);
    try {
      await signIn(values.username, values.password);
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
      signInForm.setValue('username', values.username);
      setScreen('signin');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  });

  const resolveConfigErrorMessage = () => {
    return getBrowserSupabaseConfigErrorMessage(locale);
  };

  const handleForgot = forgotForm.handleSubmit(async (values) => {
    setBannerError(null);
    setBannerSuccess(null);
    try {
      await apiFetch('/api/auth/request-password-reset', {
        method: 'POST',
        locale,
        body: {
          identifier: values.identifier,
          redirectTo: window.location.origin,
        },
      });
      setBannerSuccess(messages.auth.resetSent);
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR,
      );
    }
  });

  const handleResetPassword = resetForm.handleSubmit(async (values) => {
    setBannerError(null);
    setBannerSuccess(null);
    try {
      const supabase = await ensureBrowserSupabaseClient();
      if (!supabase) {
        setBannerError(resolveConfigErrorMessage());
        return;
      }
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) {
        setBannerError(formatSupabaseAuthError('Auth session missing', locale));
        return;
      }
      const { error } = await supabase.auth.updateUser({ password: values.newPassword });
      if (error) {
        setBannerError(formatSupabaseAuthError(error.message, locale));
        return;
      }
      const tokenToLog = sessionData.session.access_token || accessToken;
      if (tokenToLog) {
        void apiFetch('/api/auth/password-changed', {
          method: 'POST',
          accessToken: tokenToLog,
          locale,
          body: { source: 'recovery' },
        }).catch(() => undefined);
      }
      resetForm.reset();
      setBannerSuccess(messages.auth.passwordUpdated);
      if (profile) {
        setResetCompleted(true);
      } else {
        clearPasswordRecovery();
        setScreen('signin');
      }
    } catch (err) {
      setBannerError(
        err instanceof Error
          ? formatSupabaseAuthError(err.message, locale)
          : messages.errors.INTERNAL_ERROR,
      );
    }
  });

  const activeError =
    effectiveScreen === 'signin' && !isPasswordRecovery
      ? (bannerError ?? authError)
      : bannerError;

  const inputClassName =
    'w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 transition-colors focus:outline-none focus:border-teal-700 dark:focus:border-teal-500 focus:ring-2 focus:ring-teal-700/15 dark:focus:ring-teal-500/20';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 grid grid-cols-1 lg:grid-cols-12 items-stretch">
      {/* Left Brand & Editorial Showcase Panel (Desktop) */}
      <aside className="relative hidden lg:flex lg:col-span-6 xl:col-span-7 flex-col justify-between overflow-hidden bg-slate-950 text-white p-10 xl:p-14">
        {!imageFailed ? (
          <img
            src={SHOWCASE_IMAGE_PATH}
            alt="RetailPro handcrafted bags and POS retail workspace"
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
            className="absolute inset-0 w-full h-full object-cover object-center scale-[1.01]"
          />
        ) : (
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-br from-slate-950 via-teal-950/90 to-slate-900"
          >
            <svg
              className="absolute inset-0 w-full h-full opacity-20"
              viewBox="0 0 800 1000"
              fill="none"
            >
              <circle cx="620" cy="220" r="240" stroke="#14b8a6" strokeWidth="1.5" />
              <circle cx="220" cy="760" r="280" stroke="#0f766e" strokeWidth="1.5" />
              <rect x="140" y="280" width="520" height="440" rx="28" stroke="#334155" strokeWidth="1.5" />
            </svg>
          </div>
        )}

        {/* Measured contrast scrim for legible foreground typography */}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-slate-950/92 via-slate-950/45 to-slate-950/35"
        />

        {/* Top Brand Wordmark */}
        <div className="relative z-10 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-teal-600/90 border border-white/15 backdrop-blur-sm flex items-center justify-center shadow-sm shrink-0">
            <ShoppingBag className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <p className="text-lg font-bold tracking-tight text-white leading-none">
              {messages.app.name}
            </p>
            <p className="mt-1 text-xs text-slate-300 truncate">{messages.app.tagline}</p>
          </div>
        </div>

        {/* Bottom Editorial Value Anchor */}
        <div className="relative z-10 max-w-xl space-y-5">
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-widest text-teal-300">
              {locale === 'km' ? 'ប្រព័ន្ធគ្រប់គ្រងហាងទំនើប' : 'Unified Retail Operations'}
            </p>
            <h2 className="text-3xl xl:text-4xl font-bold tracking-tight text-white leading-tight [text-wrap:balance]">
              {locale === 'km'
                ? 'គ្រប់គ្រងការលក់ ស្តុកទំនិញ និងគណនេយ្យ ក្នុងផ្ទាំងតែមួយ'
                : 'Streamlined POS, multi-warehouse stock, and financial clarity in one workspace.'}
            </h2>
            <p className="text-sm text-slate-200/90 leading-relaxed max-w-lg">
              {locale === 'km'
                ? 'រចនាឡើងសម្រាប់ការលក់រាយ និងលក់ដុំ ជាមួយការទូទាត់ដុល្លារ និងរៀល ការគ្រប់គ្រងបំណុល និងការកំណត់សិទ្ធិតាមតួនាទីយ៉ាងច្បាស់លាស់។'
                : 'Built for modern retail and wholesale bag operations with split USD/KHR billing, real-time inventory control, and role-based security.'}
            </p>
          </div>

          <div className="pt-4 border-t border-white/15 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-300">
            <span>{locale === 'km' ? 'បញ្ជរលក់' : 'POS Terminal'}</span>
            <span aria-hidden="true" className="text-teal-400">
              ·
            </span>
            <span>{locale === 'km' ? 'ស្តុកឃ្លាំង និងថ្លៃដើមមធ្យម' : 'Inventory & WAC'}</span>
            <span aria-hidden="true" className="text-teal-400">
              ·
            </span>
            <span>{locale === 'km' ? 'ទូទាត់ដុល្លារ និងរៀល' : 'USD / KHR Split Pay'}</span>
            <span aria-hidden="true" className="text-teal-400">
              ·
            </span>
            <span>{locale === 'km' ? 'របាយការណ៍ និងសវនកម្ម' : 'Reports & Audit'}</span>
          </div>
        </div>
      </aside>

      {/* Right Authentication Workspace */}
      <div className="lg:col-span-6 xl:col-span-5 flex flex-col justify-between bg-white dark:bg-slate-950 lg:border-l lg:border-slate-200 dark:lg:border-slate-800 min-h-screen">
        {/* Top Utility Header (3-zone alignment) */}
        <header className="h-16 px-5 sm:px-8 border-b border-slate-100 dark:border-slate-900 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 lg:invisible">
            <div className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0">
              <ShoppingBag className="w-4 h-4" />
            </div>
            <span className="text-base font-bold tracking-tight whitespace-nowrap shrink-0">
              {messages.app.name}
            </span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div
              className="flex items-center p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 rounded-lg"
              role="group"
              aria-label={messages.controls.language}
            >
              <button
                type="button"
                onClick={() => setLocale('km')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  locale === 'km'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                ខ្មែរ
              </button>
              <button
                type="button"
                onClick={() => setLocale('en')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  locale === 'en'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                EN
              </button>
            </div>

            <div
              className="flex items-center p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 rounded-lg"
              role="group"
              aria-label={messages.controls.theme}
            >
              <button
                type="button"
                onClick={() => onChangeTheme('light')}
                aria-label={messages.controls.light}
                title={messages.controls.light}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  theme === 'light'
                    ? 'bg-white dark:bg-slate-800 text-teal-700 dark:text-teal-400 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onChangeTheme('dark')}
                aria-label={messages.controls.dark}
                title={messages.controls.dark}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  theme === 'dark'
                    ? 'bg-white dark:bg-slate-800 text-teal-700 dark:text-teal-400 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onChangeTheme('system')}
                aria-label={messages.controls.system}
                title={messages.controls.system}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  theme === 'system'
                    ? 'bg-white dark:bg-slate-800 text-teal-700 dark:text-teal-400 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </header>

        {/* Centered Auth Form Content */}
        <main className="flex-1 flex items-center justify-center px-5 py-10 sm:px-10">
          <div className="w-full max-w-[400px] space-y-6">
            {isPasswordRecovery ? (
              <>
                <div className="space-y-1.5">
                  <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 [text-wrap:balance]">
                    {messages.auth.resetTitle}
                  </h1>
                  <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    {messages.auth.resetSubtitle}
                  </p>
                </div>

                {bannerSuccess && (
                  <div
                    role="status"
                    className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/80 flex items-start gap-2.5 text-xs text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{bannerSuccess}</span>
                  </div>
                )}

                {activeError && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/80 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{activeError}</span>
                  </div>
                )}

                {resetCompleted ? (
                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={() => {
                        setResetCompleted(false);
                        clearPasswordRecovery();
                      }}
                      className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 active:bg-teal-900 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {locale === 'km' ? 'បន្តចូលប្រើប្រាស់ប្រព័ន្ធ' : 'Continue to Workspace'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setResetCompleted(false);
                        await signOut();
                        setScreen('signin');
                      }}
                      className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>{messages.auth.backToSignIn}</span>
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleResetPassword} className="space-y-4">
                    <label className="block space-y-1.5">
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        {messages.auth.newPassword}
                      </span>
                      <div className="relative">
                        <input
                          type={showResetPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          {...resetForm.register('newPassword')}
                          className={`${inputClassName} pr-10`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowResetPassword((v) => !v)}
                          aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                        >
                          {showResetPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      {resetForm.formState.errors.newPassword && (
                        <p className="text-[11px] text-red-600 dark:text-red-400">
                          {locale === 'km'
                            ? 'ពាក្យសម្ងាត់ថ្មីត្រូវមានយ៉ាងតិច ៨ តួអក្សរ។'
                            : 'Password must be at least 8 characters.'}
                        </p>
                      )}
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        {messages.auth.confirmPassword}
                      </span>
                      <input
                        type={showResetPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        {...resetForm.register('confirmPassword')}
                        className={inputClassName}
                      />
                      {resetForm.formState.errors.confirmPassword && (
                        <p className="text-[11px] text-red-600 dark:text-red-400">
                          {locale === 'km'
                            ? 'ការបញ្ជាក់ពាក្យសម្ងាត់មិនត្រូវគ្នាទេ។'
                            : 'Passwords do not match.'}
                        </p>
                      )}
                    </label>
                    <button
                      type="submit"
                      disabled={resetForm.formState.isSubmitting}
                      className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 active:bg-teal-900 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {resetForm.formState.isSubmitting
                        ? messages.auth.updatingPassword
                        : messages.auth.updatePasswordBtn}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setBannerError(null);
                        setBannerSuccess(null);
                        await signOut();
                        setScreen('signin');
                      }}
                      className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>{messages.auth.backToSignIn}</span>
                    </button>
                  </form>
                )}
              </>
            ) : effectiveScreen === 'bootstrap' ? (
              <>
                <div className="space-y-1.5">
                  <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 [text-wrap:balance]">
                    {messages.auth.firstAdminTitle}
                  </h1>
                  <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    {messages.auth.firstAdminSubtitle}
                  </p>
                </div>

                {bannerError && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/80 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{bannerError}</span>
                  </div>
                )}

                <form onSubmit={handleBootstrapAdmin} className="space-y-4">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {messages.auth.fullNameEn}
                    </span>
                    <input
                      type="text"
                      {...bootstrapForm.register('fullNameEn')}
                      className={inputClassName}
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {messages.auth.fullNameKm}
                    </span>
                    <input
                      type="text"
                      {...bootstrapForm.register('fullNameKm')}
                      className={inputClassName}
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {messages.auth.username}
                    </span>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        autoComplete="username"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder={messages.auth.usernamePlaceholder}
                        {...bootstrapForm.register('username')}
                        className={`${inputClassName} pl-10`}
                      />
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {messages.auth.usernameHint}
                    </p>
                    {bootstrapForm.formState.errors.username && (
                      <p className="text-[11px] text-red-600 dark:text-red-400">
                        {messages.auth.usernameHint}
                      </p>
                    )}
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {messages.auth.emailOptional}
                    </span>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="email"
                        autoComplete="email"
                        placeholder="admin@company.com"
                        {...bootstrapForm.register('email')}
                        className={`${inputClassName} pl-10`}
                      />
                    </div>
                    {bootstrapForm.formState.errors.email && (
                      <p className="text-[11px] text-red-600 dark:text-red-400">
                        {locale === 'km'
                          ? 'សូមបញ្ចូលអ៊ីមែលដែលត្រឹមត្រូវ ឬទុកឱ្យទទេ។'
                          : 'Please enter a valid email or leave blank.'}
                      </p>
                    )}
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {messages.auth.password}
                    </span>
                    <div className="relative">
                      <input
                        type={showBootstrapPassword ? 'text' : 'password'}
                        {...bootstrapForm.register('password')}
                        className={`${inputClassName} pr-10`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowBootstrapPassword((v) => !v)}
                        aria-label={showBootstrapPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {showBootstrapPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </label>
                  <button
                    type="submit"
                    disabled={bootstrapForm.formState.isSubmitting}
                    className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 active:bg-teal-900 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {bootstrapForm.formState.isSubmitting
                      ? messages.auth.creatingAdmin
                      : messages.auth.createAdminBtn}
                  </button>
                </form>
              </>
            ) : effectiveScreen === 'forgot' ? (
              <>
                <div className="space-y-1.5">
                  <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 [text-wrap:balance]">
                    {messages.auth.forgotTitle}
                  </h1>
                  <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    {messages.auth.forgotSubtitle}
                  </p>
                </div>

                {bannerSuccess && (
                  <div
                    role="status"
                    className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/80 flex items-start gap-2.5 text-xs text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{bannerSuccess}</span>
                  </div>
                )}

                {activeError && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/80 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{activeError}</span>
                  </div>
                )}

                <form onSubmit={handleForgot} className="space-y-4">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {messages.auth.forgotIdentifierLabel}
                    </span>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        autoComplete="username"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder={messages.auth.forgotIdentifierPlaceholder}
                        {...forgotForm.register('identifier')}
                        className={`${inputClassName} pl-10`}
                      />
                    </div>
                    {forgotForm.formState.errors.identifier && (
                      <p className="text-[11px] text-red-600 dark:text-red-400">
                        {locale === 'km'
                          ? 'សូមបញ្ចូលឈ្មោះអ្នកប្រើប្រាស់ ឬអ៊ីមែលសង្គ្រោះយ៉ាងតិច ៣ តួអក្សរ។'
                          : 'Please enter a username or recovery email (min 3 characters).'}
                      </p>
                    )}
                  </label>
                  <button
                    type="submit"
                    disabled={forgotForm.formState.isSubmitting}
                    className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 active:bg-teal-900 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {forgotForm.formState.isSubmitting
                      ? messages.auth.sendingReset
                      : messages.auth.sendResetBtn}
                  </button>
                  <p className="p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/70 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                    {messages.auth.forgotAdminHelp}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setBannerSuccess(null);
                      setBannerError(null);
                      setScreen('signin');
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>{messages.auth.backToSignIn}</span>
                  </button>
                </form>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 [text-wrap:balance]">
                    {messages.auth.signInTitle}
                  </h1>
                  <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    {messages.auth.signInSubtitle}
                  </p>
                </div>

                {bannerSuccess && (
                  <div
                    role="status"
                    className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/80 flex items-start gap-2.5 text-xs text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{bannerSuccess}</span>
                  </div>
                )}

                {activeError && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/80 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{activeError}</span>
                  </div>
                )}

                <form onSubmit={handleSignIn} className="space-y-4">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {messages.auth.username}
                    </span>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        autoComplete="username"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder={messages.auth.usernamePlaceholder}
                        {...signInForm.register('username')}
                        className={`${inputClassName} pl-10`}
                      />
                    </div>
                    {signInForm.formState.errors.username && (
                      <p className="text-[11px] text-red-600 dark:text-red-400">
                        {messages.auth.usernameHint}
                      </p>
                    )}
                  </label>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        {messages.auth.password}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setBannerError(null);
                          setBannerSuccess(null);
                          const currentUsername = signInForm.getValues('username')?.trim();
                          if (currentUsername && !forgotForm.getValues('identifier')?.trim()) {
                            forgotForm.setValue('identifier', currentUsername);
                          }
                          setScreen('forgot');
                        }}
                        className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer whitespace-nowrap"
                      >
                        {messages.auth.forgotLink}
                      </button>
                    </div>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type={showSignInPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        placeholder="••••••••"
                        {...signInForm.register('password')}
                        className={`${inputClassName} pl-10 pr-10`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowSignInPassword((v) => !v)}
                        aria-label={showSignInPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {showSignInPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                    {signInForm.formState.errors.password && (
                      <p className="text-[11px] text-red-600 dark:text-red-400">
                        {locale === 'km'
                          ? 'ពាក្យសម្ងាត់ត្រូវមានយ៉ាងតិច ៨ តួអក្សរ។'
                          : 'Password must be at least 8 characters.'}
                      </p>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={signInForm.formState.isSubmitting}
                    className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 active:bg-teal-900 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {signInForm.formState.isSubmitting
                      ? messages.auth.signingIn
                      : messages.auth.signInBtn}
                  </button>
                </form>
                <div className="lg:hidden pt-1">
                  <PWAInstallBanner />
                </div>
              </>
            )}
          </div>
        </main>

        {/* Quiet Security Footer */}
        <footer className="px-5 sm:px-8 py-4 border-t border-slate-100 dark:border-slate-900 flex items-center justify-between gap-3 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
            <span>
              {locale === 'km'
                ? 'ការការពារសិទ្ធិតាមតួនាទី'
                : 'Role-Based Access Control'}
            </span>
          </span>
          <span className="whitespace-nowrap shrink-0">
            {messages.app.name} · {locale === 'km' ? 'ភាសាខ្មែរ' : 'English'}
          </span>
        </footer>
      </div>
    </div>
  );
}
