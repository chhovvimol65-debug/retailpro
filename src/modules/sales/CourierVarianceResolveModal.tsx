import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  CheckCircle2,
  FileWarning,
  History,
  Loader2,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { Messages } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import {
  deriveCourierDisplayStatus,
  getCourierDisplayLabel,
} from '@/src/lib/utils/courierDisplayStatus';
import type {
  CashSessionRecord,
  CourierShipmentRecord,
  CourierVarianceResolutionRecord,
  CourierVarianceResolutionType,
  Locale,
  PaymentMethodRecord,
} from '@/src/types/domain';

export interface CourierVarianceResolveModalProps {
  open: boolean;
  shipment: CourierShipmentRecord | null;
  accessToken: string | null;
  locale: Locale;
  messages: Messages;
  paymentMethods: PaymentMethodRecord[];
  openCashSessions: CashSessionRecord[];
  initialHistory?: CourierVarianceResolutionRecord[];
  onClose: () => void;
  onResolved: (result: {
    shipment: CourierShipmentRecord;
    resolutionRecord: CourierVarianceResolutionRecord;
  }) => void | Promise<void>;
}

function createVarianceIdempotencyKey(shipmentId?: string | null): string {
  const prefix = shipmentId ? `var-${shipmentId.slice(0, 8)}` : 'var';
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function CourierVarianceResolveModal({
  open,
  shipment,
  accessToken,
  locale,
  messages,
  paymentMethods,
  openCashSessions,
  initialHistory,
  onClose,
  onResolved,
}: CourierVarianceResolveModalProps) {
  const activePaymentMethods = useMemo(
    () => paymentMethods.filter((m) => m.isActive),
    [paymentMethods],
  );

  const defaultPaymentMethodId = useMemo(() => {
    const bank =
      activePaymentMethods.find((m) => m.code === 'ABA_KHQR') ??
      activePaymentMethods.find(
        (m) => m.methodType === 'BANK_TRANSFER' || m.methodType === 'MOBILE_BANKING',
      ) ??
      activePaymentMethods[0];
    return bank?.id ?? '';
  }, [activePaymentMethods]);

  const [resolution, setResolution] = useState<CourierVarianceResolutionType>('RECEIVED_LATER');
  const [paymentMethodId, setPaymentMethodId] = useState(defaultPaymentMethodId);
  const [cashSessionId, setCashSessionId] = useState(openCashSessions[0]?.id ?? '');
  const [receivedAmountKhr, setReceivedAmountKhr] = useState('');
  const [resolutionDate, setResolutionDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [note, setNote] = useState('');
  const [confirmWriteOff, setConfirmWriteOff] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createVarianceIdempotencyKey(shipment?.id),
  );

  const [history, setHistory] = useState<CourierVarianceResolutionRecord[]>(
    initialHistory ?? [],
  );
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    if (!open || !shipment || !accessToken) return;
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      const res = await apiFetch<{
        ok: true;
        schemaPending?: boolean;
        resolutions: CourierVarianceResolutionRecord[];
      }>(`/api/shipments/${shipment.id}/variance-resolutions`, {
        accessToken,
        locale,
      });
      setHistory(res.resolutions ?? []);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoadingHistory(false);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR, open, shipment]);

  useEffect(() => {
    if (!open || !shipment) return;
    setError(null);
    setHistoryError(null);
    setResolution('RECEIVED_LATER');
    setPaymentMethodId((prev) => prev || defaultPaymentMethodId);
    setCashSessionId((prev) => prev || openCashSessions[0]?.id || '');
    const defaultShortage =
      shipment.shortageAmountKhr !== null &&
      shipment.shortageAmountKhr !== undefined &&
      shipment.shortageAmountKhr > 0
        ? Math.round(shipment.shortageAmountKhr)
        : 0;
    setReceivedAmountKhr(defaultShortage > 0 ? String(defaultShortage) : '');
    setResolutionDate(new Date().toISOString().slice(0, 10));
    setNote('');
    setConfirmWriteOff(false);
    setIdempotencyKey(createVarianceIdempotencyKey(shipment.id));

    if (initialHistory) {
      setHistory(initialHistory);
    } else if (accessToken) {
      void loadHistory();
    } else {
      setHistory([]);
    }
  }, [
    accessToken,
    defaultPaymentMethodId,
    initialHistory,
    loadHistory,
    open,
    openCashSessions,
    shipment,
  ]);

  const selectedMethod = useMemo(
    () => activePaymentMethods.find((m) => m.id === paymentMethodId) ?? null,
    [activePaymentMethods, paymentMethodId],
  );

  if (!open || !shipment) return null;

  const isSettled = shipment.reconciliationStatus === 'SETTLED';
  const shortageKhr = Math.max(0, Math.round(Number(shipment.shortageAmountKhr ?? 0)));
  const derived = deriveCourierDisplayStatus({
    deliveryStatus: shipment.saleDeliveryStatus ?? null,
    reviewStatus: shipment.reviewStatus,
    reconciliationStatus: shipment.reconciliationStatus,
    saleStatus: shipment.saleStatus ?? null,
    saleId: shipment.saleId ?? null,
    codAmountKhr: shipment.codAmountKhr,
    varianceReason: shipment.varianceReason ?? null,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || isSettled) return;

    const trimmedNote = note.trim();
    if (trimmedNote.length < 3) {
      setError(
        locale === 'km'
          ? 'សូមបញ្ចូលកំណត់ចំណាំមូលហេតុយ៉ាងតិច ៣ តួអក្សរ។'
          : 'Please enter a resolution note of at least 3 characters.',
      );
      return;
    }

    if (resolution === 'RECEIVED_LATER') {
      if (!paymentMethodId) {
        setError(
          locale === 'km'
            ? 'សូមជ្រើសរើសវិធីសាស្ត្រទូទាត់។'
            : 'Please select a payment method.',
        );
        return;
      }
      if (selectedMethod?.affectsCashSession && !cashSessionId) {
        setError(
          locale === 'km'
            ? 'សូមជ្រើសរើសវគ្គសាច់ប្រាក់ដែលកំពុងបើក។'
            : 'Please select an open cash session.',
        );
        return;
      }
    }

    if (resolution === 'WRITE_OFF' && !confirmWriteOff) {
      setError(messages.phase5.resolutionWriteOffConfirm);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const parsedReceivedKhr =
        receivedAmountKhr.trim() !== '' && Number.isFinite(Number(receivedAmountKhr))
          ? Math.round(Number(receivedAmountKhr))
          : undefined;

      const bodyPayload: Record<string, unknown> = {
        idempotencyKey,
        resolution,
        note: trimmedNote,
        resolutionDate,
      };
      if (resolution === 'RECEIVED_LATER') {
        bodyPayload.paymentMethodId = paymentMethodId;
        if (selectedMethod?.affectsCashSession && cashSessionId) {
          bodyPayload.cashSessionId = cashSessionId;
        }
        if (parsedReceivedKhr !== undefined && parsedReceivedKhr > 0) {
          bodyPayload.receivedAmountKhr = parsedReceivedKhr;
        }
      }

      const res = await apiFetch<{
        ok: true;
        shipment: CourierShipmentRecord;
        resolutionRecord: CourierVarianceResolutionRecord;
      }>(`/api/shipments/${shipment.id}/resolve-variance`, {
        method: 'POST',
        accessToken,
        locale,
        body: bodyPayload,
      });

      await onResolved({
        shipment: res.shipment,
        resolutionRecord: res.resolutionRecord,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const resolutionLabelForHistory = (type: CourierVarianceResolutionType) => {
    switch (type) {
      case 'RECEIVED_LATER':
        return messages.phase5.resolutionReceivedLater;
      case 'WRITE_OFF':
        return messages.phase5.resolutionWriteOff;
      case 'DISPUTE':
        return messages.phase5.resolutionDispute;
    }
  };

  const submitDisabled =
    submitting ||
    isSettled ||
    note.trim().length < 3 ||
    (resolution === 'RECEIVED_LATER' &&
      (!paymentMethodId || Boolean(selectedMethod?.affectsCashSession && !cashSessionId))) ||
    (resolution === 'WRITE_OFF' && !confirmWriteOff);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-2xl max-h-[92vh] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <FileWarning className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
                {messages.phase5.resolveVarianceModalTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {messages.phase5.resolveVarianceSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label={messages.controls.cancel}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Shipment Summary Strip */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-3.5 space-y-2.5 tabular-nums text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {shipment.awbNumber}
                </span>
                {shipment.invoiceNumber && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300">
                    {shipment.invoiceNumber}
                  </span>
                )}
                {shipment.recipientNameWaybill && (
                  <span className="text-slate-600 dark:text-slate-400">
                    {shipment.recipientNameWaybill}
                  </span>
                )}
              </div>
              <span
                className={`inline-block px-2 py-0.5 rounded border text-[11px] font-semibold ${derived.badgeClass}`}
              >
                {getCourierDisplayLabel(derived, locale)}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 border-t border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {messages.phase5.codAmountKhrLabel}
                </div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {Math.round(shipment.codAmountKhr).toLocaleString()} {locale === 'km' ? 'រៀល' : 'KHR'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {locale === 'km' ? 'ប្រាក់បានទទួល' : 'Reported Net Paid'}
                </div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {shipment.reportedNetPaidKhr !== null && shipment.reportedNetPaidKhr !== undefined
                    ? `${Math.round(shipment.reportedNetPaidKhr).toLocaleString()} ${locale === 'km' ? 'រៀល' : 'KHR'}`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {locale === 'km' ? 'ទឹកប្រាក់ខ្វះនៅសល់' : 'Remaining Shortage'}
                </div>
                <div className="font-bold text-orange-700 dark:text-orange-300">
                  {shortageKhr.toLocaleString()} {locale === 'km' ? 'រៀល' : 'KHR'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {locale === 'km' ? 'មូលហេតុប្រព័ន្ធ' : 'Variance Code'}
                </div>
                <div className="font-mono text-[11px] text-amber-700 dark:text-amber-300 truncate">
                  {shipment.varianceReason || '—'}
                </div>
              </div>
            </div>
          </div>

          {!isSettled && (
            <>
              {/* Resolution Mode Selector */}
              <div className="space-y-1.5">
                <span className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {messages.phase5.resolutionTypeLabel}
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        key: 'RECEIVED_LATER',
                        label: messages.phase5.resolutionReceivedLater,
                        hint:
                          locale === 'km'
                            ? 'អ្នកដឹកផ្ទេរប្រាក់ខ្វះបន្ថែម'
                            : 'Record late courier payment',
                      },
                      {
                        key: 'WRITE_OFF',
                        label: messages.phase5.resolutionWriteOff,
                        hint:
                          locale === 'km'
                            ? 'បិទសមតុល្យ (កាត់ជាចំណាយដឹកជញ្ជូន)'
                            : 'Clear AR (Write-Off Expense / CR 1100)',
                      },
                      {
                        key: 'DISPUTE',
                        label: messages.phase5.resolutionDispute,
                        hint:
                          locale === 'km'
                            ? 'រក្សាទុកបើកសម្រាប់តាមដាន'
                            : 'Keep open & escalate dispute',
                      },
                    ] as const
                  ).map((opt) => {
                    const selected = resolution === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          setResolution(opt.key);
                          setError(null);
                        }}
                        className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                          selected
                            ? 'border-teal-700 bg-teal-50/70 dark:bg-teal-950/30 dark:border-teal-500 text-slate-900 dark:text-slate-100'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="text-xs font-semibold flex items-center gap-1.5">
                          {opt.key === 'RECEIVED_LATER' ? (
                            <Banknote className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
                          ) : opt.key === 'WRITE_OFF' ? (
                            <ShieldAlert className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                          ) : (
                            <FileWarning className="w-3.5 h-3.5 text-orange-700 dark:text-orange-400 shrink-0" />
                          )}
                          <span>{opt.label}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                          {opt.hint}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Conditional Fields by Resolution Mode */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.resolutionDateLabel} *
                  </span>
                  <input
                    type="date"
                    required
                    value={resolutionDate}
                    onChange={(e) => setResolutionDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>

                {resolution === 'RECEIVED_LATER' && (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      {messages.phase5.resolutionReceivedAmountLabel}
                    </span>
                    <input
                      type="number"
                      min={1}
                      step="100"
                      value={receivedAmountKhr}
                      onChange={(e) => setReceivedAmountKhr(e.target.value)}
                      placeholder={shortageKhr > 0 ? String(shortageKhr) : '0'}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                    />
                  </label>
                )}

                {resolution === 'RECEIVED_LATER' && (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      {messages.phase5.payoutPaymentMethodLabel} *
                    </span>
                    <select
                      required
                      value={paymentMethodId}
                      onChange={(e) => setPaymentMethodId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      {activePaymentMethods.map((m) => (
                        <option key={m.id} value={m.id}>
                          {locale === 'km' ? m.nameKm : m.nameEn} ({m.code})
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {resolution === 'RECEIVED_LATER' && selectedMethod?.affectsCashSession && (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      {locale === 'km' ? 'វគ្គសាច់ប្រាក់ដែលកំពុងបើក *' : 'Open Cash Session *'}
                    </span>
                    <select
                      required
                      value={cashSessionId}
                      onChange={(e) => setCashSessionId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      <option value="">
                        {locale === 'km'
                          ? '-- ជ្រើសរើសវគ្គសាច់ប្រាក់ --'
                          : '-- Select Cash Session --'}
                      </option>
                      {openCashSessions.map((cs) => (
                        <option key={cs.id} value={cs.id}>
                          {cs.sessionNumber}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              {resolution === 'WRITE_OFF' && (
                <label className="flex items-start gap-2.5 p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/25 text-xs text-amber-900 dark:text-amber-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmWriteOff}
                    onChange={(e) => setConfirmWriteOff(e.target.checked)}
                    className="mt-0.5 rounded border-amber-400 cursor-pointer"
                  />
                  <span>{messages.phase5.resolutionWriteOffConfirm}</span>
                </label>
              )}

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {messages.phase5.resolutionNoteLabel} *
                </span>
                <textarea
                  rows={2}
                  required
                  minLength={3}
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={
                    locale === 'km'
                      ? 'បញ្ជាក់មូលហេតុ ឬលេខយោងផ្ទេរប្រាក់ (យ៉ាងតិច ៣ តួអក្សរ)...'
                      : 'Enter transfer reference, dispute details, or approval reason (min 3 characters)...'
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
            </>
          )}

          {/* Resolution History */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-3.5 py-2 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
              <History className="w-3.5 h-3.5 text-slate-500" />
              <span>{messages.phase5.resolutionHistoryTitle}</span>
            </div>

            {loadingHistory ? (
              <div className="p-4 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{messages.controls.checking}</span>
              </div>
            ) : historyError ? (
              <div className="p-3 text-xs text-red-700 dark:text-red-300">{historyError}</div>
            ) : history.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                {messages.phase5.resolutionHistoryEmpty}
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs tabular-nums">
                {history.map((rec) => {
                  const actorName =
                    locale === 'km'
                      ? rec.resolvedByNameKm || rec.resolvedByNameEn || rec.resolvedByUsername
                      : rec.resolvedByNameEn || rec.resolvedByNameKm || rec.resolvedByUsername;
                  return (
                    <div key={rec.id} className="p-3 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {resolutionLabelForHistory(rec.resolution)}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-300">
                            {rec.previousReconciliationStatus} → {rec.resultingReconciliationStatus}
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-500">
                          {rec.resolutionDate}
                          {actorName ? ` · ${actorName}` : ''}
                        </span>
                      </div>
                      <p className="text-slate-700 dark:text-slate-300">{rec.note}</p>
                      {(rec.resolvedAmountKhr > 0 || rec.remainingShortageKhr !== null) && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {rec.resolvedAmountKhr > 0 && (
                            <span>
                              {locale === 'km' ? 'ទឹកប្រាក់ដោះស្រាយ៖ ' : 'Resolved: '}
                              {Math.round(rec.resolvedAmountKhr).toLocaleString()}{' '}
                              {locale === 'km' ? 'រៀល' : 'KHR'}
                            </span>
                          )}
                          {rec.remainingShortageKhr !== null && (
                            <span className={rec.resolvedAmountKhr > 0 ? 'ml-3' : ''}>
                              {locale === 'km' ? 'ខ្វះនៅសល់៖ ' : 'Remaining Shortage: '}
                              {Math.round(rec.remainingShortageKhr).toLocaleString()}{' '}
                              {locale === 'km' ? 'រៀល' : 'KHR'}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
            {!isSettled && (
              <button
                type="submit"
                disabled={submitDisabled}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {submitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                <span>
                  {submitting ? messages.controls.checking : messages.phase5.resolveVarianceBtn}
                </span>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
