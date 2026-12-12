import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { Locale } from '@/src/types/domain';

export type ConfirmActionSeverity = 'info' | 'warning' | 'danger';

export interface ConfirmActionSpec {
  severity: ConfirmActionSeverity;
  title: string;
  targetLabel?: string;
  targetMeta?: string;
  description: string;
  impactNotes?: string[];
  showReason?: boolean;
  requireReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  minReasonLength?: number;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: (reason: string) => Promise<void> | void;
}

export function isConfirmReasonValid(
  requireReason: boolean | undefined,
  reason: string,
  minLength = 3,
): boolean {
  if (!requireReason) return true;
  return reason.trim().length >= Math.max(1, minLength);
}

interface ActionConfirmDialogProps {
  request: ConfirmActionSpec | null;
  locale: Locale;
  onClose: () => void;
}

export function ActionConfirmDialog({
  request,
  locale,
  onClose,
}: ActionConfirmDialogProps) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!request) {
      setReason('');
      setError(null);
      setSubmitting(false);
      return;
    }
    setReason('');
    setError(null);
    setSubmitting(false);
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [request, submitting, onClose]);

  if (!request) return null;

  const minLen = request.minReasonLength ?? 3;
  const showReasonField = Boolean(request.showReason || request.requireReason);
  const reasonOk = isConfirmReasonValid(request.requireReason, reason, minLen);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!reasonOk) {
      setError(
        locale === 'km'
          ? `សូមបញ្ចូលមូលហេតុយ៉ាងតិច ${minLen} តួអក្សរ។`
          : `Please enter a reason of at least ${minLen} characters.`,
      );
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      await request.onConfirm(reason.trim());
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : locale === 'km'
            ? 'ប្រតិបត្តិការមិនជោគជ័យ។ សូមព្យាយាមម្តងទៀត។'
            : 'Operation failed. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const severityUi =
    request.severity === 'danger'
      ? {
          icon: <ShieldAlert className="w-5 h-5 text-red-700 dark:text-red-400 shrink-0" />,
          impactBox:
            'border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-red-900 dark:text-red-200',
          confirmBtn:
            'bg-red-700 hover:bg-red-800 text-white',
        }
      : request.severity === 'warning'
        ? {
            icon: <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0" />,
            impactBox:
              'border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200',
            confirmBtn:
              'bg-amber-600 hover:bg-amber-700 text-white',
          }
        : {
            icon: <CheckCircle2 className="w-5 h-5 text-teal-700 dark:text-teal-400 shrink-0" />,
            impactBox:
              'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-800 dark:text-slate-200',
            confirmBtn:
              'bg-teal-700 hover:bg-teal-800 text-white',
          };

  const defaultConfirmLabel =
    locale === 'km' ? 'បញ្ជាក់ការអនុវត្ត' : 'Confirm Action';
  const defaultCancelLabel =
    locale === 'km' ? 'បោះបង់' : 'Cancel';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="action-confirm-title"
      onClick={() => {
        if (!submitting) onClose();
      }}
      className="fixed inset-0 z-[70] bg-slate-950/55 flex items-center justify-center p-4"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            {severityUi.icon}
            <div className="min-w-0">
              <h3
                id="action-confirm-title"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                {request.title}
              </h3>
              {(request.targetLabel || request.targetMeta) && (
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums truncate">
                  {request.targetLabel && (
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                      {request.targetLabel}
                    </span>
                  )}
                  {request.targetLabel && request.targetMeta ? ' · ' : ''}
                  {request.targetMeta}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label={request.cancelLabel ?? defaultCancelLabel}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-50 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          {request.description}
        </p>

        {request.impactNotes && request.impactNotes.length > 0 && (
          <div className={`rounded-lg border p-3 space-y-1.5 text-xs ${severityUi.impactBox}`}>
            <p className="font-semibold">
              {locale === 'km' ? 'ផលប៉ះពាល់លើប្រព័ន្ធ' : 'System Impact'}
            </p>
            <ul className="space-y-1 list-disc pl-4">
              {request.impactNotes.map((note, idx) => (
                <li key={idx} className="leading-snug tabular-nums">
                  {note}
                </li>
              ))}
            </ul>
          </div>
        )}

        {showReasonField && (
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
              {request.reasonLabel ??
                (request.requireReason
                  ? locale === 'km'
                    ? 'មូលហេតុ *'
                    : 'Reason *'
                  : locale === 'km'
                    ? 'មូលហេតុ (មិនបង្ខំ)'
                    : 'Reason (Optional)')}
            </span>
            <textarea
              rows={2}
              required={Boolean(request.requireReason)}
              minLength={request.requireReason ? minLen : undefined}
              disabled={submitting}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                request.reasonPlaceholder ??
                (locale === 'km'
                  ? 'បញ្ជាក់មូលហេតុសម្រាប់កំណត់ត្រាសវនកម្ម...'
                  : 'Enter reason for audit log...')
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/30 disabled:opacity-60"
            />
          </label>
        )}

        {error && (
          <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {request.cancelLabel ?? defaultCancelLabel}
          </button>
          <button
            type="submit"
            disabled={submitting || !reasonOk}
            className={`px-4 py-2 rounded-lg text-xs font-medium disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer ${severityUi.confirmBtn}`}
          >
            {submitting
              ? locale === 'km'
                ? 'កំពុងដំណើរការ...'
                : 'Processing...'
              : request.confirmLabel ?? defaultConfirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
