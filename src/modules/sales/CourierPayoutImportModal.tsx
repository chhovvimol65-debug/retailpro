import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import type { Messages } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import type {
  CashSessionRecord,
  CourierFeeRuleRecord,
  CourierPayoutBatchRecord,
  Locale,
  PaymentMethodRecord,
  PayoutImportPreviewRow,
  PayoutImportPreviewSummary,
  PayoutImportRowMatchStatus,
  ShippingProviderRecord,
} from '@/src/types/domain';

interface CourierPayoutImportModalProps {
  open: boolean;
  accessToken: string | null;
  locale: Locale;
  messages: Messages;
  couriers: ShippingProviderRecord[];
  paymentMethods: PaymentMethodRecord[];
  openCashSessions: CashSessionRecord[];
  onClose: () => void;
  onSettled: (result: { batch: CourierPayoutBatchRecord; settledCount: number }) => void | Promise<void>;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read Excel file'));
    reader.readAsDataURL(file);
  });
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `payout-${crypto.randomUUID()}`;
  }
  return `payout-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function CourierPayoutImportModal({
  open,
  accessToken,
  locale,
  messages,
  couriers,
  paymentMethods,
  openCashSessions,
  onClose,
  onSettled,
}: CourierPayoutImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const defaultCourierId = useMemo(() => {
    const jte = couriers.find((c) => c.isActive && c.code === 'JTE');
    return jte?.id ?? couriers.find((c) => c.isActive)?.id ?? couriers[0]?.id ?? '';
  }, [couriers]);

  const activePaymentMethods = useMemo(
    () => paymentMethods.filter((m) => m.isActive),
    [paymentMethods],
  );

  const defaultPaymentMethodId = useMemo(() => {
    const bank =
      activePaymentMethods.find((m) => m.code === 'ABA_KHQR') ??
      activePaymentMethods.find((m) => m.methodType === 'BANK_TRANSFER' || m.methodType === 'MOBILE_BANKING') ??
      activePaymentMethods[0];
    return bank?.id ?? '';
  }, [activePaymentMethods]);

  const [shippingProviderId, setShippingProviderId] = useState(defaultCourierId);
  const [filename, setFilename] = useState('');
  const [parsing, setParsing] = useState(false);
  const [settling, setSettling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [previewRows, setPreviewRows] = useState<PayoutImportPreviewRow[]>([]);
  const [previewSummary, setPreviewSummary] = useState<PayoutImportPreviewSummary | null>(null);
  const [feeRuleUsed, setFeeRuleUsed] = useState<CourierFeeRuleRecord | null>(null);
  const [selectedShipmentIds, setSelectedShipmentIds] = useState<Set<string>>(new Set());

  const [paymentMethodId, setPaymentMethodId] = useState(defaultPaymentMethodId);
  const [cashSessionId, setCashSessionId] = useState(openCashSessions[0]?.id ?? '');
  const [payoutDate, setPayoutDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [courierFxRate, setCourierFxRate] = useState('');
  const [notes, setNotes] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(createIdempotencyKey);
  const [confirmVarianceStep, setConfirmVarianceStep] = useState(false);

  useEffect(() => {
    if (!open) return;
    setShippingProviderId((prev) => prev || defaultCourierId);
    setPaymentMethodId((prev) => prev || defaultPaymentMethodId);
    setCashSessionId((prev) => prev || openCashSessions[0]?.id || '');
    setError(null);
    setConfirmVarianceStep(false);
  }, [defaultCourierId, defaultPaymentMethodId, open, openCashSessions]);

  const selectedMethod = useMemo(
    () => activePaymentMethods.find((m) => m.id === paymentMethodId) ?? null,
    [activePaymentMethods, paymentMethodId],
  );

  const selectableRows = useMemo(
    () => previewRows.filter((r) => r.canSettle && r.shipmentId),
    [previewRows],
  );

  const selectedRows = useMemo(
    () =>
      previewRows.filter(
        (r) => r.canSettle && r.shipmentId && selectedShipmentIds.has(r.shipmentId),
      ),
    [previewRows, selectedShipmentIds],
  );

  const selectedHasVariance = useMemo(
    () => selectedRows.some((r) => r.matchStatus === 'VARIANCE'),
    [selectedRows],
  );

  const selectedTotals = useMemo(() => {
    let codKhr = 0;
    let feeKhr = 0;
    let netKhr = 0;
    for (const row of selectedRows) {
      codKhr += Math.round(row.reportedCodKhr);
      feeKhr += Math.round(row.reportedCourierFeeKhr);
      netKhr += Math.round(row.reportedNetPaidKhr);
    }
    return { codKhr, feeKhr, netKhr };
  }, [selectedRows]);

  if (!open) return null;

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !accessToken) return;

    setParsing(true);
    setError(null);
    setConfirmVarianceStep(false);
    setFilename(file.name);
    setIdempotencyKey(createIdempotencyKey());

    try {
      const base64 = await readFileAsBase64(file);
      const res = await apiFetch<{
        ok: true;
        filename: string;
        providerId: string | null;
        feeRule: CourierFeeRuleRecord;
        rows: PayoutImportPreviewRow[];
        summary: PayoutImportPreviewSummary;
      }>('/api/shipments/import-payout/preview', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          shippingProviderId: shippingProviderId || undefined,
          fileBase64: base64,
          filename: file.name,
        },
      });

      const nextRows = res.rows ?? [];
      setPreviewRows(nextRows);
      setPreviewSummary(res.summary ?? null);
      setFeeRuleUsed(res.feeRule ?? null);

      const defaultIds = new Set<string>();
      const payoutDates: string[] = [];
      for (const r of nextRows) {
        if (r.defaultSelected && r.shipmentId) {
          defaultIds.add(r.shipmentId);
        }
        if (r.payoutDate && r.isPaidStatus) {
          payoutDates.push(r.payoutDate);
        }
      }
      setSelectedShipmentIds(defaultIds);
      if (payoutDates[0]) {
        setPayoutDate(payoutDates[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
      setPreviewRows([]);
      setPreviewSummary(null);
      setSelectedShipmentIds(new Set());
    } finally {
      setParsing(false);
    }
  };

  const toggleRowSelection = (shipmentId: string) => {
    setConfirmVarianceStep(false);
    setSelectedShipmentIds((prev) => {
      const next = new Set(prev);
      if (next.has(shipmentId)) {
        next.delete(shipmentId);
      } else {
        next.add(shipmentId);
      }
      return next;
    });
  };

  const selectAllMatchedOnly = () => {
    setConfirmVarianceStep(false);
    const next = new Set<string>();
    for (const r of previewRows) {
      if (r.canSettle && r.shipmentId && r.matchStatus === 'MATCHED') {
        next.add(r.shipmentId);
      }
    }
    setSelectedShipmentIds(next);
  };

  const selectAllEligible = () => {
    setConfirmVarianceStep(false);
    const next = new Set<string>();
    for (const r of selectableRows) {
      if (r.shipmentId) next.add(r.shipmentId);
    }
    setSelectedShipmentIds(next);
  };

  const clearSelection = () => {
    setConfirmVarianceStep(false);
    setSelectedShipmentIds(new Set());
  };

  const handleSettleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || selectedRows.length === 0) return;

    if (selectedHasVariance && !confirmVarianceStep) {
      setConfirmVarianceStep(true);
      return;
    }

    setSettling(true);
    setError(null);
    try {
      const res = await apiFetch<{
        ok: true;
        batch: CourierPayoutBatchRecord;
        settledCount: number;
      }>('/api/shipments/reconcile-batch', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          idempotencyKey,
          shippingProviderId: shippingProviderId || undefined,
          payoutDate,
          paymentMethodId,
          cashSessionId: selectedMethod?.affectsCashSession ? cashSessionId || null : null,
          courierFxRate: courierFxRate.trim() ? Number(courierFxRate) : null,
          sourceFilename: filename || undefined,
          notes: notes.trim() || undefined,
          acknowledgeVariance: selectedHasVariance,
          items: selectedRows.map((row) => ({
            shipmentId: row.shipmentId!,
            reportedCodKhr: row.reportedCodKhr,
            reportedCourierFeeKhr: row.reportedCourierFeeKhr,
            reportedNetPaidKhr: row.reportedNetPaidKhr,
          })),
        },
      });

      await onSettled({ batch: res.batch, settledCount: res.settledCount });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSettling(false);
    }
  };

  const statusBadge = (status: PayoutImportRowMatchStatus) => {
    switch (status) {
      case 'MATCHED':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
            <CheckCircle2 className="w-3 h-3" />
            {messages.phase5.payoutStatusMatched}
          </span>
        );
      case 'VARIANCE':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
            <AlertTriangle className="w-3 h-3" />
            {messages.phase5.payoutStatusVariance}
          </span>
        );
      case 'ALREADY_SETTLED':
        return (
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            {messages.phase5.payoutStatusSettled}
          </span>
        );
      case 'UNMATCHED_AWB':
        return (
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300">
            {messages.phase5.payoutStatusUnmatched}
          </span>
        );
      case 'NOT_PAID_IN_FILE':
        return (
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400">
            {messages.phase5.payoutStatusNotPaid}
          </span>
        );
      case 'DUPLICATE_IN_FILE':
        return (
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
            {messages.phase5.payoutStatusDuplicate}
          </span>
        );
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-6xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {messages.phase5.payoutImportModalTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {messages.phase5.payoutUploadHint}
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

        {/* Body */}
        <form onSubmit={handleSettleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Upload Toolbar */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 flex flex-wrap items-end gap-3 justify-between">
            <div className="flex flex-wrap items-end gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  {messages.phase5.courierProviderLabel}
                </span>
                <select
                  value={shippingProviderId}
                  onChange={(e) => setShippingProviderId(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  {couriers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {locale === 'km' ? c.nameKm : c.nameEn}
                    </option>
                  ))}
                </select>
              </label>

              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={(e) => void handleFileChange(e)}
                />
                <button
                  type="button"
                  disabled={parsing}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                >
                  {parsing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {parsing
                      ? messages.phase5.payoutPreviewLoading
                      : messages.phase5.payoutSelectFileBtn}
                  </span>
                </button>
              </div>

              {filename && (
                <div className="text-xs text-slate-600 dark:text-slate-300 font-mono pb-1.5">
                  {filename}
                  {feeRuleUsed && (
                    <span className="ml-2 text-[11px] text-slate-400">
                      (Tol: ±{feeRuleUsed.toleranceKhr ?? 100} KHR)
                    </span>
                  )}
                </div>
              )}
            </div>

            {previewRows.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={selectAllMatchedOnly}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                >
                  {locale === 'km' ? 'ជ្រើសតែជួរត្រូវគ្នា' : 'Matched Only'}
                </button>
                <button
                  type="button"
                  onClick={selectAllEligible}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                >
                  {locale === 'km' ? 'ជ្រើសទាំងអស់ដែលអាចទូទាត់' : 'All Eligible'}
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                >
                  {locale === 'km' ? 'សម្អាត' : 'Clear'}
                </button>
              </div>
            )}
          </div>

          {/* Summary Strip */}
          {previewSummary && (
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 tabular-nums text-xs">
              <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900">
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300">
                  {messages.phase5.payoutStatusMatched}
                </div>
                <div className="text-base font-bold text-emerald-900 dark:text-emerald-100">
                  {previewSummary.matchedCount}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900">
                <div className="text-[11px] text-amber-700 dark:text-amber-300">
                  {messages.phase5.payoutStatusVariance}
                </div>
                <div className="text-base font-bold text-amber-900 dark:text-amber-100">
                  {previewSummary.varianceCount}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <div className="text-[11px] text-slate-500">
                  {messages.phase5.payoutStatusSettled}
                </div>
                <div className="text-base font-bold">{previewSummary.alreadySettledCount}</div>
              </div>
              <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900">
                <div className="text-[11px] text-red-700 dark:text-red-300">
                  {messages.phase5.payoutStatusUnmatched}
                </div>
                <div className="text-base font-bold text-red-900 dark:text-red-100">
                  {previewSummary.unmatchedCount}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <div className="text-[11px] text-slate-500">
                  {locale === 'km' ? 'មិនទាន់បង់ / ស្ទួន' : 'Not Paid / Dup'}
                </div>
                <div className="text-base font-bold">
                  {previewSummary.notPaidCount + previewSummary.duplicateCount}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-teal-50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-900">
                <div className="text-[11px] text-teal-700 dark:text-teal-300">
                  {locale === 'km' ? 'ប្រាក់សរុបដែលបានជ្រើស' : 'Selected Net'}
                </div>
                <div className="text-base font-bold text-teal-900 dark:text-teal-100">
                  {selectedTotals.netKhr.toLocaleString()} KHR
                </div>
              </div>
            </div>
          )}

          {/* Preview Table */}
          {previewRows.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 sticky top-0 z-10">
                    <tr>
                      <th className="px-3 py-2 text-center w-9">✓</th>
                      <th className="px-3 py-2 whitespace-nowrap">AWB / Invoice</th>
                      <th className="px-3 py-2 whitespace-nowrap">
                        {messages.phase5.recipientNameLabel}
                      </th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">
                        {locale === 'km' ? 'COD ប្រព័ន្ធ / Excel' : 'COD Sys / Excel'}
                      </th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">
                        {locale === 'km' ? 'សេវា ១% រំពឹង / ជាក់ស្តែង' : 'Fee Exp / Excel'}
                      </th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">
                        {messages.phase5.netPayoutLabel}
                      </th>
                      <th className="px-3 py-2 whitespace-nowrap">
                        {locale === 'km' ? 'ផ្ទៀងផ្ទាត់' : 'Status / Notes'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {previewRows.map((row) => {
                      const isChecked = Boolean(
                        row.shipmentId && selectedShipmentIds.has(row.shipmentId),
                      );
                      return (
                        <tr
                          key={`${row.rowNumber}-${row.awbNumber}`}
                          className={
                            !row.canSettle
                              ? 'bg-slate-50/70 dark:bg-slate-900/40 opacity-75'
                              : isChecked
                                ? 'bg-teal-50/40 dark:bg-teal-950/20'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }
                        >
                          <td className="px-3 py-2 text-center">
                            <input
                              type="checkbox"
                              disabled={!row.canSettle || !row.shipmentId}
                              checked={isChecked}
                              onChange={() =>
                                row.shipmentId && toggleRowSelection(row.shipmentId)
                              }
                              className="rounded border-slate-300 cursor-pointer disabled:cursor-not-allowed"
                            />
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                              {row.awbNumber}
                            </div>
                            <div className="text-[10px] text-slate-500 font-mono">
                              {row.invoiceNumber || (row.waybillSortingCode ? `Bill ${row.waybillSortingCode}` : 'Standalone')}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div>{row.recipientName || '—'}</div>
                            {row.recipientPhone && (
                              <div className="text-[10px] text-slate-500">{row.recipientPhone}</div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <div>
                              {row.systemCodKhr !== null
                                ? `${row.systemCodKhr.toLocaleString()}`
                                : '—'}{' '}
                              / <span className="font-semibold">{row.reportedCodKhr.toLocaleString()}</span>
                            </div>
                            {row.codDiffKhr !== 0 && (
                              <div className="text-[10px] text-amber-600 dark:text-amber-400">
                                Δ {row.codDiffKhr > 0 ? '+' : ''}
                                {row.codDiffKhr.toLocaleString()} KHR
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <div>
                              {row.systemExpectedFeeKhr !== null
                                ? `${row.systemExpectedFeeKhr.toLocaleString()}`
                                : '—'}{' '}
                              / <span className="font-semibold">{row.reportedCourierFeeKhr.toLocaleString()}</span>
                            </div>
                            {row.feeDiffKhr !== 0 && (
                              <div className="text-[10px] text-amber-600 dark:text-amber-400">
                                Δ {row.feeDiffKhr > 0 ? '+' : ''}
                                {row.feeDiffKhr.toLocaleString()} KHR
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap font-semibold text-teal-700 dark:text-teal-400">
                            {row.reportedNetPaidKhr.toLocaleString()} KHR
                          </td>
                          <td className="px-3 py-2">
                            <div className="space-y-1">
                              {statusBadge(row.matchStatus)}
                              {row.varianceReasons.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {row.varianceReasons.map((reason) => (
                                    <span
                                      key={reason}
                                      className="inline-block px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-300"
                                    >
                                      {reason}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Settlement Controls */}
          {previewRows.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/30">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    {messages.phase5.payoutPaymentMethodLabel} *
                  </span>
                  <select
                    required
                    value={paymentMethodId}
                    onChange={(e) => setPaymentMethodId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    {activePaymentMethods.map((m) => (
                      <option key={m.id} value={m.id}>
                        {locale === 'km' ? m.nameKm : m.nameEn} ({m.code})
                      </option>
                    ))}
                  </select>
                </label>

                {selectedMethod?.affectsCashSession && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      {locale === 'km' ? 'វគ្គសាច់ប្រាក់ដែលកំពុងបើក *' : 'Open Cash Session *'}
                    </span>
                    <select
                      required
                      value={cashSessionId}
                      onChange={(e) => setCashSessionId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    >
                      <option value="">
                        {locale === 'km' ? '-- ជ្រើសរើសវគ្គសាច់ប្រាក់ --' : '-- Select Cash Session --'}
                      </option>
                      {openCashSessions.map((cs) => (
                        <option key={cs.id} value={cs.id}>
                          {cs.sessionNumber}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    {messages.phase5.payoutDateLabel} *
                  </span>
                  <input
                    type="date"
                    required
                    value={payoutDate}
                    onChange={(e) => setPayoutDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs tabular-nums"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    {messages.phase5.courierFxRateLabel}
                  </span>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    placeholder="4100"
                    value={courierFxRate}
                    onChange={(e) => setCourierFxRate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs tabular-nums"
                  />
                </label>

                <label className="block space-y-1 sm:col-span-2 lg:col-span-4">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'កំណត់ចំណាំ' : 'Notes'}
                  </span>
                  <input
                    type="text"
                    maxLength={500}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder={
                      locale === 'km'
                        ? 'ឧ. ផ្ទេរ ABA J&T Payout...'
                        : 'e.g. ABA bank transfer J&T batch payout...'
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                </label>
              </div>

              {confirmVarianceStep && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 flex items-center gap-2 text-xs text-amber-800 dark:text-amber-200">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{messages.phase5.payoutVarianceConfirmNotice}</span>
                </div>
              )}
            </div>
          )}

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              {selectedRows.length > 0 && (
                <span>
                  {locale === 'km'
                    ? `បានជ្រើស ${selectedRows.length} ប័ណ្ណ · COD: ${selectedTotals.codKhr.toLocaleString()} Riels · សេវា: ${selectedTotals.feeKhr.toLocaleString()} Riels · សុទ្ធ: ${selectedTotals.netKhr.toLocaleString()} Riels`
                    : `Selected ${selectedRows.length} parcel(s) · COD: ${selectedTotals.codKhr.toLocaleString()} KHR · Fee: ${selectedTotals.feeKhr.toLocaleString()} KHR · Net: ${selectedTotals.netKhr.toLocaleString()} KHR`}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                disabled={settling || selectedRows.length === 0 || !paymentMethodId}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-white text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                  confirmVarianceStep
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-teal-700 hover:bg-teal-800'
                }`}
              >
                {settling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {confirmVarianceStep
                    ? locale === 'km'
                      ? 'បញ្ជាក់ការទូទាត់ (មានភាពខុសគ្នា)'
                      : 'Confirm Settle with Variance'
                    : messages.phase5.payoutBatchSettleBtn}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
