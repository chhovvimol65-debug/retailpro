import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import type { Messages } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import {
  buildWeeklyCloseBatchPlan,
  getCourierAttentionReasonLabel,
  getCourierDisplayLabel,
  partitionShipmentsForWeeklyClose,
} from '@/src/lib/utils/courierDisplayStatus';
import {
  DEFAULT_JT_FEE_RULE,
  MAX_PAYOUT_IMPORT_FILE_BYTES,
  type CourierFeeRuleParams,
} from '@/src/lib/utils/courierShipments';
import type {
  CashSessionRecord,
  CourierFeeRuleRecord,
  CourierPayoutBatchRecord,
  CourierShipmentRecord,
  Locale,
  PaymentMethodRecord,
  PayoutDuplicateFileWarning,
  PayoutImportPreviewRow,
  PayoutImportPreviewSummary,
  PayoutImportRowMatchStatus,
  ShippingProviderRecord,
} from '@/src/types/domain';

export interface CourierPayoutImportModalProps {
  open: boolean;
  accessToken: string | null;
  locale: Locale;
  messages: Messages;
  couriers: ShippingProviderRecord[];
  paymentMethods: PaymentMethodRecord[];
  openCashSessions: CashSessionRecord[];
  feeRules?: CourierFeeRuleRecord[];
  canApproveVariance?: boolean;
  initialMode?: 'CLOSE' | 'EXCEL';
  initialShipments?: CourierShipmentRecord[];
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

function resolveFeeRuleParams(
  providerId: string,
  feeRules: readonly CourierFeeRuleRecord[],
): CourierFeeRuleParams {
  const active =
    feeRules.find((r) => r.isActive && r.shippingProviderId === providerId) ??
    feeRules.find((r) => r.isActive) ??
    null;
  if (!active) {
    return { ...DEFAULT_JT_FEE_RULE, toleranceKhr: 100 };
  }
  return {
    feePct: Number(active.feePct ?? 1),
    roundingStepKhr: Number(active.roundingStepKhr ?? 100),
    roundingMode: active.roundingMode ?? 'CEIL',
    minFeeKhr: Number(active.minFeeKhr ?? 0),
    maxFeeKhr: active.maxFeeKhr !== null && active.maxFeeKhr !== undefined ? Number(active.maxFeeKhr) : null,
    toleranceKhr: Number(active.toleranceKhr ?? 100),
  };
}

export function CourierPayoutImportModal({
  open,
  accessToken,
  locale,
  messages,
  couriers,
  paymentMethods,
  openCashSessions,
  feeRules = [],
  canApproveVariance = false,
  initialMode = 'CLOSE',
  initialShipments,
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

  const [mode, setMode] = useState<'CLOSE' | 'EXCEL'>(initialMode);
  const [shippingProviderId, setShippingProviderId] = useState(defaultCourierId);
  const [filename, setFilename] = useState('');
  const [parsing, setParsing] = useState(false);
  const [settling, setSettling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Weekly Close state
  const [closeShipments, setCloseShipments] = useState<CourierShipmentRecord[]>(initialShipments ?? []);
  const [loadingCloseShipments, setLoadingCloseShipments] = useState(false);
  const [closeSelectedIds, setCloseSelectedIds] = useState<Set<string>>(() => {
    if (!initialShipments) return new Set();
    const { readyShipments } = partitionShipmentsForWeeklyClose(initialShipments);
    return new Set(readyShipments.map((r) => r.shipment.id));
  });
  const [transferredAmountInput, setTransferredAmountInput] = useState<string>(() => {
    if (!initialShipments) return '';
    const { readyShipments } = partitionShipmentsForWeeklyClose(initialShipments);
    const total = readyShipments.reduce((sum, r) => sum + r.expectedNetKhr, 0);
    return readyShipments.length > 0 ? String(total) : '';
  });
  const [perShipmentNetOverrides, setPerShipmentNetOverrides] = useState<Record<string, number>>({});

  // Excel import state
  const [previewRows, setPreviewRows] = useState<PayoutImportPreviewRow[]>([]);
  const [previewSummary, setPreviewSummary] = useState<PayoutImportPreviewSummary | null>(null);
  const [feeRuleUsed, setFeeRuleUsed] = useState<CourierFeeRuleRecord | null>(null);
  const [selectedShipmentIds, setSelectedShipmentIds] = useState<Set<string>>(new Set());
  const [fileSha256, setFileSha256] = useState<string | null>(null);
  const [duplicateFileWarning, setDuplicateFileWarning] = useState<PayoutDuplicateFileWarning | null>(null);
  const [maxBatchRows, setMaxBatchRows] = useState<number | null>(null);

  // Shared settlement parameters
  const [paymentMethodId, setPaymentMethodId] = useState(defaultPaymentMethodId);
  const [cashSessionId, setCashSessionId] = useState(openCashSessions[0]?.id ?? '');
  const [payoutDate, setPayoutDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [courierFxRate, setCourierFxRate] = useState('');
  const [notes, setNotes] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(createIdempotencyKey);
  const [confirmVarianceStep, setConfirmVarianceStep] = useState(false);

  const activeFeeRule = useMemo(
    () => resolveFeeRuleParams(shippingProviderId, feeRules),
    [shippingProviderId, feeRules],
  );

  const loadWeeklyCloseShipments = useCallback(async () => {
    if (!open || !accessToken) return;
    setLoadingCloseShipments(true);
    setError(null);
    try {
      const collected: CourierShipmentRecord[] = [];
      const pageSize = 200;
      const maxPages = 5;

      for (let pageNum = 1; pageNum <= maxPages; pageNum += 1) {
        const qs = new URLSearchParams({
          paymentFilter: 'COD',
          unsettledOnly: 'true',
          page: String(pageNum),
          pageSize: String(pageSize),
        });
        if (shippingProviderId) {
          qs.set('shippingProviderId', shippingProviderId);
        }
        const res = await apiFetch<{
          ok: true;
          shipments: CourierShipmentRecord[];
          totalCount?: number;
        }>(`/api/shipments?${qs.toString()}`, {
          accessToken,
          locale,
        });

        const pageRows = res.shipments ?? [];
        collected.push(...pageRows);

        const totalAvailable = Number(res.totalCount ?? collected.length);
        if (pageRows.length < pageSize || collected.length >= totalAvailable) {
          break;
        }
      }

      setCloseShipments(collected);
      const { readyShipments } = partitionShipmentsForWeeklyClose(collected, activeFeeRule);
      const readyIds = new Set(readyShipments.map((it) => it.shipment.id));
      const expectedSum = readyShipments.reduce((sum, it) => sum + it.expectedNetKhr, 0);
      setCloseSelectedIds(readyIds);
      setPerShipmentNetOverrides({});
      setTransferredAmountInput(readyShipments.length > 0 ? String(expectedSum) : '');
      setIdempotencyKey(createIdempotencyKey());
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoadingCloseShipments(false);
    }
  }, [accessToken, activeFeeRule, locale, messages.errors.INTERNAL_ERROR, open, shippingProviderId]);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setShippingProviderId((prev) => prev || defaultCourierId);
    setPaymentMethodId((prev) => prev || defaultPaymentMethodId);
    setCashSessionId((prev) => prev || openCashSessions[0]?.id || '');
    setError(null);
    setConfirmVarianceStep(false);
    setFileSha256(null);
    setDuplicateFileWarning(null);
    setMaxBatchRows(null);
  }, [defaultCourierId, defaultPaymentMethodId, initialMode, open, openCashSessions]);

  useEffect(() => {
    if (!open || mode !== 'CLOSE') return;
    if (initialShipments && !accessToken) return;
    void loadWeeklyCloseShipments();
  }, [accessToken, initialShipments, loadWeeklyCloseShipments, mode, open]);

  const selectedMethod = useMemo(
    () => activePaymentMethods.find((m) => m.id === paymentMethodId) ?? null,
    [activePaymentMethods, paymentMethodId],
  );

  // Weekly close derived partition & plan
  const closePartition = useMemo(
    () => partitionShipmentsForWeeklyClose(closeShipments, activeFeeRule),
    [activeFeeRule, closeShipments],
  );

  const parsedTransferKhr = useMemo(() => {
    if (transferredAmountInput.trim() === '') return null;
    const num = Number(transferredAmountInput);
    return Number.isFinite(num) ? Math.round(num) : null;
  }, [transferredAmountInput]);

  const weeklyPlan = useMemo(
    () =>
      buildWeeklyCloseBatchPlan({
        readyItems: closePartition.readyShipments,
        selectedIds: closeSelectedIds,
        transferredAmountKhr: parsedTransferKhr,
        toleranceKhr: activeFeeRule.toleranceKhr ?? 100,
        canApproveVariance,
        varianceReason: notes,
        perShipmentNetOverrides,
      }),
    [
      activeFeeRule.toleranceKhr,
      canApproveVariance,
      closePartition.readyShipments,
      closeSelectedIds,
      notes,
      parsedTransferKhr,
      perShipmentNetOverrides,
    ],
  );

  // Excel mode derived state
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

    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setError(
        locale === 'km'
          ? 'អនុញ្ញាតឱ្យផ្ទុកឡើងតែឯកសារតារាង (.xlsx) ប៉ុណ្ណោះ។'
          : 'Only Excel (.xlsx) payout files are allowed.',
      );
      return;
    }

    if (file.size === 0 || file.size > MAX_PAYOUT_IMPORT_FILE_BYTES) {
      setError(
        locale === 'km'
          ? 'ឯកសារតារាងត្រូវតែមានទំហំធំជាង ០ បៃ និងមិនលើស ៣ មេកាបៃ។'
          : 'Excel file must be non-empty and at most 3 MB.',
      );
      return;
    }

    setParsing(true);
    setError(null);
    setConfirmVarianceStep(false);
    setFilename(file.name);
    setFileSha256(null);
    setDuplicateFileWarning(null);
    setMaxBatchRows(null);
    setIdempotencyKey(createIdempotencyKey());

    try {
      const base64 = await readFileAsBase64(file);
      const res = await apiFetch<{
        ok: true;
        filename: string;
        fileSha256?: string;
        maxBatchRows?: number;
        providerId: string | null;
        feeRule: CourierFeeRuleRecord;
        duplicateFileWarning?: PayoutDuplicateFileWarning | null;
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
          mimeType: file.type || undefined,
        },
      });

