import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileWarning,
  Link2,
  Lock,
  RefreshCw,
  ScanBarcode,
  Search,
  ShieldAlert,
  Truck,
  Upload,
} from 'lucide-react';
import type { Messages } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import {
  COURIER_EXCEPTION_REASON_CODES,
  COURIER_EXCEPTION_REASON_META,
  type CourierExceptionItem,
  type CourierExceptionNextActionCode,
  type CourierExceptionReasonCode,
} from '@/src/lib/utils/courierExceptionQueue';
import { CourierPayoutImportModal } from '@/src/modules/sales/CourierPayoutImportModal';
import { CourierVarianceResolveModal } from '@/src/modules/sales/CourierVarianceResolveModal';
import type {
  CashSessionRecord,
  CourierFeeRuleRecord,
  CourierShipmentRecord,
  Locale,
  PaymentMethodRecord,
  ShippingProviderRecord,
} from '@/src/types/domain';

interface ExceptionQueueResponse {
  ok: true;
  schemaPending?: boolean;
  courierPayoutReconciliationEnabled?: boolean;
  thresholds: {
    deliveredUnpaidOverdueDays: number;
    inTransitOverdueDays: number;
    noWaybillOverdueHours?: number;
  };
  items: CourierExceptionItem[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: {
    totalExceptions: number;
    byReason: Record<CourierExceptionReasonCode, number>;
  };
}

export interface CourierExceptionQueueTabProps {
  accessToken: string | null;
  couriers: ShippingProviderRecord[];
  paymentMethods?: PaymentMethodRecord[];
  openCashSessions?: CashSessionRecord[];
  feeRules?: CourierFeeRuleRecord[];
  canApproveVariance?: boolean;
  payoutReconciliationEnabled?: boolean;
  locale: Locale;
  messages: Messages;
  refreshSignal?: number;
  onEditShipment: (shipment: CourierShipmentRecord | null, saleId?: string | null) => void;
  onOpenCodCollect?: (saleId: string) => void;
  onActionCompleted?: () => void | Promise<void>;
}

function renderActionIcon(code: CourierExceptionNextActionCode) {
  switch (code) {
    case 'UPLOAD_WAYBILL':
      return <Upload className="w-3.5 h-3.5" />;
    case 'APPROVE_AI_WAYBILL':
      return <CheckCircle2 className="w-3.5 h-3.5" />;
    case 'RESCAN_WAYBILL':
      return <ScanBarcode className="w-3.5 h-3.5" />;
    case 'LINK_INVOICE':
      return <Link2 className="w-3.5 h-3.5" />;
    case 'SETTLE_PAYOUT':
      return <Upload className="w-3.5 h-3.5" />;
    case 'MARK_DELIVERED':
      return <Truck className="w-3.5 h-3.5" />;
    case 'RESOLVE_VARIANCE':
    case 'RESOLVE_DISPUTE':
      return <FileWarning className="w-3.5 h-3.5" />;
    case 'INSPECT_DUPLICATE_AWB':
      return <AlertTriangle className="w-3.5 h-3.5" />;
  }
}

function actionButtonClass(code: CourierExceptionNextActionCode): string {
  switch (code) {
    case 'RESOLVE_VARIANCE':
    case 'RESOLVE_DISPUTE':
      return 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50';
    case 'APPROVE_AI_WAYBILL':
      return 'border-indigo-300 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-900/50';
    case 'MARK_DELIVERED':
      return 'border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200 hover:bg-sky-100 dark:hover:bg-sky-900/50';
    case 'SETTLE_PAYOUT':
      return 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/50';
    default:
      return 'border-teal-300 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-200 hover:bg-teal-100 dark:hover:bg-teal-900/50';
  }
}

export function CourierExceptionQueueTab({
  accessToken,
  couriers,
  paymentMethods = [],
  openCashSessions = [],
  feeRules = [],
  canApproveVariance = false,
  payoutReconciliationEnabled: payoutReconciliationEnabledProp = false,
  locale,
  messages,
  refreshSignal = 0,
  onEditShipment,
  onOpenCodCollect,
  onActionCompleted,
}: CourierExceptionQueueTabProps) {
  const [payoutReconciliationEnabled, setPayoutReconciliationEnabled] = useState(
    payoutReconciliationEnabledProp,
  );
  const [reasonFilter, setReasonFilter] = useState<'ALL' | CourierExceptionReasonCode>('ALL');
  const [shippingProviderId, setShippingProviderId] = useState('');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [schemaPending, setSchemaPending] = useState(false);

  const [items, setItems] = useState<CourierExceptionItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [thresholds, setThresholds] = useState<{
    deliveredUnpaidOverdueDays: number;
    inTransitOverdueDays: number;
    noWaybillOverdueHours?: number;
  }>({
    deliveredUnpaidOverdueDays: 7,
    inTransitOverdueDays: 7,
    noWaybillOverdueHours: 24,
  });
  const [summary, setSummary] = useState<{
    totalExceptions: number;
    byReason: Record<CourierExceptionReasonCode, number>;
  }>({
    totalExceptions: 0,
    byReason: {
      COD_NO_WAYBILL: 0,
      AI_UNSURE: 0,
      BARCODE_MISMATCH: 0,
      UNLINKED_WAYBILL: 0,
      DELIVERED_UNPAID_OVERDUE: 0,
      IN_TRANSIT_OVERDUE: 0,
      VARIANCE_FLAGGED: 0,
      COD_DISPUTED: 0,
      DUPLICATE_AWB_ATTEMPT: 0,
    },
  });

  const [varianceTargetShipment, setVarianceTargetShipment] =
    useState<CourierShipmentRecord | null>(null);
  const [payoutModalOpen, setPayoutModalOpen] = useState(false);
  const [payoutSeedShipments, setPayoutSeedShipments] = useState<
    CourierShipmentRecord[] | undefined
  >(undefined);

  const loadQueue = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        reason: reasonFilter,
        sortBy: 'age',
        sortDir,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (shippingProviderId) qs.set('shippingProviderId', shippingProviderId);
      if (search.trim()) qs.set('search', search.trim());

      const res = await apiFetch<ExceptionQueueResponse>(
        `/api/shipments/exceptions?${qs.toString()}`,
        { accessToken, locale },
      );

      setSchemaPending(Boolean(res.schemaPending));
      if (typeof res.courierPayoutReconciliationEnabled === 'boolean') {
        setPayoutReconciliationEnabled(res.courierPayoutReconciliationEnabled);
        if (
          !res.courierPayoutReconciliationEnabled &&
          (reasonFilter === 'VARIANCE_FLAGGED' || reasonFilter === 'COD_DISPUTED')
        ) {
          setReasonFilter('ALL');
        }
      }
      setItems(res.items ?? []);
      setTotalCount(res.totalCount ?? 0);
      setTotalPages(Math.max(1, res.totalPages ?? 1));
      if (res.thresholds) setThresholds(res.thresholds);
      if (res.summary) setSummary(res.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    locale,
    messages.errors.INTERNAL_ERROR,
    page,
    reasonFilter,
    search,
    shippingProviderId,
    sortDir,
  ]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue, refreshSignal]);

  const handleNextAction = async (item: CourierExceptionItem) => {
    if (!item.nextAction.allowed) return;
    setError(null);
    setNotice(null);

    switch (item.nextAction.code) {
      case 'RESOLVE_VARIANCE':
      case 'RESOLVE_DISPUTE': {
        if (item.shipment) {
          setVarianceTargetShipment(item.shipment);
        }
        return;
      }
      case 'SETTLE_PAYOUT': {
        if (item.shipment) {
          setPayoutSeedShipments([item.shipment]);
          setPayoutModalOpen(true);
          return;
        }
        if (item.saleId && onOpenCodCollect) {
          onOpenCodCollect(item.saleId);
          return;
        }
        onEditShipment(null, item.saleId);
        return;
      }
      case 'MARK_DELIVERED': {
        if (!accessToken || !item.saleId) return;
        setBusyItemId(item.id);
        try {
          await apiFetch<{ ok: true }>(`/api/sales/${item.saleId}/cod-status`, {
            method: 'PATCH',
            accessToken,
            locale,
            body: { deliveryStatus: 'DELIVERED' },
          });
          setNotice(
            locale === 'km'
              ? `បានបញ្ជាក់ស្ថានភាពដឹកជញ្ជូន៖ បានដឹកដល់ (${item.invoiceNumber ?? item.awbNumber ?? ''})`
              : `Marked Delivered (${item.invoiceNumber ?? item.awbNumber ?? ''})`,
          );
          await loadQueue();
          if (onActionCompleted) {
            await onActionCompleted();
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
        } finally {
          setBusyItemId(null);
        }
        return;
      }
      case 'UPLOAD_WAYBILL':
      case 'APPROVE_AI_WAYBILL':
      case 'RESCAN_WAYBILL':
      case 'LINK_INVOICE':
      case 'INSPECT_DUPLICATE_AWB': {
        onEditShipment(item.shipment ?? null, item.saleId);
        return;
      }
    }
  };

  return (
    <div className="space-y-4">
      {schemaPending && (
        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>
            {locale === 'km'
              ? 'សូមដំណើរការ supabase/migrations/0020_courier_waybills_phase1.sql នៅក្នុង Supabase SQL Editor ដើម្បីបើកដំណើរការបញ្ជីបញ្ហា។'
              : 'Run courier migrations in Supabase SQL Editor to activate Exception Queue data.'}
          </span>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Header & Reason Breakdown Strip */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-orange-600 dark:text-orange-400" />
              <span>{messages.phase5.courierExceptionsTitle}</span>
              <span className="px-2 py-0.5 rounded bg-orange-100 dark:bg-orange-950/50 text-orange-800 dark:text-orange-300 text-xs font-bold tabular-nums">
                {summary.totalExceptions.toLocaleString()}
              </span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {messages.phase5.courierExceptionsSubtitle}
            </p>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
            {locale === 'km'
              ? `កម្រិត៖ គ្មានប័ណ្ណ > ${thresholds.noWaybillOverdueHours ?? 24} ម៉ោង · ដឹកដល់មិនទាន់បង់ > ${thresholds.deliveredUnpaidOverdueDays} ថ្ងៃ · កំពុងដឹក > ${thresholds.inTransitOverdueDays} ថ្ងៃ`
              : `Thresholds: No waybill > ${thresholds.noWaybillOverdueHours ?? 24}h · Unpaid > ${thresholds.deliveredUnpaidOverdueDays}d · Transit > ${thresholds.inTransitOverdueDays}d`}
          </div>
        </div>

        {/* Clickable Reason Filter Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-5 xl:grid-cols-10 gap-2">
          <button
            type="button"
            onClick={() => {
              setReasonFilter('ALL');
              setPage(1);
            }}
            className={`px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
              reasonFilter === 'ALL'
                ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-200'
                : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <div className="text-[11px] font-medium truncate">
              {messages.phase5.courierExceptionsAllReasons}
            </div>
            <div className="text-sm font-bold tabular-nums mt-0.5">
              {summary.totalExceptions.toLocaleString()}
            </div>
          </button>
          {COURIER_EXCEPTION_REASON_CODES.filter(
            (code) =>
              payoutReconciliationEnabled ||
              (code !== 'VARIANCE_FLAGGED' && code !== 'COD_DISPUTED'),
          ).map((code) => {
            const meta = COURIER_EXCEPTION_REASON_META[code];
            const count = summary.byReason[code] ?? 0;
            const active = reasonFilter === code;
            return (
              <button
                key={code}
                type="button"
                onClick={() => {
                  setReasonFilter(code);
                  setPage(1);
                }}
                className={`px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-200'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <div className="text-[10px] font-medium truncate" title={meta.labelEn}>
                  {locale === 'km' ? meta.labelKm : meta.labelEn}
                </div>
                <div className="text-sm font-bold tabular-nums mt-0.5">{count.toLocaleString()}</div>
              </button>
            );
          })}
        </div>

        {/* Filter & Sort Controls */}
        <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-end gap-2.5">
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500">
                {messages.phase5.courierExceptionsReasonFilterLabel}
              </span>
              <select
                value={reasonFilter}
                onChange={(e) => {
                  setReasonFilter(e.target.value as 'ALL' | CourierExceptionReasonCode);
                  setPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="ALL">{messages.phase5.courierExceptionsAllReasons}</option>
                {COURIER_EXCEPTION_REASON_CODES.filter(
                  (code) =>
                    payoutReconciliationEnabled ||
                    (code !== 'VARIANCE_FLAGGED' && code !== 'COD_DISPUTED'),
                ).map((code) => (
                  <option key={code} value={code}>
                    {locale === 'km'
                      ? COURIER_EXCEPTION_REASON_META[code].labelKm
                      : COURIER_EXCEPTION_REASON_META[code].labelEn}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500">
                {messages.phase5.courierProviderLabel}
              </span>
              <select
                value={shippingProviderId}
                onChange={(e) => {
                  setShippingProviderId(e.target.value);
                  setPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">{locale === 'km' ? 'ក្រុមហ៊ុនទាំងអស់' : 'All Couriers'}</option>
                {couriers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} · {locale === 'km' ? c.nameKm : c.nameEn}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500">
                {locale === 'km' ? 'តម្រៀបតាមអាយុ' : 'Sort by Age'}
              </span>
              <select
                value={sortDir}
                onChange={(e) => {
                  setSortDir(e.target.value === 'asc' ? 'asc' : 'desc');
                  setPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="desc">{messages.phase5.courierExceptionsSortAgeDesc}</option>
                <option value="asc">{messages.phase5.courierExceptionsSortAgeAsc}</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950">
              <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder={
                  locale === 'km'
                    ? 'ស្វែងរកលេខប័ណ្ណដឹក វិក្កយបត្រ ឬអតិថិជន...'
                    : 'Search AWB, Invoice, Recipient...'
                }
                className="bg-transparent text-xs focus:outline-none w-48 sm:w-56"
              />
            </div>
            <button
              type="button"
              onClick={() => void loadQueue()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{messages.controls.refresh}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Exception Queue Table */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-3.5 py-2.5">
                  {locale === 'km' ? 'ប័ណ្ណ / វិក្កយបត្រ' : 'AWB / Invoice'}
                </th>
                <th className="px-3.5 py-2.5">
                  {messages.phase5.courierExceptionsReasonFilterLabel}
                </th>
                <th className="px-3.5 py-2.5 text-right">
                  {locale === 'km' ? 'អាយុ (ថ្ងៃ)' : 'Age'}
                </th>
                <th className="px-3.5 py-2.5 text-right">
                  {locale === 'km' ? 'ទឹកប្រាក់ត្រូវប្រមូល' : 'Amount'}
                </th>
                <th className="px-3.5 py-2.5">
                  {messages.phase5.courierProviderLabel}
                </th>
                <th className="px-3.5 py-2.5 text-right">
                  {messages.phase5.courierExceptionsNextActionCol}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {items.map((item) => {
                const isBusy = busyItemId === item.id;
                const actionLabel =
                  locale === 'km' ? item.nextAction.labelKm : item.nextAction.labelEn;
                const reasonLabel =
                  locale === 'km' ? item.reasonLabelKm : item.reasonLabelEn;

                return (
                  <tr
                    key={item.id}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                  >
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                        {item.awbNumber || item.invoiceNumber || '—'}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {item.awbNumber && item.invoiceNumber ? `${item.invoiceNumber} · ` : ''}
                        {item.recipientName || item.sourceType}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5">
                      <span
                        className={`inline-block px-2 py-0.5 rounded border text-[11px] font-semibold ${item.reasonBadgeClass}`}
                      >
                        {reasonLabel}
                      </span>
                      <div className="mt-0.5 text-[10px] font-mono text-slate-500">
                        {item.reasonCode}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5 text-right whitespace-nowrap tabular-nums">
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100">
                        <Clock className="w-3 h-3 text-slate-400" />
                        <span>
                          {item.reasonCode === 'COD_NO_WAYBILL' && item.ageHours !== undefined
                            ? `${item.ageHours}${locale === 'km' ? ' ម៉ោង' : 'h'}`
                            : `${item.ageDays} ${messages.phase5.courierExceptionsAgeDays}`}
                        </span>
                      </span>
                      <div className="text-[10px] text-slate-500">{item.referenceDate}</div>
                    </td>
                    <td className="px-3.5 py-2.5 text-right whitespace-nowrap tabular-nums">
                      <div className="font-semibold text-amber-700 dark:text-amber-400">
                        {Math.round(item.amountKhr).toLocaleString()}{' '}
                        {locale === 'km' ? 'រៀល' : 'Riels'}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        ${item.amountUsd.toFixed(2)}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {item.providerCode || '—'}
                      </span>
                      {(item.providerNameEn || item.providerNameKm) && (
                        <div className="text-[10px] text-slate-500">
                          {locale === 'km' ? item.providerNameKm : item.providerNameEn}
                        </div>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                      {item.nextAction.allowed ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleNextAction(item)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium disabled:opacity-60 cursor-pointer ${actionButtonClass(item.nextAction.code)}`}
                        >
                          {isBusy ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            renderActionIcon(item.nextAction.code)
                          )}
                          <span>{actionLabel}</span>
                        </button>
                      ) : (
                        <span
                          title={`${messages.phase5.courierExceptionsPermissionLocked}: ${item.nextAction.requiredPermission}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-[11px] font-medium text-slate-500 dark:text-slate-400"
                        >
                          <Lock className="w-3 h-3" />
                          <span>
                            {actionLabel} ({item.nextAction.requiredPermission})
                          </span>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}

              {items.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-xs text-slate-500">
                    <div className="inline-flex flex-col items-center gap-1.5">
                      <CheckCircle2 className="w-5 h-5 text-emerald-500" />
                      <span>
                        {loading
                          ? messages.controls.checking
                          : messages.phase5.courierExceptionsEmpty}
                      </span>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {totalCount > pageSize && (
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            <span>
              {page} / {totalPages} ({totalCount.toLocaleString()})
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
              >
                {locale === 'km' ? 'មុន' : 'Prev'}
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
              >
                {locale === 'km' ? 'បន្ទាប់' : 'Next'}
              </button>
            </div>
          </div>
        )}
      </div>

      <CourierVarianceResolveModal
        open={Boolean(varianceTargetShipment)}
        shipment={varianceTargetShipment}
        accessToken={accessToken}
        locale={locale}
        messages={messages}
        paymentMethods={paymentMethods}
        openCashSessions={openCashSessions}
        onClose={() => setVarianceTargetShipment(null)}
        onResolved={async ({ shipment: updatedShipment }) => {
          setNotice(
            `${messages.phase5.resolutionSuccess}: ${updatedShipment.awbNumber} (${updatedShipment.reconciliationStatus})`,
          );
          await loadQueue();
          if (onActionCompleted) {
            await onActionCompleted();
          }
        }}
      />

      <CourierPayoutImportModal
        open={payoutModalOpen}
        accessToken={accessToken}
        locale={locale}
        messages={messages}
        couriers={couriers}
        paymentMethods={paymentMethods}
        openCashSessions={openCashSessions}
        feeRules={feeRules}
        canApproveVariance={canApproveVariance}
        initialMode="CLOSE"
        initialShipments={payoutSeedShipments}
        onClose={() => {
          setPayoutModalOpen(false);
          setPayoutSeedShipments(undefined);
        }}
        onSettled={async ({ batch, settledCount }) => {
          setNotice(
            `${messages.phase5.payoutSettledSuccess}: ${batch.batchNumber} (${settledCount})`,
          );
          await loadQueue();
          if (onActionCompleted) {
            await onActionCompleted();
          }
        }}
      />
    </div>
  );
}
