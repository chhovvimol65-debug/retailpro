import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  FileWarning,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  Truck,
  Upload,
} from 'lucide-react';
import type { Messages } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import {
  COURIER_DISPLAY_STATUS_META,
  deriveCourierDisplayStatus,
  getCourierAttentionReasonLabel,
  getCourierDisplayLabel,
  type CourierDisplayStatus,
} from '@/src/lib/utils/courierDisplayStatus';
import {
  computeNetPayoutKhr,
  formatWeightKgLabel,
} from '@/src/lib/utils/courierShipments';
import { CourierPayoutBatchDetailModal } from '@/src/modules/sales/CourierPayoutBatchDetailModal';
import { CourierPayoutImportModal } from '@/src/modules/sales/CourierPayoutImportModal';
import { CourierVarianceResolveModal } from '@/src/modules/sales/CourierVarianceResolveModal';
import type {
  CashSessionRecord,
  CourierFeeRuleRecord,
  CourierPayoutBatchRecord,
  CourierShipmentRecord,
  Locale,
  PaymentMethodRecord,
  ShippingProviderRecord,
} from '@/src/types/domain';

interface ShipmentListSummary {
  totalShipments: number;
  codShipments: number;
  nonCodShipments: number;
  totalDeliveryFeeKhr: number;
  totalCodKhr: number;
  totalCourierFeeKhr: number;
  totalNetPayoutKhr: number;
  needsAttentionCount?: number;
}

interface CourierTrackingTabProps {
  accessToken: string | null;
  couriers: ShippingProviderRecord[];
  paymentMethods?: PaymentMethodRecord[];
  openCashSessions?: CashSessionRecord[];
  feeRules?: CourierFeeRuleRecord[];
  canExport: boolean;
  canManageWaybills: boolean;
  canApproveVariance?: boolean;
  isAdmin?: boolean;
  locale: Locale;
  messages: Messages;
  refreshSignal?: number;
  onEditShipment: (shipment: CourierShipmentRecord) => void;
  onNewWaybill?: () => void;
  onPayoutSettled?: () => void | Promise<void>;
}

