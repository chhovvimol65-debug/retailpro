import React, { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import {
  ensureBrowserSupabaseClient,
  getBrowserSupabaseConfigErrorMessage,
} from '@/src/lib/supabase/client';
import { changePasswordSchema } from '@/src/lib/validation/schemas';
import { useAuth } from '@/src/modules/auth/AuthContext';
import { formatSupabaseAuthError } from '@/src/modules/auth/recovery-url';

export function ProfileSecurityPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, effectivePermissions } = useAuth();
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const form = useForm<z.infer<typeof changePasswordSchema>>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { newPassword: '', confirmPassword: '' },
  });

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

        <section className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <div>
            <h2 className="text-base font-semibold">{messages.profile.effectivePermissionsTitle}</h2>
            <p className="text-xs text-slate-500">
              @{profile?.username}
              {profile?.email ? ` · ${profile.email}` : ''} ·{' '}
              {locale === 'km' ? profile?.roleNameKm ?? profile?.roleKey : profile?.roleNameEn ?? profile?.roleKey}
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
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
