import React, { useCallback, useEffect, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { AlertCircle, CheckCircle2, KeyRound, ShieldCheck, Trash2 } from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import {
  ensureBrowserSupabaseClient,
  getBrowserSupabaseConfigErrorMessage,
} from '@/src/lib/supabase/client';
import { changePasswordSchema } from '@/src/lib/validation/schemas';
import { useAuth } from '@/src/modules/auth/AuthContext';
import { formatSupabaseAuthError } from '@/src/modules/auth/recovery-url';

interface EnrolledFactorItem {
  id: string;
  friendlyName: string | null;
  status: string;
  factorType: string;
}

interface PendingTotpEnrollment {
  factorId: string;
  qrCodeDataUri: string | null;
  secret: string;
}

function toSafeQrDataUri(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (
    trimmed.startsWith('data:image/svg+xml;utf8,') ||
    trimmed.startsWith('data:image/svg+xml;base64,') ||
    trimmed.startsWith('data:image/png;base64,')
  ) {
    return trimmed;
  }
  return null;
}

export function ProfileSecurityPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, effectivePermissions } = useAuth();
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [mfaLoading, setMfaLoading] = useState(true);
  const [mfaSubmitting, setMfaSubmitting] = useState(false);
  const [currentAal, setCurrentAal] = useState<'aal1' | 'aal2' | null>(null);
  const [factors, setFactors] = useState<EnrolledFactorItem[]>([]);
  const [pendingEnroll, setPendingEnroll] = useState<PendingTotpEnrollment | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [elevateFactorId, setElevateFactorId] = useState<string | null>(null);
  const [confirmUnenrollId, setConfirmUnenrollId] = useState<string | null>(null);
  const [mfaStatusMsg, setMfaStatusMsg] = useState<string | null>(null);
  const [mfaErrorMsg, setMfaErrorMsg] = useState<string | null>(null);

  const form = useForm<z.infer<typeof changePasswordSchema>>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { newPassword: '', confirmPassword: '' },
  });

  const loadMfaState = useCallback(async () => {
    setMfaLoading(true);
    try {
      const supabase = await ensureBrowserSupabaseClient();
      if (!supabase) {
        setMfaLoading(false);
        return;
      }
      const [aalResult, factorResult] = await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
      ]);
      if (!aalResult.error && aalResult.data) {
        const level = aalResult.data.currentLevel;
        setCurrentAal(level === 'aal2' ? 'aal2' : 'aal1');
      }
      if (!factorResult.error && factorResult.data) {
        const totpFactors: EnrolledFactorItem[] = (factorResult.data.totp ?? []).map((f) => ({
          id: f.id,
          friendlyName: f.friendly_name ?? null,
          status: f.status,
          factorType: f.factor_type,
        }));
        setFactors(totpFactors);
        const firstVerified = totpFactors.find((f) => f.status === 'verified');
        setElevateFactorId(firstVerified ? firstVerified.id : null);
      }
    } catch {
      // Ignore silent load errors; surfaced on user action if config missing
    } finally {
      setMfaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMfaState();
  }, [loadMfaState]);

  const handleChangePassword = form.handleSubmit(async (values) => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const supabase = await ensureBrowserSupabaseClient();
      if (!supabase) {
        setErrorMsg(getBrowserSupabaseConfigErrorMessage(locale));
        return;
      }
      const { error } = await supabase.auth.updateUser({ password: values.newPassword });
      if (error) {
        setErrorMsg(formatSupabaseAuthError(error.message, locale));
        return;
      }
      if (accessToken) {
        void apiFetch('/api/auth/password-changed', {
          method: 'POST',
          accessToken,
          locale,
          body: { source: 'profile' },
        }).catch(() => undefined);
      }
      form.reset();
      setStatusMsg(messages.auth.passwordUpdated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? formatSupabaseAuthError(err.message, locale)
          : messages.errors.INTERNAL_ERROR,
      );
    }
  });

  const handleStartEnroll = async () => {
    setMfaErrorMsg(null);
    setMfaStatusMsg(null);
    setMfaSubmitting(true);
    try {
      const supabase = await ensureBrowserSupabaseClient();
      if (!supabase) {
        setMfaErrorMsg(getBrowserSupabaseConfigErrorMessage(locale));
        return;
      }
      const unverifiedTotp = factors.filter((f) => f.status !== 'verified');
      for (const stale of unverifiedTotp) {
        await supabase.auth.mfa.unenroll({ factorId: stale.id }).catch(() => undefined);
      }
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: 'RetailPro Authenticator',
      });
      if (error || !data) {
        setMfaErrorMsg(
          error ? formatSupabaseAuthError(error.message, locale) : messages.errors.INTERNAL_ERROR,
        );
        return;
      }
      setPendingEnroll({
        factorId: data.id,
        qrCodeDataUri: toSafeQrDataUri(data.totp.qr_code),
        secret: data.totp.secret,
      });
      setTotpCode('');
      await loadMfaState();
    } catch (err) {
      setMfaErrorMsg(
        err instanceof Error
          ? formatSupabaseAuthError(err.message, locale)
          : messages.errors.INTERNAL_ERROR,
      );
    } finally {
      setMfaSubmitting(false);
    }
  };

  const handleCancelEnroll = async () => {
    setMfaErrorMsg(null);
    const factorId = pendingEnroll?.factorId;
    setPendingEnroll(null);
    setTotpCode('');
    if (!factorId) return;
    try {
      const supabase = await ensureBrowserSupabaseClient();
      if (supabase) {
        await supabase.auth.mfa.unenroll({ factorId }).catch(() => undefined);
        await loadMfaState();
      }
    } catch {
      // Ignore cleanup failure
    }
  };

  const handleVerifyCode = async (targetFactorId: string) => {
    setMfaErrorMsg(null);
    setMfaStatusMsg(null);
    const normalized = totpCode.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(normalized)) {
      setMfaErrorMsg(messages.profile.mfaCodeInvalid);
      return;
    }

    setMfaSubmitting(true);
    try {
      const supabase = await ensureBrowserSupabaseClient();
      if (!supabase) {
        setMfaErrorMsg(getBrowserSupabaseConfigErrorMessage(locale));
        return;
      }
      const challengeRes = await supabase.auth.mfa.challenge({ factorId: targetFactorId });
      if (challengeRes.error || !challengeRes.data) {
        setMfaErrorMsg(
          challengeRes.error
            ? formatSupabaseAuthError(challengeRes.error.message, locale)
            : messages.errors.INTERNAL_ERROR,
        );
        return;
      }
      const verifyRes = await supabase.auth.mfa.verify({
        factorId: targetFactorId,
        challengeId: challengeRes.data.id,
        code: normalized,
      });
      if (verifyRes.error) {
        setMfaErrorMsg(formatSupabaseAuthError(verifyRes.error.message, locale));
        return;
      }
      await supabase.auth.refreshSession();
      setPendingEnroll(null);
      setTotpCode('');
      setMfaStatusMsg(messages.profile.mfaVerifiedToast);
      await loadMfaState();
    } catch (err) {
      setMfaErrorMsg(
        err instanceof Error
          ? formatSupabaseAuthError(err.message, locale)
          : messages.errors.INTERNAL_ERROR,
      );
    } finally {
      setMfaSubmitting(false);
    }
  };

  const handleUnenroll = async (factorId: string) => {
    setMfaErrorMsg(null);
    setMfaStatusMsg(null);
    setMfaSubmitting(true);
    try {
      const supabase = await ensureBrowserSupabaseClient();
      if (!supabase) {
        setMfaErrorMsg(getBrowserSupabaseConfigErrorMessage(locale));
        return;
      }
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      if (error) {
        setMfaErrorMsg(formatSupabaseAuthError(error.message, locale));
        return;
      }
      await supabase.auth.refreshSession().catch(() => undefined);
      setConfirmUnenrollId(null);
      if (pendingEnroll?.factorId === factorId) {
        setPendingEnroll(null);
      }
      setMfaStatusMsg(messages.profile.mfaUnenrolledToast);
      await loadMfaState();
    } catch (err) {
      setMfaErrorMsg(
        err instanceof Error
          ? formatSupabaseAuthError(err.message, locale)
          : messages.errors.INTERNAL_ERROR,
      );
    } finally {
      setMfaSubmitting(false);
    }
  };

  const verifiedFactors = factors.filter((f) => f.status === 'verified');
  const needsElevation = verifiedFactors.length > 0 && currentAal !== 'aal2' && !pendingEnroll;

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight">{messages.profile.title}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">{messages.profile.subtitle}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <h2 className="text-base font-semibold">{messages.profile.changePasswordTitle}</h2>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {statusMsg && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{statusMsg}</span>
            </div>
          )}

          <form onSubmit={handleChangePassword} className="space-y-4">
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.auth.newPassword}</span>
              <input
                type="password"
                autoComplete="new-password"
                {...form.register('newPassword')}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
              {form.formState.errors.newPassword && (
                <p className="text-[11px] text-red-600 dark:text-red-400">
                  {locale === 'km'
                    ? 'ពាក្យសម្ងាត់ថ្មីត្រូវមានយ៉ាងតិច ៨ តួអក្សរ។'
                    : 'Password must be at least 8 characters.'}
                </p>
              )}
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.auth.confirmPassword}</span>
              <input
                type="password"
                autoComplete="new-password"
                {...form.register('confirmPassword')}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
              {form.formState.errors.confirmPassword && (
                <p className="text-[11px] text-red-600 dark:text-red-400">
                  {locale === 'km'
                    ? 'ការបញ្ជាក់ពាក្យសម្ងាត់មិនត្រូវគ្នាទេ។'
                    : 'Passwords do not match.'}
                </p>
              )}
            </label>
            <button
              type="submit"
              disabled={form.formState.isSubmitting}
              className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              {messages.auth.updatePasswordBtn}
            </button>
          </form>
        </section>

        <section className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                <span>{messages.profile.mfaTitle}</span>
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {messages.profile.mfaSubtitle}
              </p>
            </div>
            {!mfaLoading && currentAal && (
              <span
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap ${
                  currentAal === 'aal2'
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                    : 'bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900'
                }`}
              >
                {currentAal === 'aal2' ? messages.profile.mfaAal2 : messages.profile.mfaAal1}
              </span>
            )}
          </div>

          {mfaErrorMsg && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{mfaErrorMsg}</span>
            </div>
          )}

          {mfaStatusMsg && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{mfaStatusMsg}</span>
            </div>
          )}

          {mfaLoading ? (
            <p className="text-xs text-slate-500">{messages.profile.mfaLoading}</p>
          ) : (
            <div className="space-y-4">
              {pendingEnroll && (
                <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 space-y-3">
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    {messages.profile.mfaScanQr}
                  </p>
                  {pendingEnroll.qrCodeDataUri && (
                    <div className="inline-block p-2 bg-white rounded-lg border border-slate-200">
                      <img
                        src={pendingEnroll.qrCodeDataUri}
                        alt="TOTP QR Code"
                        className="w-36 h-36 object-contain"
                      />
                    </div>
                  )}
                  <div className="space-y-1">
                    <span className="text-[11px] font-medium text-slate-500">
                      {messages.profile.mfaManualSecret}
                    </span>
                    <div className="px-3 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-mono break-all select-all">
                      {pendingEnroll.secret}
                    </div>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    {messages.profile.mfaVerifyPrompt}
                  </p>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex-1 min-w-[160px] space-y-1">
                      <span className="text-xs font-medium">{messages.profile.mfaCodeLabel}</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        placeholder={messages.profile.mfaCodePlaceholder}
                        value={totpCode}
                        onChange={(e) => setTotpCode(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono tracking-widest"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={mfaSubmitting}
                      onClick={() => void handleVerifyCode(pendingEnroll.factorId)}
                      className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                    >
                      {messages.profile.mfaVerifyBtn}
                    </button>
                    <button
                      type="button"
                      disabled={mfaSubmitting}
                      onClick={() => void handleCancelEnroll()}
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                    >
                      {messages.profile.mfaCancelEnroll}
                    </button>
                  </div>
                </div>
              )}

              {needsElevation && elevateFactorId && (
                <div className="p-4 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 space-y-3">
                  <div className="space-y-1">
                    <h3 className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                      {messages.profile.mfaElevateTitle}
                    </h3>
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      {messages.profile.mfaElevateHint}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex-1 min-w-[160px] space-y-1">
                      <span className="text-xs font-medium">{messages.profile.mfaCodeLabel}</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        placeholder={messages.profile.mfaCodePlaceholder}
                        value={totpCode}
                        onChange={(e) => setTotpCode(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono tracking-widest"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={mfaSubmitting}
                      onClick={() => void handleVerifyCode(elevateFactorId)}
                      className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                    >
                      {messages.profile.mfaVerifyBtn}
                    </button>
                  </div>
                </div>
              )}

              {verifiedFactors.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-medium text-slate-500">
                    {messages.profile.mfaEnrolledFactors}
                  </h3>
                  <div className="space-y-2">
                    {verifiedFactors.map((factor) => (
                      <div
                        key={factor.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <KeyRound className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                          <span className="font-medium">
                            {factor.friendlyName || 'Authenticator TOTP'}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 text-[10px]">
                            {messages.profile.mfaEnabled}
                          </span>
                        </div>
                        {confirmUnenrollId === factor.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={mfaSubmitting}
                              onClick={() => void handleUnenroll(factor.id)}
                              className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                            >
                              {messages.profile.mfaUnenrollConfirm}
                            </button>
                            <button
                              type="button"
                              disabled={mfaSubmitting}
                              onClick={() => setConfirmUnenrollId(null)}
                              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] cursor-pointer"
                            >
                              {messages.profile.mfaUnenrollCancel}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={mfaSubmitting}
                            onClick={() => setConfirmUnenrollId(factor.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 text-[11px] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>{messages.profile.mfaUnenrollBtn}</span>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!pendingEnroll && verifiedFactors.length === 0 && (
                <div className="flex items-center justify-between gap-3 pt-1">
                  <span className="text-xs text-slate-500">{messages.profile.mfaNotEnrolled}</span>
                  <button
                    type="button"
                    disabled={mfaSubmitting}
                    onClick={() => void handleStartEnroll()}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    {messages.profile.mfaEnrollBtn}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="lg:col-span-2 p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <div>
            <h2 className="text-base font-semibold">{messages.profile.effectivePermissionsTitle}</h2>
            <p className="text-xs text-slate-500">
              @{profile?.username}
              {profile?.email ? ` · ${profile.email}` : ''} ·{' '}
              {locale === 'km' ? profile?.roleNameKm ?? profile?.roleKey : profile?.roleNameEn ?? profile?.roleKey}
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-2">
            {effectivePermissions.map((perm) => (
              <div
                key={perm}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-700 dark:text-slate-300"
              >
                {perm}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