export function CourierTrackingTab({
  accessToken,
  couriers,
  paymentMethods = [],
  openCashSessions = [],
  feeRules = [],
  canExport,
  canManageWaybills,
  canApproveVariance = false,
  isAdmin = false,
  locale,
  messages,
  refreshSignal = 0,
  onEditShipment,
  onNewWaybill,
  onPayoutSettled,
}: CourierTrackingTabProps) {
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [shippingProviderId, setShippingProviderId] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<'ALL' | 'COD' | 'NON_COD'>('ALL');
  const [displayStatusFilter, setDisplayStatusFilter] = useState<'ALL' | CourierDisplayStatus>(
    'ALL',
  );
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 50;

  const [shipments, setShipments] = useState<CourierShipmentRecord[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [summary, setSummary] = useState<ShipmentListSummary>({
    totalShipments: 0,
    codShipments: 0,
    nonCodShipments: 0,
    totalDeliveryFeeKhr: 0,
    totalCodKhr: 0,
    totalCourierFeeKhr: 0,
    totalNetPayoutKhr: 0,
    needsAttentionCount: 0,
  });
  const [schemaPending, setSchemaPending] = useState(false);
  const [batchSchemaPending, setBatchSchemaPending] = useState(false);
  const [payoutBatches, setPayoutBatches] = useState<CourierPayoutBatchRecord[]>([]);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [varianceTargetShipment, setVarianceTargetShipment] =
    useState<CourierShipmentRecord | null>(null);
  const [selectedBatchDetail, setSelectedBatchDetail] =
    useState<CourierPayoutBatchRecord | null>(null);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildQueryString = useCallback(
    (includePaging: boolean) => {
      const qs = new URLSearchParams();
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      if (shippingProviderId) qs.set('shippingProviderId', shippingProviderId);
      if (paymentFilter !== 'ALL') qs.set('paymentFilter', paymentFilter);
      if (displayStatusFilter !== 'ALL') qs.set('displayStatus', displayStatusFilter);
      if (search.trim()) qs.set('search', search.trim());
      if (includePaging) {
        qs.set('page', String(page));
        qs.set('pageSize', String(pageSize));
      }
      return qs.toString();
    },
    [displayStatusFilter, fromDate, page, paymentFilter, search, shippingProviderId, toDate],
  );

  const loadShipments = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const query = buildQueryString(true);
      const batchQs = new URLSearchParams({ pageSize: '5' });
      if (shippingProviderId) batchQs.set('shippingProviderId', shippingProviderId);

      const [res, batchRes] = await Promise.all([
        apiFetch<{
          ok: true;
          schemaPending?: boolean;
          shipments: CourierShipmentRecord[];
          totalCount: number;
          summary: ShipmentListSummary;
        }>(`/api/shipments${query ? `?${query}` : ''}`, {
          accessToken,
          locale,
        }),
        apiFetch<{
          ok: true;
          schemaPending?: boolean;
          batches: CourierPayoutBatchRecord[];
        }>(`/api/shipments/payout-batches?${batchQs.toString()}`, {
          accessToken,
          locale,
        }).catch(() => ({ ok: true as const, schemaPending: false, batches: [] })),
      ]);
      setSchemaPending(Boolean(res.schemaPending));
      setShipments(res.shipments ?? []);
      setTotalCount(res.totalCount ?? 0);
      if (res.summary) setSummary(res.summary);
      setBatchSchemaPending(Boolean(batchRes.schemaPending));
      setPayoutBatches(batchRes.batches ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, buildQueryString, locale, messages.errors.INTERNAL_ERROR, shippingProviderId]);

  useEffect(() => {
    void loadShipments();
  }, [loadShipments, refreshSignal]);

  const handleExportExcel = async () => {
    if (!accessToken || !canExport) return;
    setExporting(true);
    setError(null);
    try {
      const query = buildQueryString(false);
      const res = await fetch(`/api/shipments/export${query ? `?${query}` : ''}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'x-locale': locale,
        },
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(errJson?.error?.message ?? `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `courier-cod-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setExporting(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const displayStatusesOrder: CourierDisplayStatus[] = [
    'WAITING_DISPATCH',
    'IN_TRANSIT',
    'DELIVERED_AWAITING_PAYOUT',
    'PAID',
    'NEEDS_ATTENTION',
    'FAILED_RETURNED',
  ];
  const visibleShipments = shipments.map((item) => ({
    item,
    derived: deriveCourierDisplayStatus({
      deliveryStatus: item.saleDeliveryStatus ?? null,
      reviewStatus: item.reviewStatus,
      reconciliationStatus: item.reconciliationStatus,
      saleStatus: item.saleStatus ?? null,
      saleId: item.saleId ?? null,
      codAmountKhr: item.codAmountKhr,
      varianceReason: item.varianceReason ?? null,
    }),
  }));

  const attentionCount = summary.needsAttentionCount ?? 0;
  const canShowActionsColumn = canManageWaybills || canApproveVariance || isAdmin;

  return (
    <div className="space-y-4">
      {schemaPending && (
        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>
            {locale === 'km'
              ? 'សូមដំណើរការ supabase/migrations/0020_courier_waybills_phase1.sql នៅក្នុង Supabase SQL Editor ដើម្បីបើកដំណើរការតាមដានប័ណ្ណដឹកជញ្ជូន។'
              : 'Run supabase/migrations/0020_courier_waybills_phase1.sql in Supabase SQL Editor to activate Courier Waybill persistence.'}
          </span>
        </div>
      )}

      {!schemaPending && batchSchemaPending && (
        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{messages.phase5.payoutBatchMigrationNotice}</span>
        </div>
      )}

      {batchNotice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between gap-2.5 text-xs text-emerald-800 dark:text-emerald-300">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{batchNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setBatchNotice(null)}
            className="text-[11px] underline cursor-pointer"
          >
            {messages.controls.cancel}
          </button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 tabular-nums">
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'បញ្ញើសរុប' : 'Total Parcels'}
          </p>
          <p className="text-lg font-bold mt-0.5 text-slate-900 dark:text-slate-100">
            {summary.totalShipments.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            COD: {summary.codShipments} · Prepaid: {summary.nonCodShipments}
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {messages.phase5.deliveryFeeKhrLabel}
          </p>
          <p className="text-lg font-bold mt-0.5 text-slate-900 dark:text-slate-100">
            {summary.totalDeliveryFeeKhr.toLocaleString()} <span className="text-xs font-normal">Riels</span>
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {messages.phase5.codAmountKhrLabel}
          </p>
          <p className="text-lg font-bold mt-0.5 text-amber-700 dark:text-amber-400">
            {summary.totalCodKhr.toLocaleString()} <span className="text-xs font-normal">Riels</span>
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {messages.phase5.expectedFeeLabel}
          </p>
          <p className="text-lg font-bold mt-0.5 text-slate-800 dark:text-slate-200">
            {summary.totalCourierFeeKhr.toLocaleString()} <span className="text-xs font-normal">Riels</span>
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 col-span-2 lg:col-span-1">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {messages.phase5.netPayoutLabel}
          </p>
          <p className="text-lg font-bold mt-0.5 text-teal-700 dark:text-teal-400">
            {summary.totalNetPayoutKhr.toLocaleString()} <span className="text-xs font-normal">Riels</span>
          </p>
        </div>
      </div>

      {/* Filters + Export Bar */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-end gap-3 justify-between">
          <div className="flex flex-wrap items-end gap-2.5">
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500">{locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From'}</span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500">{locale === 'km' ? 'ដល់ថ្ងៃ' : 'To'}</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500">{messages.phase5.courierProviderLabel}</span>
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
              <span className="text-[11px] text-slate-500">{locale === 'km' ? 'ប្រភេទទូទាត់' : 'Payment'}</span>
              <select
                value={paymentFilter}
                onChange={(e) => {
                  setPaymentFilter(e.target.value as 'ALL' | 'COD' | 'NON_COD');
                  setPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="ALL">{messages.phase5.filterAllPayments}</option>
                <option value="COD">{messages.phase5.filterCodOnly}</option>
                <option value="NON_COD">{messages.phase5.filterNonCodOnly}</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500">
                {messages.phase5.displayStatusFilterLabel}
              </span>
              <select
                value={displayStatusFilter}
                onChange={(e) => {
                  setDisplayStatusFilter(e.target.value as 'ALL' | CourierDisplayStatus);
                  setPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="ALL">{messages.phase5.filterAllReviews}</option>
                {displayStatusesOrder.map((st) => (
                  <option key={st} value={st}>
                    {locale === 'km'
                      ? COURIER_DISPLAY_STATUS_META[st].km
                      : COURIER_DISPLAY_STATUS_META[st].en}
                  </option>
                ))}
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
                    ? 'AWB, Bill No., FB, ទូរស័ព្ទ...'
                    : 'Search AWB, Bill No., FB, Phone...'
                }
                className="bg-transparent text-xs focus:outline-none w-44 sm:w-56"
              />
            </div>
            {canManageWaybills && onNewWaybill && (
              <button
                type="button"
                disabled={schemaPending}
                onClick={onNewWaybill}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{messages.phase5.newAiWaybillBtn}</span>
              </button>
            )}
            {canManageWaybills && (
              <button
                type="button"
                disabled={schemaPending || batchSchemaPending}
                onClick={() => setImportModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{messages.phase5.financeCloseBtn}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadShipments()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{messages.controls.refresh}</span>
            </button>
            {canExport && (
              <button
                type="button"
                disabled={exporting || schemaPending}
                onClick={() => void handleExportExcel()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>
                  {exporting ? messages.controls.checking : messages.phase5.exportCourierExcel}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Attention Queue Quick-Filter Banner (C3) */}
      {(attentionCount > 0 || displayStatusFilter === 'NEEDS_ATTENTION') && (
        <div className="rounded-xl border border-orange-200 dark:border-orange-900 bg-orange-50/70 dark:bg-orange-950/25 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-orange-900 dark:text-orange-200 font-medium tabular-nums">
            <AlertCircle className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />
            <span>
              {messages.phase5.attentionBannerCount}: <strong>{attentionCount}</strong>
            </span>
          </div>
          {displayStatusFilter === 'NEEDS_ATTENTION' ? (
            <button
              type="button"
              onClick={() => {
                setDisplayStatusFilter('ALL');
                setPage(1);
              }}
              className="px-3 py-1 rounded-lg border border-orange-300 dark:border-orange-800 bg-white dark:bg-slate-900 text-orange-800 dark:text-orange-200 font-medium hover:bg-orange-100/70 dark:hover:bg-orange-900/40 cursor-pointer"
            >
              {messages.phase5.attentionBannerClearBtn}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setDisplayStatusFilter('NEEDS_ATTENTION');
                setPage(1);
              }}
              className="px-3 py-1 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-medium cursor-pointer"
            >
              {messages.phase5.attentionBannerFilterBtn} ({attentionCount})
            </button>
          )}
        </div>
      )}

      {/* 14-Column Bilingual Reconciliation Table */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#1F3864] text-white font-semibold">
              <tr>
                <th className="px-3 py-2.5 text-center whitespace-nowrap">
                  ល.រ<br />(No.)
                </th>
                <th className="px-3 py-2.5 text-center whitespace-nowrap">
                  កាលបរិច្ឆេទផ្ញើ<br />(Ship Date)
                </th>
                <th className="px-3 py-2.5 whitespace-nowrap">
                  លេខប័ណ្ណផ្ញើ<br />(Bill No.)
                </th>
                <th className="px-3 py-2.5 whitespace-nowrap">
                  លេខបាកូដ<br />(Barcode/AWB)
                </th>
                <th className="px-3 py-2.5 whitespace-nowrap">ឈ្មោះ FB</th>
                <th className="px-3 py-2.5 whitespace-nowrap">
                  អ្នកទទួល<br />(Recipient)
                </th>
                <th className="px-3 py-2.5 whitespace-nowrap">
                  លេខទូរសព្ទ<br />(Phone)
                </th>
                <th className="px-3 py-2.5 text-center whitespace-nowrap">
                  ទម្ងន់<br />(Weight)
                </th>
                <th className="px-3 py-2.5 text-right whitespace-nowrap">
                  តម្លៃសេវាផ្ញើ<br />(Delivery Fee)
                </th>
                <th className="px-3 py-2.5 text-right whitespace-nowrap">
                  ប្រាក់ COD ដើម<br />(Original COD)
                </th>
                <th className="px-3 py-2.5 text-right whitespace-nowrap">
                  សេវាដក ១%<br />(J&T Fee 1%)
                </th>
                <th className="px-3 py-2.5 text-right whitespace-nowrap">
                  ប្រាក់ទទួលបានជាក់ស្តែង<br />(Net Paid Amount)
                </th>
                <th className="px-3 py-2.5 text-center whitespace-nowrap">
                  ថ្ងៃទទួលបានប្រាក់<br />(Payout Date)
                </th>
                <th className="px-3 py-2.5 text-center whitespace-nowrap">
                  ស្ថានភាព<br />(Status)
                </th>
                {canShowActionsColumn && (
                  <th className="px-3 py-2.5 text-right whitespace-nowrap">Actions</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
              {visibleShipments.map(({ item, derived }, idx) => {
                const rowNo = (page - 1) * pageSize + idx + 1;
                const effectiveFee =
                  item.actualCourierFeeKhr !== null && item.actualCourierFeeKhr !== undefined
                    ? item.actualCourierFeeKhr
                    : item.expectedCourierFeeKhr;
                const rawNet = computeNetPayoutKhr(item.codAmountKhr, effectiveFee);
                const writtenOffUsd = Math.max(0, Number(item.saleWrittenOffUsd ?? 0));
                const hasWriteOff = writtenOffUsd > 0.005 || Boolean(item.saleWrittenOffAt);
                const effectiveFx =
                  item.courierFxRate && item.courierFxRate > 0
                    ? item.courierFxRate
                    : item.retailproFxRateSnapshot && item.retailproFxRateSnapshot > 0
                      ? item.retailproFxRateSnapshot
                      : 4100;
                const effectiveNet = hasWriteOff
                  ? item.salePaidUsd !== null &&
                    item.salePaidUsd !== undefined &&
                    Number(item.salePaidUsd) <= 0.005 &&
                    Number(item.reportedNetPaidKhr ?? 0) <= 0
                    ? 0
                    : writtenOffUsd > 0.005
                      ? Math.max(0, Math.round(rawNet) - Math.round(writtenOffUsd * effectiveFx))
                      : item.reportedNetPaidKhr !== null && item.reportedNetPaidKhr !== undefined
                        ? Math.max(0, Math.round(item.reportedNetPaidKhr))
                        : 0
                  : rawNet;
                const reasonLabel = getCourierAttentionReasonLabel(derived, locale);

                return (
                  <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-2.5 text-center text-slate-500">{rowNo}</td>
                    <td className="px-3 py-2.5 text-center whitespace-nowrap">{item.shipDate}</td>
                    <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                      {item.waybillSortingCode || '—'}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="flex items-center gap-1.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                        <span>{item.awbNumber}</span>
                        {item.tripleCheckPassed && (
                          <CheckCircle2
                            className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                            aria-label="Triple-Check Verified"
                          />
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 mt-0.5">
                        {item.invoiceNumber && (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-300">
                            {item.invoiceNumber}
                          </span>
                        )}
                        {item.source === 'AI' && (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/50 text-[10px] font-semibold text-indigo-800 dark:text-indigo-200 tabular-nums">
                            AI{item.aiConfidence != null ? ` ${Math.round(item.aiConfidence * 100)}%` : ''}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">{item.fbPageName || '—'}</td>
                    <td className="px-3 py-2.5">{item.recipientNameWaybill || '—'}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {item.recipientPhoneWaybill || '—'}
                    </td>
                    <td className="px-3 py-2.5 text-center whitespace-nowrap">
                      {formatWeightKgLabel(item.weightKg) || '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      {Math.round(item.deliveryFeeKhr).toLocaleString()} Riels
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap font-medium">
                      {Math.round(item.codAmountKhr).toLocaleString()} Riels
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      {Math.round(effectiveFee).toLocaleString()} Riels
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap font-semibold text-teal-700 dark:text-teal-400">
                      {Math.round(effectiveNet).toLocaleString()} Riels
                    </td>
                    <td className="px-3 py-2.5 text-center whitespace-nowrap">
                      {item.payoutDate || '—'}
                    </td>
                    <td className="px-3 py-2.5 text-center whitespace-nowrap">
                      <span
                        className={`inline-block px-2 py-0.5 rounded border text-[11px] font-semibold ${derived.badgeClass}`}
                      >
                        {getCourierDisplayLabel(derived, locale)}
                      </span>
                      {reasonLabel && (
                        <div
                          className="mt-1 text-[10px] font-medium text-orange-700 dark:text-orange-300 max-w-[180px] truncate"
                          title={reasonLabel}
                        >
                          {reasonLabel}
                        </div>
                      )}
                      {item.varianceReason && (
                        <div
                          className="mt-0.5 text-[10px] font-mono text-amber-700 dark:text-amber-300 max-w-[180px] truncate"
                          title={item.varianceReason}
                        >
                          {item.varianceReason}
                        </div>
                      )}
                      {hasWriteOff && (
                        <div className="mt-1 inline-block px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-[10px] font-semibold text-amber-800 dark:text-amber-200 tabular-nums">
                          {locale === 'km'
                            ? `លុបចោលបំណុល $${writtenOffUsd.toFixed(2)}`
                            : `Write-Off $${writtenOffUsd.toFixed(2)}`}
                        </div>
                      )}
                    </td>
                    {canShowActionsColumn && (
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          {(canApproveVariance || isAdmin) &&
                            (item.reconciliationStatus === 'VARIANCE_FLAGGED' ||
                              item.reconciliationStatus === 'DISPUTED') && (
                              <button
                                type="button"
                                onClick={() => setVarianceTargetShipment(item)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50 cursor-pointer"
                              >
                                <FileWarning className="w-3.5 h-3.5" />
                                <span>{messages.phase5.resolveVarianceBtn}</span>
                              </button>
                            )}
                          {canManageWaybills && (
                            <button
                              type="button"
                              onClick={() => onEditShipment(item)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>
                                {(canApproveVariance || isAdmin) &&
                                (item.reviewStatus === 'DRAFT_AI' ||
                                  item.reviewStatus === 'NEEDS_RESCAN')
                                  ? messages.phase5.reviewWaybillBtn
                                  : locale === 'km'
                                    ? 'កែ'
                                    : 'Edit'}
                              </span>
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
              {visibleShipments.length === 0 && (
                <tr>
                  <td
                    colSpan={canShowActionsColumn ? 15 : 14}
                    className="px-4 py-10 text-center text-xs text-slate-500"
                  >
                    <div className="inline-flex flex-col items-center gap-1.5">
                      <Truck className="w-5 h-5 text-slate-400" />
                      <span>
                        {loading ? messages.controls.checking : messages.phase5.noWaybillsFound}
                      </span>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalCount > pageSize && (
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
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

      {/* Recent Payout Batches Strip */}
      {payoutBatches.length > 0 && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
            <FileSpreadsheet className="w-4 h-4 text-teal-600" />
            <span>{messages.phase5.payoutBatchesHistoryTitle}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left tabular-nums">
              <thead className="text-[11px] text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-1.5 pr-3">Batch #</th>
                  <th className="py-1.5 pr-3">{messages.phase5.payoutDateLabel}</th>
                  <th className="py-1.5 pr-3">{messages.phase5.payoutPaymentMethodLabel}</th>
                  <th className="py-1.5 pr-3 text-right">
                    {locale === 'km' ? 'ចំនួនប័ណ្ណ' : 'Parcels'}
                  </th>
                  <th className="py-1.5 pr-3 text-right">COD (KHR)</th>
                  <th className="py-1.5 pr-3 text-right">Fee (KHR)</th>
                  <th className="py-1.5 pr-3 text-right">Net Payout (KHR)</th>
                  <th className="py-1.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {payoutBatches.map((batch) => (
                  <tr key={batch.id}>
                    <td className="py-2 pr-3 font-mono font-semibold text-slate-800 dark:text-slate-200">
                      {batch.batchNumber}
                      {batch.autoSettledWithinTolerance && (
                        <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300 text-[10px] font-sans font-semibold">
                          {locale === 'km' ? '±Tolerance ស្វ័យប្រវត្តិ' : '±Tol Auto'}
                        </span>
                      )}
                      {batch.sourceFilename && (
                        <div className="text-[10px] font-normal text-slate-400">
                          {batch.sourceFilename}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3">{batch.payoutDate}</td>
                    <td className="py-2 pr-3">
                      {locale === 'km'
                        ? batch.paymentMethodNameKm || batch.paymentMethodCode || '—'
                        : batch.paymentMethodNameEn || batch.paymentMethodCode || '—'}
                    </td>
                    <td className="py-2 pr-3 text-right">{batch.totalShipments}</td>
                    <td className="py-2 pr-3 text-right">
                      {Math.round(batch.totalCodKhr).toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      {Math.round(batch.totalCourierFeeKhr).toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 text-right font-semibold text-teal-700 dark:text-teal-400">
                      {Math.round(batch.totalNetPayoutKhr).toLocaleString()} Riels
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSelectedBatchDetail(batch)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{messages.phase5.batchDetailViewBtn}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <CourierPayoutImportModal
        open={importModalOpen}
        accessToken={accessToken}
        locale={locale}
        messages={messages}
        couriers={couriers}
        paymentMethods={paymentMethods}
        openCashSessions={openCashSessions}
        feeRules={feeRules}
        canApproveVariance={canApproveVariance}
        initialMode="CLOSE"
        onClose={() => setImportModalOpen(false)}
        onSettled={async ({ batch, settledCount }) => {
          setBatchNotice(
            `${messages.phase5.payoutSettledSuccess}: ${batch.batchNumber} (${settledCount})`,
          );
          await loadShipments();
          if (onPayoutSettled) {
            await onPayoutSettled();
          }
        }}
      />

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
          setBatchNotice(
            `${messages.phase5.resolutionSuccess}: ${updatedShipment.awbNumber} (${updatedShipment.reconciliationStatus})`,
          );
          await loadShipments();
          if (onPayoutSettled) {
            await onPayoutSettled();
          }
        }}
      />

      <CourierPayoutBatchDetailModal
        open={Boolean(selectedBatchDetail)}
        batchId={selectedBatchDetail?.id ?? null}
        accessToken={accessToken}
        locale={locale}
        messages={messages}
        initialBatch={selectedBatchDetail}
        onClose={() => setSelectedBatchDetail(null)}
      />
    </div>
  );
}