      const nextRows = res.rows ?? [];
      setPreviewRows(nextRows);
      setPreviewSummary(res.summary ?? null);
      setFeeRuleUsed(res.feeRule ?? null);
      setFileSha256(res.fileSha256 ?? null);
      setDuplicateFileWarning(res.duplicateFileWarning ?? null);
      setMaxBatchRows(res.maxBatchRows ?? null);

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
      setFileSha256(null);
      setDuplicateFileWarning(null);
      setMaxBatchRows(null);
    } finally {
      setParsing(false);
    }
  };

  const toggleCloseShipment = (shipmentId: string) => {
    setCloseSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(shipmentId)) {
        next.delete(shipmentId);
      } else {
        next.add(shipmentId);
      }
      return next;
    });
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
    if (!accessToken) return;

    if (mode === 'CLOSE') {
      if (!weeklyPlan.canSubmit || weeklyPlan.itemsPayload.length === 0) return;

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
            notes: notes.trim() || undefined,
            acknowledgeVariance: weeklyPlan.acknowledgeVariance,
            items: weeklyPlan.itemsPayload,
          },
        });

        await onSettled({ batch: res.batch, settledCount: res.settledCount });
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
      } finally {
        setSettling(false);
      }
      return;
    }

    if (selectedRows.length === 0 || duplicateFileWarning?.alreadyImported) return;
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
          sourceFileSha256: fileSha256 || undefined,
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

  const closeSubmitDisabled =
    settling ||
    loadingCloseShipments ||
    !paymentMethodId ||
    (selectedMethod?.affectsCashSession && !cashSessionId) ||
    !weeklyPlan.canSubmit;

  const excelSubmitDisabled =
    settling ||
    selectedRows.length === 0 ||
    !paymentMethodId ||
    Boolean(duplicateFileWarning?.alreadyImported) ||
    (selectedHasVariance && !canApproveVariance);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-6xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col max-h-[92vh]">
        {/* Header + Mode Switcher */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
              {mode === 'CLOSE' ? (
                <Banknote className="w-5 h-5" />
              ) : (
                <FileSpreadsheet className="w-5 h-5" />
              )}
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {mode === 'CLOSE'
                  ? messages.phase5.financeCloseTab
                  : messages.phase5.payoutImportModalTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {mode === 'CLOSE'
                  ? locale === 'km'
                    ? 'វាយទឹកប្រាក់ដែលអ្នកដឹកជញ្ជូនផ្ទេរ ផ្ទៀងផ្ទាត់វិក្កយបត្រដែលដឹកដល់មិនទាន់បង់ រួចចុចបិទបញ្ជីតែម្តង។'
                    : 'Enter the courier bank transfer amount, verify delivered unpaid COD shipments, and close the account in one step.'
                  : messages.phase5.payoutUploadHint}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-800 text-xs">
              <button
                type="button"
                onClick={() => {
                  setMode('CLOSE');
                  setError(null);
                  setConfirmVarianceStep(false);
                }}
                className={`px-3 py-1.5 rounded-md font-medium cursor-pointer ${
                  mode === 'CLOSE'
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {messages.phase5.financeCloseTab}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('EXCEL');
                  setError(null);
                  setConfirmVarianceStep(false);
                }}
                className={`px-3 py-1.5 rounded-md font-medium cursor-pointer ${
                  mode === 'EXCEL'
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {messages.phase5.financeExcelTab}
              </button>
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
        </div>

        {/* Body */}
        <form onSubmit={handleSettleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {mode === 'CLOSE' ? (
            <>
              {/* Weekly Close Top Bar */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    {messages.phase5.courierProviderLabel}
                  </span>
                  <div className="flex items-center gap-2">
                    <select
                      value={shippingProviderId}
                      onChange={(e) => setShippingProviderId(e.target.value)}
                      className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    >
                      {couriers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} · {locale === 'km' ? c.nameKm : c.nameEn}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void loadWeeklyCloseShipments()}
                      disabled={loadingCloseShipments}
                      className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 cursor-pointer"
                      aria-label={messages.controls.refresh}
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${loadingCloseShipments ? 'animate-spin' : ''}`}
                      />
                    </button>
                  </div>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    {messages.phase5.financeTransferredAmountLabel} *
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="100"
                    required
                    value={transferredAmountInput}
                    onChange={(e) => setTransferredAmountInput(e.target.value)}
                    placeholder="0"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-bold text-teal-700 dark:text-teal-300 tabular-nums"
                  />
                </label>

                <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                  <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500">
                      {locale === 'km' ? 'បានជ្រើស' : 'Selected'}
                    </div>
                    <div className="text-sm font-bold">{weeklyPlan.selectedCount}</div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-[10px] text-slate-500">
                      {locale === 'km' ? 'ប្រាក់សុទ្ធរំពឹង' : 'Expected Net'}
                    </div>
                    <div className="text-sm font-bold">
                      {weeklyPlan.expectedNetTotalKhr.toLocaleString()}
                    </div>
                  </div>
                  <div
                    className={`p-2.5 rounded-lg border ${
                      weeklyPlan.isOutsideTolerance
                        ? 'bg-orange-50 dark:bg-orange-950/30 border-orange-300 dark:border-orange-800 text-orange-800 dark:text-orange-200'
                        : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    }`}
                  >
                    <div className="text-[10px]">
                      {locale === 'km'
                        ? `លម្អៀង (±${weeklyPlan.toleranceKhr})`
                        : `Diff (±${weeklyPlan.toleranceKhr})`}
                    </div>
                    <div className="text-sm font-bold">
                      {weeklyPlan.totalDiffKhr > 0 ? '+' : ''}
                      {weeklyPlan.totalDiffKhr.toLocaleString()}
                    </div>
                  </div>
                </div>
              </div>

              {/* Delivered & Unpaid Shipments Ready for Close */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    {locale === 'km'
                      ? `ប័ណ្ណដឹកដល់ដែលរង់ចាំទូទាត់ (${closePartition.readyShipments.length})`
                      : `Delivered — Awaiting Payout (${closePartition.readyShipments.length})`}
                  </span>
                  {closePartition.readyShipments.length > 0 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const allIds = new Set(
                            closePartition.readyShipments.map((it) => it.shipment.id),
                          );
                          setCloseSelectedIds(allIds);
                          const sum = closePartition.readyShipments.reduce(
                            (s, it) => s + it.expectedNetKhr,
                            0,
                          );
                          setTransferredAmountInput(String(sum));
                        }}
                        className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {locale === 'km' ? 'ជ្រើសទាំងអស់' : 'Select All'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCloseSelectedIds(new Set())}
                        className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {locale === 'km' ? 'សម្អាត' : 'Clear'}
                      </button>
                    </div>
                  )}
                </div>

                <div className="overflow-x-auto max-h-64 overflow-y-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 sticky top-0 z-10">
                      <tr>
                        <th className="px-3 py-2 text-center w-9">✓</th>
                        <th className="px-3 py-2 whitespace-nowrap">
                          {locale === 'km' ? 'លេខប័ណ្ណដឹក / វិក្កយបត្រ' : 'AWB / Invoice'}
                        </th>
                        <th className="px-3 py-2 whitespace-nowrap">
                          {messages.phase5.recipientNameLabel}
                        </th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">
                          {locale === 'km' ? 'ត្រូវប្រមូល (រៀល)' : 'COD (KHR)'}
                        </th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">
                          {locale === 'km' ? 'សេវាដឹក' : 'Fee'}
                        </th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">
                          {locale === 'km' ? 'សុទ្ធរំពឹង' : 'Expected Net'}
                        </th>
                        <th className="px-3 py-2 whitespace-nowrap">
                          {locale === 'km' ? 'ស្ថានភាព' : 'Tolerance'}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                      {closePartition.readyShipments.map((item) => {
                        const checked = closeSelectedIds.has(item.shipment.id);
                        const alloc =
                          weeklyPlan.withinToleranceItems.find(
                            (a) => a.shipmentId === item.shipment.id,
                          ) ??
                          weeklyPlan.outsideToleranceItems.find(
                            (a) => a.shipmentId === item.shipment.id,
                          ) ??
                          null;

                        return (
                          <tr
                            key={item.shipment.id}
                            className={
                              alloc?.isOutsideTolerance
                                ? 'bg-orange-50/60 dark:bg-orange-950/20'
                                : checked
                                  ? 'bg-teal-50/40 dark:bg-teal-950/20'
                                  : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }
                          >
                            <td className="px-3 py-2 text-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleCloseShipment(item.shipment.id)}
                                className="rounded border-slate-300 cursor-pointer"
                              />
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <div className="font-mono font-semibold">{item.shipment.awbNumber}</div>
                              <div className="text-[10px] text-slate-500 font-mono">
                                {item.shipment.invoiceNumber || item.shipment.shipDate}
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <div>{item.shipment.recipientNameWaybill || '—'}</div>
                              {item.shipment.recipientPhoneWaybill && (
                                <div className="text-[10px] text-slate-500">
                                  {item.shipment.recipientPhoneWaybill}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right">
                              {Math.round(item.shipment.codAmountKhr).toLocaleString()}
                            </td>
                            <td className="px-3 py-2 text-right">
                              {item.expectedFeeKhr.toLocaleString()}
                            </td>
                            <td className="px-3 py-2 text-right font-semibold text-teal-700 dark:text-teal-400">
                              {item.expectedNetKhr.toLocaleString()}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {!checked ? (
                                <span className="text-[11px] text-slate-400">—</span>
                              ) : alloc?.isOutsideTolerance ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-200">
                                  <AlertTriangle className="w-3 h-3" />
                                  {alloc.varianceKhr > 0 ? '+' : ''}
                                  {alloc.varianceKhr.toLocaleString()} {locale === 'km' ? 'រៀល' : 'KHR'}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                                  <CheckCircle2 className="w-3 h-3" />
                                  {messages.phase5.payoutStatusMatched}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {closePartition.readyShipments.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                            {loadingCloseShipments
                              ? messages.controls.checking
                              : locale === 'km'
                                ? 'មិនមានប័ណ្ណដឹកដល់រង់ចាំទូទាត់សម្រាប់ក្រុមហ៊ុននេះទេ។'
                                : 'No delivered unpaid COD parcels ready for payout closing.'}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Separate Section: Outside Tolerance & Exceptions */}
              {(weeklyPlan.outsideToleranceItems.length > 0 ||
                closePartition.exceptionShipments.length > 0) && (
                <div className="rounded-xl border border-orange-200 dark:border-orange-900 bg-orange-50/50 dark:bg-orange-950/20 p-3.5 space-y-3 text-xs">
                  {weeklyPlan.outsideToleranceItems.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-semibold text-orange-800 dark:text-orange-200 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>
                          {messages.phase5.financeOutsideToleranceTitle} (
                          {weeklyPlan.outsideToleranceItems.length})
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 tabular-nums">
                        {weeklyPlan.outsideToleranceItems.map((it) => (
                          <div
                            key={it.shipmentId}
                            className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-orange-200 dark:border-orange-800 flex items-center justify-between gap-2"
                          >
                            <div>
                              <div className="font-mono font-semibold">{it.awbNumber}</div>
                              <div className="text-[10px] text-slate-500">
                                {it.invoiceNumber || it.shipDate} ·{' '}
                                {locale === 'km'
                                  ? `រំពឹង ${it.expectedNetKhr.toLocaleString()} → បានបង់ ${it.reportedNetPaidKhr.toLocaleString()} រៀល`
                                  : `Exp ${it.expectedNetKhr.toLocaleString()} → Paid ${it.reportedNetPaidKhr.toLocaleString()} KHR`}
                              </div>
                            </div>
                            <span className="font-bold text-orange-700 dark:text-orange-300 whitespace-nowrap">
                              {it.varianceKhr > 0 ? '+' : ''}
                              {it.varianceKhr.toLocaleString()} {locale === 'km' ? 'រៀល' : 'KHR'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {closePartition.exceptionShipments.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                        <ShieldAlert className="w-4 h-4 text-orange-600 shrink-0" />
                        <span>
                          {messages.phase5.financeNeedsAttentionTitle} (
                          {closePartition.exceptionShipments.length})
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {closePartition.exceptionShipments.slice(0, 8).map((ex) => (
                          <div
                            key={ex.shipment.id}
                            className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="font-mono font-semibold truncate">
                                {ex.shipment.awbNumber}
                                {ex.shipment.invoiceNumber ? ` · ${ex.shipment.invoiceNumber}` : ''}
                              </div>
                              <div className="text-[10px] text-slate-500 truncate">
                                {getCourierAttentionReasonLabel(ex.derived, locale) ??
                                  getCourierDisplayLabel(ex.derived, locale)}
                              </div>
                            </div>
                            <span
                              className={`shrink-0 px-2 py-0.5 rounded border text-[10px] font-semibold ${ex.derived.badgeClass}`}
                            >
                              {getCourierDisplayLabel(ex.derived, locale)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Weekly Close Settlement Parameters */}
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
                      {weeklyPlan.requiresVarianceApproval
                        ? `${messages.phase5.financeVarianceReasonLabel} *`
                        : locale === 'km'
                          ? 'កំណត់ចំណាំ'
                          : 'Notes'}
                    </span>
                    <input
                      type="text"
                      maxLength={500}
                      required={weeklyPlan.requiresVarianceApproval}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder={
                        weeklyPlan.requiresVarianceApproval
                          ? locale === 'km'
                            ? 'បញ្ជាក់មូលហេតុភាពខុសគ្នា (យ៉ាងតិច ៣ តួអក្សរ)...'
                            : 'Explain reason for variance outside tolerance (min 3 characters)...'
                          : locale === 'km'
                            ? 'ឧ. ផ្ទេរធនាគារទូទាត់ប្រចាំសប្តាហ៍...'
                            : 'e.g. ABA weekly J&T transfer...'
                      }
                      className={`w-full px-3 py-2 rounded-lg border bg-white dark:bg-slate-900 text-xs ${
                        weeklyPlan.requiresVarianceApproval
                          ? 'border-orange-400 dark:border-orange-700'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    />
                  </label>
                </div>

                {weeklyPlan.requiresVarianceApproval && !canApproveVariance && (
                  <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                    <span>{messages.phase5.financeVariancePermRequired}</span>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              {/* Upload Toolbar (Excel Mode) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 flex flex-wrap items-end gap-3 justify-between">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      {messages.phase5.courierProviderLabel}
                    </span>
                    <select
                      value={shippingProviderId}
                      onChange={(e) => {
                        setShippingProviderId(e.target.value);
                        setPreviewRows([]);
                        setPreviewSummary(null);
                        setSelectedShipmentIds(new Set());
                        setFilename('');
                        setFileSha256(null);
                        setDuplicateFileWarning(null);
                        setMaxBatchRows(null);
                        setError(null);
                      }}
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
                      {maxBatchRows && (
                        <span className="ml-2 text-[11px] text-slate-400">
                          (Max: {maxBatchRows} rows)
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

              {duplicateFileWarning?.alreadyImported && (
                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-100 space-y-1">
                  <div className="font-bold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>
                      {locale === 'km'
                        ? 'ឯកសារទូទាត់នេះត្រូវបានបញ្ចូល និងទូទាត់រួចហើយ (ឯកសារស្ទួន)'
                        : 'Duplicate Payout File Detected — Already Settled (SHA-256 Match)'}
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed">
                    {locale === 'km'
                      ? `ឯកសារដូចគ្នាបេះបិទនេះត្រូវបានទូទាត់រួចហើយនៅក្នុងបញ្ជី ${duplicateFileWarning.existingBatch.batchNumber} (${duplicateFileWarning.existingBatch.payoutDate}) · ${duplicateFileWarning.existingBatch.totalShipments} ប័ណ្ណ · សរុបសុទ្ធ ${Math.round(duplicateFileWarning.existingBatch.totalNetPayoutKhr).toLocaleString()} រៀល។ មិនអាចទូទាត់ឯកសារដដែលម្តងទៀតបានទេ — សូមផ្ទុកឡើងឯកសារដែលបានកែតម្រូវថ្មី ប្រសិនបើមានប័ណ្ណនៅសល់។`
                      : `This exact file was already settled in batch ${duplicateFileWarning.existingBatch.batchNumber} (${duplicateFileWarning.existingBatch.payoutDate}) · ${duplicateFileWarning.existingBatch.totalShipments} parcels · Net ${Math.round(duplicateFileWarning.existingBatch.totalNetPayoutKhr).toLocaleString()} KHR. Confirming the exact same file twice is blocked; upload a modified/corrected .xlsx file if settling remaining parcels.`}
                  </p>
                  <div className="font-mono text-[10px] text-amber-700 dark:text-amber-300">
                    {locale === 'km' ? 'លេខសម្គាល់ឯកសារ៖ ' : 'SHA-256: '}
                    {duplicateFileWarning.fileSha256.slice(0, 16)}…
                    {duplicateFileWarning.existingBatch.sourceFilename
                      ? ` · ${locale === 'km' ? 'ឯកសារ៖ ' : 'File: '}${duplicateFileWarning.existingBatch.sourceFilename}`
                      : ''}
                  </div>
                </div>
              )}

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
                      {selectedTotals.netKhr.toLocaleString()} {locale === 'km' ? 'រៀល' : 'KHR'}
                    </div>
                  </div>
                </div>
              )}

              {previewSummary?.autoSettleWithinToleranceEnabled &&
                (previewSummary.withinToleranceCount ?? 0) > 0 && (
                  <div className="p-3 rounded-xl bg-teal-50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800 text-xs text-teal-900 dark:text-teal-100 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                    <span>
                      {locale === 'km'
                        ? `មុខងារទូទាត់ស្វ័យប្រវត្តិក្នុងដែនកំណត់ (±${feeRuleUsed?.toleranceKhr ?? 100} រៀល) កំពុងបើក — ជួរចំនួន ${previewSummary.withinToleranceCount} ដែលមានភាពខុសគ្នាតិចតួចនឹងត្រូវទូទាត់ដោយស្វ័យប្រវត្តិ និងកត់ត្រាទុកក្នុងកំណត់ហេតុប្រព័ន្ធ។ ជួរលើសដែនកំណត់នៅតែត្រូវការសិទ្ធិអនុម័តភាពខុសគ្នា។`
                        : `Auto-Settle Within Tolerance (±${feeRuleUsed?.toleranceKhr ?? 100} KHR) is ON — ${previewSummary.withinToleranceCount} row(s) within tolerance will settle without extra variance approval and be flagged in the batch audit log. Out-of-tolerance rows still require cod.variance.approve.`}
                    </span>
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
                          <th className="px-3 py-2 whitespace-nowrap">
                            {locale === 'km' ? 'លេខប័ណ្ណដឹក / វិក្កយបត្រ' : 'AWB / Invoice'}
                          </th>
                          <th className="px-3 py-2 whitespace-nowrap">
                            {messages.phase5.recipientNameLabel}
                          </th>
                          <th className="px-3 py-2 text-right whitespace-nowrap">
                            {locale === 'km' ? 'ត្រូវប្រមូល ប្រព័ន្ធ / តារាង' : 'COD Sys / Excel'}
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
                                  {row.invoiceNumber ||
                                    (row.waybillSortingCode
                                      ? `${locale === 'km' ? 'ប័ណ្ណ' : 'Bill'} ${row.waybillSortingCode}`
                                      : locale === 'km'
                                        ? 'ប័ណ្ណដាច់ដោយឡែក'
                                        : 'Standalone')}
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
                                    {row.codDiffKhr.toLocaleString()} {locale === 'km' ? 'រៀល' : 'KHR'}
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
                                    {row.feeDiffKhr.toLocaleString()} {locale === 'km' ? 'រៀល' : 'KHR'}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right whitespace-nowrap font-semibold text-teal-700 dark:text-teal-400">
                                {row.reportedNetPaidKhr.toLocaleString()} {locale === 'km' ? 'រៀល' : 'KHR'}
                              </td>
                              <td className="px-3 py-2">
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-1">
                                    {statusBadge(row.matchStatus)}
                                    {row.withinTolerance && row.matchStatus === 'MATCHED' && (
                                      <span className="inline-block px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300 text-[10px] font-semibold">
                                        {locale === 'km' ? 'ក្នុងដែនកំណត់ស្វ័យប្រវត្តិ' : '±Tol Auto'}
                                      </span>
                                    )}
                                  </div>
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
                            ? 'ឧ. ផ្ទេរធនាគារទូទាត់ប្រាក់ដឹកជញ្ជូន...'
                            : 'e.g. ABA bank transfer J&T batch payout...'
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      />
                    </label>
                  </div>

                  {selectedHasVariance && !canApproveVariance && (
                    <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      <span>{messages.phase5.financeVariancePermRequired}</span>
                    </div>
                  )}

                  {confirmVarianceStep && canApproveVariance && (
                    <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 flex items-center gap-2 text-xs text-amber-800 dark:text-amber-200">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{messages.phase5.payoutVarianceConfirmNotice}</span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              {mode === 'CLOSE'
                ? weeklyPlan.selectedCount > 0 && (
                    <span>
                      {locale === 'km'
                        ? `បានជ្រើស ${weeklyPlan.selectedCount} ប័ណ្ណ · រំពឹង៖ ${weeklyPlan.expectedNetTotalKhr.toLocaleString()} រៀល · ផ្ទេរជាក់ស្តែង៖ ${weeklyPlan.transferredTotalKhr.toLocaleString()} រៀល`
                        : `Selected ${weeklyPlan.selectedCount} parcel(s) · Expected: ${weeklyPlan.expectedNetTotalKhr.toLocaleString()} KHR · Transfer: ${weeklyPlan.transferredTotalKhr.toLocaleString()} KHR`}
                    </span>
                  )
                : selectedRows.length > 0 && (
                    <span>
                      {locale === 'km'
                        ? `បានជ្រើស ${selectedRows.length} ប័ណ្ណ · ត្រូវប្រមូល៖ ${selectedTotals.codKhr.toLocaleString()} រៀល · សេវា៖ ${selectedTotals.feeKhr.toLocaleString()} រៀល · សុទ្ធ៖ ${selectedTotals.netKhr.toLocaleString()} រៀល`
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
                disabled={mode === 'CLOSE' ? closeSubmitDisabled : excelSubmitDisabled}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-white text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                  (mode === 'CLOSE' && weeklyPlan.requiresVarianceApproval) ||
                  (mode === 'EXCEL' && confirmVarianceStep)
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-teal-700 hover:bg-teal-800'
                }`}
              >
                {settling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {mode === 'CLOSE'
                    ? messages.phase5.financeCloseAccountBtn
                    : confirmVarianceStep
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
