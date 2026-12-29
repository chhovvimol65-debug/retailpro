import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  FileWarning,
  Image as ImageIcon,
  Pencil,
  Phone,
  Printer,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Search,
  Truck,
  Upload,
  X,
  XCircle,
  ZoomIn,
} from 'lucide-react';
import type { Messages } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import {
  deriveCourierDisplayStatus,
  getCourierAttentionReasonLabel,
  getCourierDisplayLabel,
  type CourierDisplayStatus,
} from '@/src/lib/utils/courierDisplayStatus';
import { computeNetPayoutKhr } from '@/src/lib/utils/courierShipments';
import { isAllowedCodStatusTransition } from '@/src/lib/utils/posTerminal';
import { fetchWaybillSignedReadUrl } from '@/src/lib/utils/waybillStorage';
import { CourierPayoutBatchDetailModal } from '@/src/modules/sales/CourierPayoutBatchDetailModal';
import { CourierPayoutImportModal } from '@/src/modules/sales/CourierPayoutImportModal';
import { CourierVarianceResolveModal } from '@/src/modules/sales/CourierVarianceResolveModal';
import type {
  CashSessionRecord,
  CodParcelFilterStatus,
  CodParcelTrackingItem,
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
  inTransitCount?: number;
  deliveredUnpaidCount?: number;
  deliveredUnpaidCodKhr?: number;
  paidCount?: number;
  paidNetKhr?: number;
}

interface CodParcelsSummary {
  totalCount: number;
  noWaybillCount: number;
  waitingDispatchCount: number;
  inTransitCount: number;
  receivedCount: number;
  failedReturnedCount: number;
  overdueCount: number;
}

export interface CodConfirmReceivedTarget {
  saleId: string;
  invoiceNumber: string;
  outstandingUsd: number;
  fxRate: number;
  hasWaybill: boolean;
}

export interface CodConfirmNotReceivedTarget {
  saleId: string;
  invoiceNumber: string;
  outstandingUsd: number;
}

interface CourierTrackingTabProps {
  accessToken: string | null;
  couriers: ShippingProviderRecord[];
  paymentMethods?: PaymentMethodRecord[];
  openCashSessions?: CashSessionRecord[];
  feeRules?: CourierFeeRuleRecord[];
  canExport: boolean;
  canManageWaybills: boolean;
  canConfirmCodReceived?: boolean;
  canApproveVariance?: boolean;
  isAdmin?: boolean;
  payoutReconciliationEnabledProp?: boolean;
  codRequireWaybillProp?: boolean;
  locale: Locale;
  messages: Messages;
  refreshSignal?: number;
  initialParcelFilter?: CodParcelFilterStatus;
  onEditShipment: (shipment: CourierShipmentRecord) => void;
  onUploadWaybillForParcel?: (parcel: CodParcelTrackingItem) => void;
  onCollectCod?: (shipment: CourierShipmentRecord) => void;
  onConfirmCodReceived?: (target: CodConfirmReceivedTarget) => void;
  onConfirmCodNotReceived?: (target: CodConfirmNotReceivedTarget) => void;
  onInspectInvoice?: (saleId: string) => void;
  onEditCodInfo?: (saleId: string) => void;
  onDeliveryUpdated?: () => void | Promise<void>;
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
  canConfirmCodReceived = false,
  canApproveVariance = false,
  isAdmin = false,
  payoutReconciliationEnabledProp = false,
  codRequireWaybillProp = true,
  locale,
  messages,
  refreshSignal = 0,
  initialParcelFilter,
  onEditShipment,
  onUploadWaybillForParcel,
  onCollectCod,
  onConfirmCodReceived,
  onConfirmCodNotReceived,
  onInspectInvoice,
  onEditCodInfo,
  onDeliveryUpdated,
  onPayoutSettled,
}: CourierTrackingTabProps) {
  // Settings resolved from backend (default simplified COD parcels mode)
  const [payoutReconciliationEnabled, setPayoutReconciliationEnabled] = useState(
    payoutReconciliationEnabledProp,
  );
  const [codRequireWaybill, setCodRequireWaybill] = useState(codRequireWaybillProp);

  useEffect(() => {
    setPayoutReconciliationEnabled(payoutReconciliationEnabledProp);
  }, [payoutReconciliationEnabledProp]);

  useEffect(() => {
    setCodRequireWaybill(codRequireWaybillProp);
  }, [codRequireWaybillProp]);

  // Simplified COD Parcels state
  const [parcelFilter, setParcelFilter] = useState<CodParcelFilterStatus>(
    initialParcelFilter ?? 'ALL',
  );
  const [parcels, setParcels] = useState<CodParcelTrackingItem[]>([]);
  const [parcelTotalCount, setParcelTotalCount] = useState(0);
  const [parcelSummary, setParcelSummary] = useState<CodParcelsSummary>({
    totalCount: 0,
    noWaybillCount: 0,
    waitingDispatchCount: 0,
    inTransitCount: 0,
    receivedCount: 0,
    failedReturnedCount: 0,
    overdueCount: 0,
  });
  const [parcelPage, setParcelPage] = useState(1);
  const [markingInTransitSaleId, setMarkingInTransitSaleId] = useState<string | null>(null);
  const [selectedParcelDetail, setSelectedParcelDetail] = useState<CodParcelTrackingItem | null>(
    null,
  );
  const [detailPhotoUrl, setDetailPhotoUrl] = useState<string | null>(null);
  const [detailPhotoLoading, setDetailPhotoLoading] = useState(false);
  const [detailPhotoZoomOpen, setDetailPhotoZoomOpen] = useState(false);

  useEffect(() => {
    if (initialParcelFilter) {
      setParcelFilter(initialParcelFilter);
      setParcelPage(1);
    }
  }, [initialParcelFilter]);

  useEffect(() => {
    if (!selectedParcelDetail) return;
    const fresh = parcels.find((p) => p.rowKey === selectedParcelDetail.rowKey);
    if (fresh) {
      setSelectedParcelDetail(fresh);
    }
  }, [parcels, selectedParcelDetail]);

  const detailWaybillFileId = selectedParcelDetail?.shipment?.waybillImageFileId ?? null;
  useEffect(() => {
    if (!detailWaybillFileId || !accessToken) {
      setDetailPhotoUrl(null);
      setDetailPhotoLoading(false);
      setDetailPhotoZoomOpen(false);
      return;
    }
    let cancelled = false;
    setDetailPhotoLoading(true);
    void (async () => {
      try {
        const signedUrl = await fetchWaybillSignedReadUrl({
          fileId: detailWaybillFileId,
          accessToken,
          locale,
        });
        if (!cancelled) {
          setDetailPhotoUrl(signedUrl);
        }
      } catch {
        if (!cancelled) {
          setDetailPhotoUrl(null);
        }
      } finally {
        if (!cancelled) {
          setDetailPhotoLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accessToken, detailWaybillFileId, locale]);

  // Shared / legacy reconciliation filters & state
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
    inTransitCount: 0,
    deliveredUnpaidCount: 0,
    deliveredUnpaidCodKhr: 0,
    paidCount: 0,
    paidNetKhr: 0,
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
  const [markingDeliveredId, setMarkingDeliveredId] = useState<string | null>(null);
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

  const loadData = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const parcelQs = new URLSearchParams({
        filter: parcelFilter,
        page: String(parcelPage),
        pageSize: String(pageSize),
      });
      if (shippingProviderId) parcelQs.set('shippingProviderId', shippingProviderId);
      if (search.trim()) parcelQs.set('search', search.trim());

      const parcelRes = await apiFetch<{
        ok: true;
        schemaPending?: boolean;
        settings?: {
          codRequireWaybillBeforeDispatch?: boolean;
          codNoWaybillOverdueHours?: number;
          courierPayoutReconciliationEnabled?: boolean;
        };
        parcels: CodParcelTrackingItem[];
        totalCount: number;
        summary: CodParcelsSummary;
      }>(`/api/shipments/cod-parcels?${parcelQs.toString()}`, {
        accessToken,
        locale,
      });

      const resolvedReconcileEnabled =
        parcelRes.settings?.courierPayoutReconciliationEnabled ?? payoutReconciliationEnabledProp;
      const resolvedRequireWaybill =
        parcelRes.settings?.codRequireWaybillBeforeDispatch ?? codRequireWaybillProp;

      setPayoutReconciliationEnabled(resolvedReconcileEnabled);
      setCodRequireWaybill(resolvedRequireWaybill);
      setSchemaPending(Boolean(parcelRes.schemaPending));
      setParcels(parcelRes.parcels ?? []);
      setParcelTotalCount(parcelRes.totalCount ?? 0);
      if (parcelRes.summary) {
        setParcelSummary(parcelRes.summary);
      }

      if (resolvedReconcileEnabled) {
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
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    buildQueryString,
    codRequireWaybillProp,
    locale,
    messages.errors.INTERNAL_ERROR,
    parcelFilter,
    parcelPage,
    payoutReconciliationEnabledProp,
    search,
    shippingProviderId,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshSignal]);

  const handleMarkInTransit = async (parcel: CodParcelTrackingItem) => {
    if (!accessToken || !parcel.saleId) return;
    setError(null);
    setBatchNotice(null);
    setMarkingInTransitSaleId(parcel.saleId);
    try {
      await apiFetch<{ ok: true }>(`/api/sales/${parcel.saleId}/cod-status`, {
        method: 'PATCH',
        accessToken,
        locale,
        body: {
          deliveryStatus: 'IN_TRANSIT',
          shippingProviderId: parcel.shippingProviderId || null,
          courierName: parcel.courierName ?? '',
          recipientPhone: parcel.recipientPhone ?? '',
          recipientAddress: parcel.recipientAddress ?? '',
        },
      });
      setBatchNotice(
        locale === 'km'
          ? `បានប្តូរស្ថានភាពទៅកំពុងដឹកជញ្ជូន (${parcel.invoiceNumber || parcel.awbNumber || ''})`
          : `Marked In Transit (${parcel.invoiceNumber || parcel.awbNumber || ''})`,
      );
      await loadData();
      if (onDeliveryUpdated) {
        await onDeliveryUpdated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setMarkingInTransitSaleId(null);
    }
  };

  const handleMarkDelivered = async (shipment: CourierShipmentRecord) => {
    if (!accessToken || !shipment.saleId) return;
    if (
      !isAllowedCodStatusTransition(
        shipment.saleStatus ?? '',
        shipment.saleDeliveryStatus ?? null,
        'DELIVERED',
      )
    ) {
      return;
    }
    setError(null);
    setBatchNotice(null);
    setMarkingDeliveredId(shipment.id);
    try {
      await apiFetch<{ ok: true }>(`/api/sales/${shipment.saleId}/cod-status`, {
        method: 'PATCH',
        accessToken,
        locale,
        body: {
          deliveryStatus: 'DELIVERED',
          shippingProviderId: shipment.shippingProviderId || null,
          courierName: shipment.saleCourierName ?? '',
          recipientPhone: shipment.recipientPhoneWaybill ?? shipment.saleCustomerPhone ?? '',
          recipientAddress: shipment.recipientAddressWaybill ?? shipment.saleCustomerAddress ?? '',
          notes: shipment.notes ?? '',
        },
      });
      setBatchNotice(
        locale === 'km'
          ? `បានបញ្ជាក់ស្ថានភាពដឹកជញ្ជូន៖ ដឹកដល់ភ្ញៀវ (${shipment.invoiceNumber || shipment.awbNumber})`
          : `Marked delivered (${shipment.invoiceNumber || shipment.awbNumber})`,
      );
      await loadData();
      if (onDeliveryUpdated) {
        await onDeliveryUpdated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setMarkingDeliveredId(null);
    }
  };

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
      const ppDateTag = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
      a.download = `courier-cod-report-${ppDateTag}.xlsx`;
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

  const parcelDetailModal = selectedParcelDetail ? (() => {
    const detail = selectedParcelDetail;
    const canConfirmDetailCod =
      canConfirmCodReceived &&
      Boolean(detail.saleId) &&
      detail.saleStatus === 'COD' &&
      detail.saleDeliveryStatus !== 'COLLECTED' &&
      detail.saleDeliveryStatus !== 'FAILED' &&
      detail.saleDeliveryStatus !== 'RETURNED' &&
      detail.saleOutstandingUsd > 0.001;

    const canMarkDetailInTransit =
      canManageWaybills &&
      Boolean(detail.saleId) &&
      detail.saleStatus === 'COD' &&
      detail.saleDeliveryStatus === 'PENDING_DISPATCH' &&
      (detail.hasWaybill || !codRequireWaybill);

    const detailFx =
      detail.shipment?.retailproFxRateSnapshot &&
      detail.shipment.retailproFxRateSnapshot > 0
        ? detail.shipment.retailproFxRateSnapshot
        : detail.shipment?.saleFxRateSnapshot && detail.shipment.saleFxRateSnapshot > 0
          ? detail.shipment.saleFxRateSnapshot
          : 4100;

    return (
      <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
        <div className="w-full max-w-3xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl max-h-[90vh] flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {messages.phase5.codInvoiceDetailTitle} ·{' '}
                <span className="font-mono">
                  {detail.invoiceNumber || detail.awbNumber || 'COD'}
                </span>
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-2">
                <span>{detail.createdAt.slice(0, 10)}</span>
                <span
                  className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${detail.displayBadgeClass}`}
                >
                  {locale === 'km' ? detail.displayLabelKm : detail.displayLabelEn}
                </span>
                {detail.hasWaybill ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900 text-[10px] font-semibold">
                    <CheckCircle2 className="w-3 h-3" />
                    <span>{messages.phase5.codWaybillAttachedBadge}</span>
                  </span>
                ) : (
                  <span className="inline-block px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                    {messages.phase5.noWaybillYetBadge}
                  </span>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedParcelDetail(null)}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label={messages.controls.cancel}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            {/* Left Card: Linked COD Invoice Summary */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                <h4 className="font-semibold text-slate-900 dark:text-slate-100">
                  {messages.phase5.codInvoiceSummarySection}
                </h4>
                {detail.saleStatus && (
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {detail.saleStatus}
                  </span>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    {locale === 'km' ? 'អ្នកទទួល' : 'Recipient'}:
                  </span>
                  <span className="font-medium text-slate-900 dark:text-slate-100 text-right">
                    {detail.recipientName || '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    {messages.phase5.recipientFbNameLabel}:
                  </span>
                  <span className="font-medium text-sky-700 dark:text-sky-300 text-right">
                    {detail.recipientFbName || '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    {messages.phase5.recipientPhoneLabel}:
                  </span>
                  <span className="font-mono text-slate-900 dark:text-slate-100 text-right">
                    {detail.recipientPhone || '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400 shrink-0">
                    {messages.phase5.recipientLocationLabel}:
                  </span>
                  <span className="text-slate-800 dark:text-slate-200 text-right">
                    {detail.recipientAddress || '—'}
                  </span>
                </div>
              </div>

              {detail.saleItemsSummary && detail.saleItemsSummary.length > 0 && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                  <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    {locale === 'km' ? 'មុខទំនិញក្នុងវិក្កយបត្រ' : 'Order Items'}
                  </p>
                  <div className="space-y-1 max-h-36 overflow-y-auto pr-1">
                    {detail.saleItemsSummary.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 text-[11px] tabular-nums"
                      >
                        <span className="text-slate-700 dark:text-slate-300 truncate">
                          {locale === 'km' ? item.productNameKm : item.productNameEn}{' '}
                          <span className="text-slate-500">× {item.quantityPcs}</span>
                        </span>
                        <span className="font-medium text-slate-900 dark:text-slate-100 shrink-0">
                          ${Number(item.lineTotalUsd).toFixed(2)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1 tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    {locale === 'km' ? 'សរុបវិក្កយបត្រ' : 'Invoice Total'}:
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    ${Number(detail.saleTotalUsd ?? detail.codAmountUsd).toFixed(2)} (
                    {Math.round(detail.saleTotalKhr ?? detail.codAmountKhr).toLocaleString()}{' '}
                    {locale === 'km' ? 'រៀល' : 'Riels'})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    {locale === 'km' ? 'នៅជំពាក់ត្រូវប្រមូល' : 'Open COD Balance'}:
                  </span>
                  <span className="font-semibold text-amber-700 dark:text-amber-400">
                    ${Number(detail.saleOutstandingUsd).toFixed(2)}
                  </span>
                </div>
                {detail.saleNotes && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                    {locale === 'km' ? 'កំណត់ចំណាំ' : 'Notes'}: {detail.saleNotes}
                  </p>
                )}
              </div>
            </div>

            {/* Right Card: Linked Delivery Waybill */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                <h4 className="font-semibold text-slate-900 dark:text-slate-100">
                  {messages.phase5.codLinkedWaybillSection}
                </h4>
                {detail.shipment?.tripleCheckPassed && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{messages.phase5.tripleCheckPassed}</span>
                  </span>
                )}
              </div>

              {!detail.hasWaybill ? (
                <div className="py-6 text-center space-y-3">
                  <p className="text-slate-500 dark:text-slate-400">
                    {messages.phase5.noWaybillYetBadge}
                  </p>
                  {canManageWaybills && onUploadWaybillForParcel && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedParcelDetail(null);
                        onUploadWaybillForParcel(detail);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-medium cursor-pointer"
                    >
                      <ScanBarcode className="w-3.5 h-3.5" />
                      <span>{messages.phase5.uploadWaybillActionBtn}</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5 tabular-nums">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">
                      {messages.phase5.courierProviderLabel}:
                    </span>
                    <span className="font-medium text-slate-900 dark:text-slate-100 text-right">
                      {detail.providerCode
                        ? `${detail.providerCode} · ${
                            locale === 'km'
                              ? detail.providerNameKm || detail.courierName || ''
                              : detail.providerNameEn || detail.courierName || ''
                          }`
                        : detail.courierName || '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">
                      {messages.phase5.awbNumberLabel}:
                    </span>
                    <span className="font-mono font-semibold text-teal-700 dark:text-teal-300 text-right">
                      {detail.awbNumber || '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">
                      {messages.phase5.shipDateLabel}:
                    </span>
                    <span className="text-slate-900 dark:text-slate-100 text-right">
                      {detail.shipDate || '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">
                      {messages.phase5.codAmountKhrLabel}:
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100 text-right">
                      {Math.round(detail.codAmountKhr).toLocaleString()}{' '}
                      {locale === 'km' ? 'រៀល' : 'Riels'} (${detail.codAmountUsd.toFixed(2)})
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">
                      {messages.phase5.deliveryFeeKhrShort}:
                    </span>
                    <span className="font-medium text-slate-900 dark:text-slate-100 text-right">
                      {Math.round(detail.deliveryFeeKhr ?? 0).toLocaleString()}{' '}
                      {locale === 'km' ? 'រៀល' : 'Riels'}
                    </span>
                  </div>
                  {detail.shipment && (
                    <>
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">
                          {messages.phase5.netPayoutLabel}:
                        </span>
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400 text-right">
                          {Math.round(detail.shipment.netPayoutKhr).toLocaleString()}{' '}
                          {locale === 'km' ? 'រៀល' : 'Riels'}
                        </span>
                      </div>
                      {detail.shipment.notes && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                          {locale === 'km' ? 'ចំណាំប័ណ្ណដឹក' : 'Waybill Notes'}:{' '}
                          {detail.shipment.notes}
                        </p>
                      )}
                    </>
                  )}

                  {/* Recipient Received Audit (Round 2) */}
                  {(detail.receivedAt || detail.shipment?.receivedAt) && (
                    <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1">
                      <p className="text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                        {messages.phase5.codReceiptAuditTitle}
                      </p>
                      <div className="flex justify-between gap-2 text-[11px]">
                        <span className="text-slate-500 dark:text-slate-400">
                          {messages.phase5.codReceivedAtLabel}:
                        </span>
                        <span className="text-slate-800 dark:text-slate-200 text-right">
                          {new Date(
                            detail.receivedAt || detail.shipment!.receivedAt!,
                          ).toLocaleString()}
                        </span>
                      </div>
                      {(detail.receivedByName || detail.shipment?.receivedByName) && (
                        <div className="flex justify-between gap-2 text-[11px]">
                          <span className="text-slate-500 dark:text-slate-400">
                            {messages.phase5.codReceivedByLabel}:
                          </span>
                          <span className="text-slate-800 dark:text-slate-200 text-right">
                            {detail.receivedByName || detail.shipment?.receivedByName}
                          </span>
                        </div>
                      )}
                      {(detail.receivedNote || detail.shipment?.receivedNote) && (
                        <p className="text-[11px] text-slate-600 dark:text-slate-300">
                          {messages.phase5.codReceivedNoteLabel}:{' '}
                          {detail.receivedNote || detail.shipment?.receivedNote}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Waybill Photo Proof (Round 1) */}
                  <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                      {messages.phase5.waybillPhotoLabel}
                    </p>
                    {detailPhotoLoading ? (
                      <div className="h-28 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-center text-[11px] text-slate-500">
                        {messages.controls.checking}
                      </div>
                    ) : detailPhotoUrl ? (
                      <button
                        type="button"
                        onClick={() => setDetailPhotoZoomOpen(true)}
                        className="relative group w-full rounded-lg overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 cursor-zoom-in block"
                        title={messages.phase5.waybillPhotoZoomHint}
                      >
                        <img
                          src={detailPhotoUrl}
                          alt={messages.phase5.waybillPhotoLabel}
                          referrerPolicy="no-referrer"
                          className="w-full h-36 object-contain"
                        />
                        <span className="absolute bottom-2 right-2 px-2 py-1 rounded bg-slate-900/75 text-white text-[10px] inline-flex items-center gap-1">
                          <ZoomIn className="w-3 h-3" />
                          <span>{messages.phase5.waybillPhotoZoomHint}</span>
                        </span>
                      </button>
                    ) : (
                      <div className="h-20 rounded-lg border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex items-center justify-center gap-2 text-[11px] text-slate-400">
                        <ImageIcon className="w-4 h-4 shrink-0" />
                        <span>{messages.phase5.waybillPhotoNone}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {detail.saleId && onInspectInvoice && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedParcelDetail(null);
                    onInspectInvoice(detail.saleId!);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{messages.phase5.codOpenFullReceiptBtn}</span>
                </button>
              )}
              {detail.saleId && onEditCodInfo && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedParcelDetail(null);
                    onEditCodInfo(detail.saleId!);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>{messages.phase5.codEditInfoBtn}</span>
                </button>
              )}
              {detail.shipment && canManageWaybills && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedParcelDetail(null);
                    onEditShipment(detail.shipment!);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-300 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 text-xs font-medium hover:bg-indigo-100 dark:hover:bg-indigo-900/50 cursor-pointer"
                >
                  <ScanBarcode className="w-3.5 h-3.5" />
                  <span>{messages.phase5.viewEditWaybillBtn}</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canMarkDetailInTransit && (
                <button
                  type="button"
                  disabled={markingInTransitSaleId === detail.saleId}
                  onClick={() => void handleMarkInTransit(detail)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200 text-xs font-medium cursor-pointer"
                >
                  <Truck className="w-3.5 h-3.5" />
                  <span>{messages.phase5.codMarkInTransitBtn}</span>
                </button>
              )}
              {canConfirmDetailCod && onConfirmCodReceived && detail.saleId && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedParcelDetail(null);
                    onConfirmCodReceived({
                      saleId: detail.saleId!,
                      invoiceNumber: detail.invoiceNumber || detail.awbNumber || '',
                      outstandingUsd: detail.saleOutstandingUsd || detail.codAmountUsd,
                      fxRate: detailFx,
                      hasWaybill: detail.hasWaybill,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{messages.phase5.codReceivedBtn}</span>
                </button>
              )}
              {canConfirmDetailCod && onConfirmCodNotReceived && detail.saleId && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedParcelDetail(null);
                    onConfirmCodNotReceived({
                      saleId: detail.saleId!,
                      invoiceNumber: detail.invoiceNumber || detail.awbNumber || '',
                      outstandingUsd: detail.saleOutstandingUsd || detail.codAmountUsd,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs font-medium cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{messages.phase5.codNotReceivedBtn}</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {detailPhotoZoomOpen && detailPhotoUrl && (
          <div
            onClick={() => setDetailPhotoZoomOpen(false)}
            className="fixed inset-0 z-[60] bg-slate-950/85 flex items-center justify-center p-4 cursor-zoom-out"
          >
            <img
              src={detailPhotoUrl}
              alt={messages.phase5.waybillPhotoLabel}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[90vh] object-contain rounded-lg shadow-2xl"
            />
          </div>
        )}
      </div>
    );
  })() : null;

  // ============================================================================
  // SIMPLIFIED EVERYDAY COD PARCELS SCREEN (DEFAULT WHEN RECONCILIATION IS OFF)
  // ============================================================================
  if (!payoutReconciliationEnabled) {
    const totalParcelPages = Math.max(1, Math.ceil(parcelTotalCount / pageSize));
    const parcelTabs: Array<{ key: CodParcelFilterStatus; label: string; count?: number }> = [
      { key: 'ALL', label: messages.phase5.codFilterAll, count: parcelSummary.totalCount },
      {
        key: 'NO_WAYBILL',
        label: messages.phase5.codFilterNoWaybill,
        count: parcelSummary.noWaybillCount,
      },
      {
        key: 'WAITING_DISPATCH',
        label: messages.phase5.codFilterWaitingDispatch,
        count: parcelSummary.waitingDispatchCount,
      },
      {
        key: 'IN_TRANSIT',
        label: messages.phase5.codFilterInTransit,
        count: parcelSummary.inTransitCount,
      },
      {
        key: 'RECEIVED',
        label: messages.phase5.codFilterReceived,
        count: parcelSummary.receivedCount,
      },
      {
        key: 'FAILED_RETURNED',
        label: messages.phase5.codFilterFailedReturned,
        count: parcelSummary.failedReturnedCount,
      },
      {
        key: 'OVERDUE',
        label: messages.phase5.codFilterOverdue,
        count: parcelSummary.overdueCount,
      },
    ];

    const hasParcelFilters = Boolean(
      shippingProviderId || parcelFilter !== 'ALL' || search.trim(),
    );

    return (
      <div className="space-y-4">
        {schemaPending && (
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              {locale === 'km'
                ? 'សូមដំណើរការ supabase/migrations/0020_courier_waybills_phase1.sql នៅក្នុង Supabase SQL Editor ដើម្បីបើកដំណើរការតាមដានប័ណ្ណដឹកជញ្ជូន។'
                : 'Run courier migrations in Supabase SQL Editor to activate full waybill persistence.'}
            </span>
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
              className="text-[11px] underline cursor-pointer shrink-0"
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

        {/* 4 Summary Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {messages.phase5.codParcelsTitle}
            </p>
            <p className="text-xl font-bold mt-1 text-slate-900 dark:text-slate-100">
              {parcelSummary.totalCount.toLocaleString()}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {locale === 'km' ? 'ហួសម៉ោង' : 'Overdue'}:{' '}
              {parcelSummary.overdueCount.toLocaleString()}
            </p>
          </div>

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {messages.phase5.codFilterNoWaybill}
            </p>
            <p
              className={`text-xl font-bold mt-1 ${
                parcelSummary.noWaybillCount > 0
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {parcelSummary.noWaybillCount.toLocaleString()}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {messages.phase5.noWaybillYetBadge}
            </p>
          </div>

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {messages.phase5.codFilterInTransit}
            </p>
            <p className="text-xl font-bold mt-1 text-sky-700 dark:text-sky-400">
              {parcelSummary.inTransitCount.toLocaleString()}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {messages.phase5.codFilterWaitingDispatch}:{' '}
              {parcelSummary.waitingDispatchCount.toLocaleString()}
            </p>
          </div>

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {messages.phase5.codFilterReceived}
            </p>
            <p className="text-xl font-bold mt-1 text-emerald-700 dark:text-emerald-400">
              {parcelSummary.receivedCount.toLocaleString()}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {messages.phase5.codFilterFailedReturned}:{' '}
              {parcelSummary.failedReturnedCount.toLocaleString()}
            </p>
          </div>
        </div>

        {/* Filter Tabs + Toolbar */}
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {messages.phase5.codParcelsTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {messages.phase5.codParcelsSubtitle}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void loadData()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>{messages.controls.refresh}</span>
              </button>
            </div>
          </div>

          <div
            role="tablist"
            aria-label={messages.phase5.displayStatusFilterLabel}
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800"
          >
            {parcelTabs.map((tab) => {
              const active = parcelFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setParcelFilter(tab.key);
                    setParcelPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 tabular-nums transition-colors cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                  {typeof tab.count === 'number' ? ` (${tab.count})` : ''}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-end gap-2.5 pt-1">
            <div className="flex items-center gap-2 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 flex-1 min-w-[220px] max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setParcelPage(1);
                }}
                placeholder={
                  locale === 'km'
                    ? 'ស្វែងរកលេខប័ណ្ណដឹក វិក្កយបត្រ ឈ្មោះ គណនីសង្គម ឬទូរស័ព្ទ...'
                    : 'Search AWB, invoice #, recipient, FB, or phone...'
                }
                className="bg-transparent text-xs focus:outline-none w-full text-slate-900 dark:text-slate-100"
              />
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {messages.phase5.courierProviderLabel}
              </span>
              <select
                value={shippingProviderId}
                onChange={(e) => {
                  setShippingProviderId(e.target.value);
                  setParcelPage(1);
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

            {hasParcelFilters && (
              <button
                type="button"
                onClick={() => {
                  setShippingProviderId('');
                  setParcelFilter('ALL');
                  setSearch('');
                  setParcelPage(1);
                }}
                className="px-2.5 py-1.5 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 underline cursor-pointer"
              >
                {locale === 'km' ? 'សម្អាតតម្រង' : 'Reset filters'}
              </button>
            )}
          </div>
        </div>

        {/* COD Parcels List (Mobile Cards + Desktop Table) */}
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          {/* Mobile Thumb-Friendly Card List */}
          <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
            {loading && parcels.length === 0 && (
              <div className="p-4 space-y-3 animate-pulse">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="space-y-2 pb-3 border-b border-slate-100 dark:border-slate-800 last:border-b-0">
                    <div className="h-4 w-44 rounded bg-slate-200 dark:bg-slate-800" />
                    <div className="h-3.5 w-32 rounded bg-slate-100 dark:bg-slate-800" />
                    <div className="h-9 w-full rounded-lg bg-slate-100 dark:bg-slate-800" />
                  </div>
                ))}
              </div>
            )}

            {parcels.map((parcel) => {
              const canConfirmOpenCod =
                canConfirmCodReceived &&
                Boolean(parcel.saleId) &&
                parcel.saleStatus === 'COD' &&
                parcel.saleDeliveryStatus !== 'COLLECTED' &&
                parcel.saleDeliveryStatus !== 'FAILED' &&
                parcel.saleDeliveryStatus !== 'RETURNED' &&
                parcel.saleOutstandingUsd > 0.001;

              const canMarkInTransit =
                canManageWaybills &&
                Boolean(parcel.saleId) &&
                parcel.saleStatus === 'COD' &&
                parcel.saleDeliveryStatus === 'PENDING_DISPATCH' &&
                (parcel.hasWaybill || !codRequireWaybill);

              const fxRate =
                parcel.shipment?.retailproFxRateSnapshot &&
                parcel.shipment.retailproFxRateSnapshot > 0
                  ? parcel.shipment.retailproFxRateSnapshot
                  : parcel.shipment?.saleFxRateSnapshot &&
                      parcel.shipment.saleFxRateSnapshot > 0
                    ? parcel.shipment.saleFxRateSnapshot
                    : 4100;

              return (
                <div key={`m-${parcel.rowKey}`} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                        <button
                          type="button"
                          onClick={() => setSelectedParcelDetail(parcel)}
                          className="font-mono hover:text-teal-700 dark:hover:text-teal-400 cursor-pointer"
                        >
                          {parcel.invoiceNumber || (locale === 'km' ? 'មិនទាន់ភ្ជាប់' : 'Unlinked')}
                        </button>
                        <span aria-hidden="true" className="text-slate-400">
                          ·
                        </span>
                        {parcel.awbNumber ? (
                          <span className="font-mono text-teal-700 dark:text-teal-400">
                            {parcel.awbNumber}
                          </span>
                        ) : (
                          <span className="text-amber-700 dark:text-amber-400">
                            {messages.phase5.noWaybillYetBadge}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {parcel.shipDate || parcel.createdAt.slice(0, 10)}
                        {(parcel.providerCode || parcel.courierName) &&
                          ` · ${parcel.providerCode || parcel.courierName}`}
                        {parcel.isOverdue && (
                          <span className="ml-1.5 font-semibold text-rose-600 dark:text-rose-400">
                            · {messages.phase5.codOverdueTag} ({parcel.overdueHours}
                            {locale === 'km' ? ' ម៉ោង' : 'h'})
                          </span>
                        )}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 px-2 py-0.5 rounded border text-[11px] font-semibold ${parcel.displayBadgeClass}`}
                    >
                      {locale === 'km' ? parcel.displayLabelKm : parcel.displayLabelEn}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                        {parcel.recipientName || '—'}
                        {parcel.recipientFbName ? ` · ${parcel.recipientFbName}` : ''}
                      </p>
                      {parcel.recipientPhone ? (
                        <a
                          href={`tel:${parcel.recipientPhone.replace(/\s+/g, '')}`}
                          className="inline-flex items-center gap-1 font-mono text-teal-700 dark:text-teal-400 hover:underline"
                        >
                          <Phone className="w-3 h-3 shrink-0" />
                          <span>{parcel.recipientPhone}</span>
                        </a>
                      ) : (
                        <p className="text-slate-400">—</p>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-bold text-slate-900 dark:text-slate-100">
                        {Math.round(parcel.codAmountKhr).toLocaleString()}{' '}
                        {locale === 'km' ? 'រៀល' : 'KHR'}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        ${parcel.codAmountUsd.toFixed(2)}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {parcel.noWaybillYet &&
                      canManageWaybills &&
                      onUploadWaybillForParcel && (
                        <button
                          type="button"
                          onClick={() => onUploadWaybillForParcel(parcel)}
                          className="min-h-[40px] flex-1 px-3 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <ScanBarcode className="w-3.5 h-3.5 shrink-0" />
                          <span>{messages.phase5.uploadWaybillActionBtn}</span>
                        </button>
                      )}

                    {canMarkInTransit && (
                      <button
                        type="button"
                        disabled={markingInTransitSaleId === parcel.saleId}
                        onClick={() => void handleMarkInTransit(parcel)}
                        className="min-h-[40px] flex-1 px-3 py-1.5 rounded-lg border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <Truck className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {markingInTransitSaleId === parcel.saleId
                            ? messages.controls.checking
                            : messages.phase5.codMarkInTransitBtn}
                        </span>
                      </button>
                    )}

                    {canConfirmOpenCod && onConfirmCodReceived && parcel.saleId && (
                      <button
                        type="button"
                        onClick={() =>
                          onConfirmCodReceived({
                            saleId: parcel.saleId!,
                            invoiceNumber: parcel.invoiceNumber || parcel.awbNumber || '',
                            outstandingUsd: parcel.saleOutstandingUsd || parcel.codAmountUsd,
                            fxRate,
                            hasWaybill: parcel.hasWaybill,
                          })
                        }
                        className="min-h-[40px] flex-1 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5 shrink-0" />
                        <span>{messages.phase5.codReceivedBtn}</span>
                      </button>
                    )}

                    {canConfirmOpenCod && onConfirmCodNotReceived && parcel.saleId && (
                      <button
                        type="button"
                        onClick={() =>
                          onConfirmCodNotReceived({
                            saleId: parcel.saleId!,
                            invoiceNumber: parcel.invoiceNumber || parcel.awbNumber || '',
                            outstandingUsd: parcel.saleOutstandingUsd || parcel.codAmountUsd,
                          })
                        }
                        className="min-h-[40px] px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                        <span>{messages.phase5.codNotReceivedBtn}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setSelectedParcelDetail(parcel)}
                      className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>{locale === 'km' ? 'លម្អិត' : 'Details'}</span>
                    </button>
                  </div>
                </div>
              );
            })}

            {!loading && parcels.length === 0 && (
              <div className="px-4 py-10 text-center text-xs text-slate-500">
                <div className="inline-flex flex-col items-center gap-2">
                  <Truck className="w-6 h-6 text-slate-400" />
                  <span>{messages.phase5.codParcelsEmpty}</span>
                </div>
              </div>
            )}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap">
                    {locale === 'km' ? 'វិក្កយបត្រ និងប័ណ្ណដឹក' : 'Invoice & AWB'}
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap">
                    {locale === 'km' ? 'អ្នកទទួល និងទូរស័ព្ទ' : 'Recipient & Phone'}
                  </th>
                  <th className="px-4 py-3 text-right whitespace-nowrap">
                    {locale === 'km' ? 'ទឹកប្រាក់ត្រូវប្រមូល' : 'COD Amount'}
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap">
                    {messages.phase5.waybillSingleStatusLabel}
                  </th>
                  <th className="px-4 py-3 text-right whitespace-nowrap">
                    {locale === 'km' ? 'សកម្មភាព' : 'Actions'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                {loading && parcels.length === 0 && (
                  <>
                    {[0, 1, 2, 3].map((idx) => (
                      <tr key={idx} className="animate-pulse">
                        <td className="px-4 py-3.5">
                          <div className="h-3.5 w-36 bg-slate-200 dark:bg-slate-800 rounded" />
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="h-3.5 w-32 bg-slate-200 dark:bg-slate-800 rounded" />
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="h-3.5 w-20 bg-slate-200 dark:bg-slate-800 rounded ml-auto" />
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="h-5 w-24 bg-slate-200 dark:bg-slate-800 rounded" />
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="h-6 w-32 bg-slate-200 dark:bg-slate-800 rounded ml-auto" />
                        </td>
                      </tr>
                    ))}
                  </>
                )}

                {parcels.map((parcel) => {
                  const canConfirmOpenCod =
                    canConfirmCodReceived &&
                    Boolean(parcel.saleId) &&
                    parcel.saleStatus === 'COD' &&
                    parcel.saleDeliveryStatus !== 'COLLECTED' &&
                    parcel.saleDeliveryStatus !== 'FAILED' &&
                    parcel.saleDeliveryStatus !== 'RETURNED' &&
                    parcel.saleOutstandingUsd > 0.001;

                  const canMarkInTransit =
                    canManageWaybills &&
                    Boolean(parcel.saleId) &&
                    parcel.saleStatus === 'COD' &&
                    parcel.saleDeliveryStatus === 'PENDING_DISPATCH' &&
                    (parcel.hasWaybill || !codRequireWaybill);

                  const fxRate =
                    parcel.shipment?.retailproFxRateSnapshot &&
                    parcel.shipment.retailproFxRateSnapshot > 0
                      ? parcel.shipment.retailproFxRateSnapshot
                      : parcel.shipment?.saleFxRateSnapshot &&
                          parcel.shipment.saleFxRateSnapshot > 0
                        ? parcel.shipment.saleFxRateSnapshot
                        : 4100;

                  return (
                    <tr
                      key={parcel.rowKey}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-4 py-3 align-top">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium text-slate-900 dark:text-slate-100">
                          {parcel.invoiceNumber ? (
                            <button
                              type="button"
                              onClick={() => setSelectedParcelDetail(parcel)}
                              className="font-mono hover:text-teal-700 dark:hover:text-teal-400 hover:underline cursor-pointer"
                            >
                              {parcel.invoiceNumber}
                            </button>
                          ) : (
                            <span className="font-mono">
                              {locale === 'km' ? 'មិនទាន់ភ្ជាប់វិក្កយបត្រ' : 'Unlinked'}
                            </span>
                          )}
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          {parcel.awbNumber ? (
                            <span className="font-mono font-semibold">{parcel.awbNumber}</span>
                          ) : (
                            <span className="inline-block px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-[11px] font-semibold">
                              {messages.phase5.noWaybillYetBadge}
                            </span>
                          )}
                          {parcel.isOverdue && (
                            <span className="inline-block px-1.5 py-0.5 rounded border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-[10px] font-semibold">
                              {messages.phase5.codOverdueTag} · {parcel.overdueHours}
                              {locale === 'km' ? ' ម៉ោង' : 'h'}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span>{parcel.shipDate || parcel.createdAt.slice(0, 10)}</span>
                          {(parcel.providerCode || parcel.courierName) && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                {parcel.providerCode
                                  ? `${parcel.providerCode}`
                                  : parcel.courierName}
                              </span>
                            </>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {parcel.recipientName || '—'}
                        </div>
                        {parcel.recipientFbName && (
                          <div className="text-[11px] font-medium text-sky-700 dark:text-sky-300 mt-0.5">
                            {locale === 'km' ? 'គណនី៖ ' : 'FB: '}
                            {parcel.recipientFbName}
                          </div>
                        )}
                        <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 mt-0.5">
                          {parcel.recipientPhone ? (
                            <a
                              href={`tel:${parcel.recipientPhone.replace(/\s+/g, '')}`}
                              className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline"
                            >
                              <Phone className="w-3 h-3 shrink-0" />
                              <span>{parcel.recipientPhone}</span>
                            </a>
                          ) : (
                            '—'
                          )}
                        </div>
                        {parcel.recipientAddress && (
                          <div
                            className="text-[11px] text-slate-500 dark:text-slate-400 max-w-[220px] truncate mt-0.5"
                            title={parcel.recipientAddress}
                          >
                            {parcel.recipientAddress}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {Math.round(parcel.codAmountKhr).toLocaleString()}{' '}
                          {locale === 'km' ? 'រៀល' : 'Riels'}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          ${parcel.codAmountUsd.toFixed(2)}
                          {Number(parcel.deliveryFeeKhr ?? 0) > 0
                            ? ` · ${messages.phase5.deliveryFeeKhrShort} ${Math.round(Number(parcel.deliveryFeeKhr ?? 0)).toLocaleString()}៛`
                            : ''}
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded border text-[11px] font-semibold ${parcel.displayBadgeClass}`}
                        >
                          {locale === 'km' ? parcel.displayLabelKm : parcel.displayLabelEn}
                        </span>
                      </td>

                      <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {parcel.noWaybillYet &&
                            canManageWaybills &&
                            onUploadWaybillForParcel && (
                              <button
                                type="button"
                                onClick={() => onUploadWaybillForParcel(parcel)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-medium cursor-pointer"
                              >
                                <ScanBarcode className="w-3.5 h-3.5" />
                                <span>{messages.phase5.uploadWaybillActionBtn}</span>
                              </button>
                            )}

                          {canMarkInTransit && (
                            <button
                              type="button"
                              disabled={markingInTransitSaleId === parcel.saleId}
                              onClick={() => void handleMarkInTransit(parcel)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200 hover:bg-sky-100 dark:hover:bg-sky-900/50 text-xs font-medium disabled:opacity-50 cursor-pointer"
                            >
                              <Truck className="w-3.5 h-3.5" />
                              <span>
                                {markingInTransitSaleId === parcel.saleId
                                  ? messages.controls.checking
                                  : messages.phase5.codMarkInTransitBtn}
                              </span>
                            </button>
                          )}

                          {canConfirmOpenCod && onConfirmCodReceived && parcel.saleId && (
                            <button
                              type="button"
                              onClick={() =>
                                onConfirmCodReceived({
                                  saleId: parcel.saleId!,
                                  invoiceNumber: parcel.invoiceNumber || parcel.awbNumber || '',
                                  outstandingUsd: parcel.saleOutstandingUsd || parcel.codAmountUsd,
                                  fxRate,
                                  hasWaybill: parcel.hasWaybill,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{messages.phase5.codReceivedBtn}</span>
                            </button>
                          )}

                          {canConfirmOpenCod && onConfirmCodNotReceived && parcel.saleId && (
                            <button
                              type="button"
                              onClick={() =>
                                onConfirmCodNotReceived({
                                  saleId: parcel.saleId!,
                                  invoiceNumber: parcel.invoiceNumber || parcel.awbNumber || '',
                                  outstandingUsd: parcel.saleOutstandingUsd || parcel.codAmountUsd,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-xs font-medium cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>{messages.phase5.codNotReceivedBtn}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setSelectedParcelDetail(parcel)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>{locale === 'km' ? 'លម្អិត' : 'Details'}</span>
                          </button>

                          {parcel.shipment && canManageWaybills && (
                            <button
                              type="button"
                              onClick={() => onEditShipment(parcel.shipment!)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>{locale === 'km' ? 'មើល/កែ' : 'Edit'}</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {!loading && parcels.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-12 text-center text-xs text-slate-500">
                      <div className="inline-flex flex-col items-center gap-2.5">
                        <Truck className="w-6 h-6 text-slate-400" />
                        <span>{messages.phase5.codParcelsEmpty}</span>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {parcelTotalCount > pageSize && (
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
              <span>
                {parcelPage} / {totalParcelPages} ({parcelTotalCount.toLocaleString()})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={parcelPage <= 1}
                  onClick={() => setParcelPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
                >
                  {locale === 'km' ? 'មុន' : 'Prev'}
                </button>
                <button
                  type="button"
                  disabled={parcelPage >= totalParcelPages}
                  onClick={() => setParcelPage((p) => Math.min(totalParcelPages, p + 1))}
                  className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-50 cursor-pointer"
                >
                  {locale === 'km' ? 'បន្ទាប់' : 'Next'}
                </button>
              </div>
            </div>
          )}
        </div>
        {parcelDetailModal}
      </div>
    );
  }

  // ============================================================================
  // FULL COURIER PAYOUT RECONCILIATION MODE (ONLY WHEN SETTING IS ENABLED)
  // ============================================================================
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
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
      receivedAt: item.receivedAt ?? null,
    }),
  }));

  const attentionCount = summary.needsAttentionCount ?? 0;
  const quickFilters: Array<{ key: 'ALL' | CourierDisplayStatus; label: string }> = [
    { key: 'ALL', label: locale === 'km' ? 'ទាំងអស់' : 'All' },
    { key: 'IN_TRANSIT', label: messages.phase5.deliveryInTransitLabel },
    { key: 'WAITING_DISPATCH', label: messages.phase5.deliveryPendingLabel },
    {
      key: 'DELIVERED_AWAITING_PAYOUT',
      label: locale === 'km' ? 'ដឹកដល់ · មិនទាន់ទូទាត់' : 'Delivered · Unpaid',
    },
    { key: 'RECEIVED', label: messages.phase5.courierStatusReceivedLabel },
    { key: 'PAID', label: messages.phase5.paymentPaidLabel },
    {
      key: 'NEEDS_ATTENTION',
      label:
        (locale === 'km' ? 'ត្រូវការពិនិត្យ' : 'Needs Attention') +
        (attentionCount > 0 ? ` (${attentionCount})` : ''),
    },
    { key: 'FAILED_RETURNED', label: messages.phase5.deliveryFailedReturnedLabel },
  ];

  const hasFilters = Boolean(
    fromDate ||
      toDate ||
      shippingProviderId ||
      paymentFilter !== 'ALL' ||
      displayStatusFilter !== 'ALL' ||
      search.trim(),
  );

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
            className="text-[11px] underline cursor-pointer shrink-0"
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

      {/* 4-Card Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'បញ្ញើសរុប' : 'Total Parcels'}
          </p>
          <p className="text-xl font-bold mt-1 text-slate-900 dark:text-slate-100">
            {summary.totalShipments.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {locale === 'km'
              ? `ប្រមូលប្រាក់ពេលដឹក៖ ${summary.codShipments.toLocaleString()} · បង់រួចមុន៖ ${summary.nonCodShipments.toLocaleString()}`
              : `COD: ${summary.codShipments.toLocaleString()} · Prepaid: ${summary.nonCodShipments.toLocaleString()}`}
          </p>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'កំពុងដឹក / រង់ចាំផ្ញើ' : 'In Transit / Pending'}
          </p>
          <p className="text-xl font-bold mt-1 text-sky-700 dark:text-sky-400">
            {(summary.inTransitCount ?? 0).toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {locale === 'km' ? 'មិនទាន់ដល់ភ្ញៀវ' : 'Awaiting customer delivery'}
          </p>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'ដឹកដល់ · មិនទាន់ទូទាត់' : 'Delivered · Unpaid'}
          </p>
          <p className="text-xl font-bold mt-1 text-amber-700 dark:text-amber-400">
            {(summary.deliveredUnpaidCount ?? 0).toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {Math.round(summary.deliveredUnpaidCodKhr ?? 0).toLocaleString()}{' '}
            {locale === 'km' ? 'រៀល' : 'Riels'}
          </p>
        </div>

        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'ទូទាត់រួច' : 'Paid / Settled'}
          </p>
          <p className="text-xl font-bold mt-1 text-emerald-700 dark:text-emerald-400">
            {(summary.paidCount ?? 0).toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {Math.round(summary.paidNetKhr ?? 0).toLocaleString()}{' '}
            {locale === 'km' ? 'រៀល' : 'Riels'}
          </p>
        </div>
      </div>

      {/* Segmented Quick Filters + Action Toolbar */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label={messages.phase5.displayStatusFilterLabel}
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800"
          >
            {quickFilters.map((tab) => {
              const active = displayStatusFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setDisplayStatusFilter(tab.key);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canManageWaybills && (
              <button
                type="button"
                disabled={schemaPending || batchSchemaPending}
                onClick={() => setImportModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>{messages.phase5.financeCloseBtn}</span>
              </button>
            )}
            {canExport && (
              <button
                type="button"
                disabled={exporting || schemaPending}
                onClick={() => void handleExportExcel()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                <span>
                  {exporting ? messages.controls.checking : messages.phase5.exportCourierExcel}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{messages.controls.refresh}</span>
            </button>
          </div>
        </div>

        {/* Secondary Search & Date Filters */}
        <div className="flex flex-wrap items-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 flex-1 min-w-[210px] max-w-sm">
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
                  ? 'ស្វែងរកលេខប័ណ្ណដឹក វិក្កយបត្រ ទូរស័ព្ទអ្នកផ្ញើ ឬអ្នកទទួល...'
                  : 'Search barcode, invoice #, sender or recipient phone...'
              }
              className="bg-transparent text-xs focus:outline-none w-full text-slate-900 dark:text-slate-100"
            />
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From'}
            </span>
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
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {locale === 'km' ? 'ដល់ថ្ងៃ' : 'To'}
            </span>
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
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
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
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {locale === 'km' ? 'ប្រភេទ' : 'Type'}
            </span>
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
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
                setShippingProviderId('');
                setPaymentFilter('ALL');
                setDisplayStatusFilter('ALL');
                setSearch('');
                setPage(1);
              }}
              className="px-2.5 py-1.5 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 underline cursor-pointer"
            >
              {locale === 'km' ? 'សម្អាតតម្រង' : 'Reset filters'}
            </button>
          )}
        </div>
      </div>

      {/* Attention Queue Notice Bar */}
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
              className="px-3 py-1 rounded-lg border border-orange-300 dark:border-orange-800 bg-white dark:bg-slate-900 text-orange-800 dark:text-orange-200 font-medium hover:bg-orange-100/70 dark:hover:bg-orange-900/40 whitespace-nowrap shrink-0 cursor-pointer"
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
              className="px-3 py-1 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              {messages.phase5.attentionBannerFilterBtn} ({attentionCount})
            </button>
          )}
        </div>
      )}

      {/* Clean 6-Column Scannable COD Tracking Table */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
              <tr>
                <th className="px-4 py-3 whitespace-nowrap">
                  {locale === 'km' ? 'វិក្កយបត្រ និងលេខបាកូដ' : 'Invoice & Barcode'}
                </th>
                <th className="px-4 py-3 whitespace-nowrap">
                  {locale === 'km' ? 'ទូរស័ព្ទអ្នកផ្ញើ · អ្នកទទួល' : 'Sender · Recipient Phone'}
                </th>
                <th className="px-4 py-3 text-right whitespace-nowrap">
                  {locale === 'km' ? 'ប្រាក់ត្រូវប្រមូល និងថ្លៃសេវា' : 'COD & Delivery Fee'}
                </th>
                <th className="px-4 py-3 whitespace-nowrap">
                  {messages.phase5.deliveryStatusCol}
                </th>
                <th className="px-4 py-3 whitespace-nowrap">
                  {messages.phase5.paymentStatusCol}
                </th>
                <th className="px-4 py-3 text-right whitespace-nowrap">
                  {locale === 'km' ? 'សកម្មភាព' : 'Actions'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
              {loading && visibleShipments.length === 0 && (
                <>
                  {[0, 1, 2, 3, 4].map((skeletonIdx) => (
                    <tr key={skeletonIdx} className="animate-pulse">
                      <td className="px-4 py-3.5">
                        <div className="h-3.5 w-36 bg-slate-200 dark:bg-slate-800 rounded" />
                        <div className="h-3 w-24 bg-slate-100 dark:bg-slate-800/60 rounded mt-1.5" />
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="h-3.5 w-28 bg-slate-200 dark:bg-slate-800 rounded" />
                        <div className="h-3 w-32 bg-slate-100 dark:bg-slate-800/60 rounded mt-1.5" />
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="h-3.5 w-24 bg-slate-200 dark:bg-slate-800 rounded ml-auto" />
                        <div className="h-3 w-20 bg-slate-100 dark:bg-slate-800/60 rounded ml-auto mt-1.5" />
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="h-3.5 w-24 bg-slate-200 dark:bg-slate-800 rounded" />
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="h-3.5 w-24 bg-slate-200 dark:bg-slate-800 rounded" />
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="h-6 w-28 bg-slate-200 dark:bg-slate-800 rounded ml-auto" />
                      </td>
                    </tr>
                  ))}
                </>
              )}

              {visibleShipments.map(({ item, derived }) => {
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

                const senderPhone = item.senderPhoneWaybill || item.senderInfoWaybill || '—';
                const recipientPhone = item.recipientPhoneWaybill || item.saleCustomerPhone || '—';
                const recipientName = item.recipientNameWaybill || item.saleCustomerName || '';
                const reasonLabel = getCourierAttentionReasonLabel(derived, locale);

                const isFailedOrReturned =
                  item.saleDeliveryStatus === 'FAILED' ||
                  item.saleDeliveryStatus === 'RETURNED' ||
                  derived.status === 'FAILED_RETURNED';
                const isDelivered =
                  !isFailedOrReturned &&
                  (item.saleDeliveryStatus === 'DELIVERED' ||
                    item.saleDeliveryStatus === 'COLLECTED' ||
                    derived.status === 'DELIVERED_AWAITING_PAYOUT' ||
                    derived.status === 'RECEIVED' ||
                    derived.status === 'PAID');
                const isInTransit =
                  !isFailedOrReturned &&
                  !isDelivered &&
                  (item.saleDeliveryStatus === 'IN_TRANSIT' || derived.status === 'IN_TRANSIT');

                const isSettledPaid =
                  derived.status === 'PAID' || item.reconciliationStatus === 'SETTLED';
                const isReceivedViaCourier =
                  !isSettledPaid &&
                  (derived.status === 'RECEIVED' ||
                    item.saleDeliveryStatus === 'COLLECTED' ||
                    Boolean(item.receivedAt));
                const isPaid = isSettledPaid || isReceivedViaCourier;
                const hasPaymentAttention =
                  !isPaid &&
                  (item.reconciliationStatus === 'VARIANCE_FLAGGED' ||
                    item.reconciliationStatus === 'DISPUTED' ||
                    derived.status === 'NEEDS_ATTENTION');

                const canMarkDelivered =
                  canManageWaybills &&
                  Boolean(item.saleId) &&
                  item.saleDeliveryStatus !== 'DELIVERED' &&
                  isAllowedCodStatusTransition(
                    item.saleStatus ?? '',
                    item.saleDeliveryStatus ?? null,
                    'DELIVERED',
                  );

                const hasActiveWaybill = Boolean(item.id) && item.reviewStatus !== 'REJECTED';
                const canSettleDirectly =
                  !hasActiveWaybill &&
                  Boolean(onCollectCod) &&
                  Boolean(item.saleId) &&
                  item.saleStatus === 'COD' &&
                  item.saleDeliveryStatus !== 'FAILED' &&
                  item.saleDeliveryStatus !== 'RETURNED' &&
                  item.saleDeliveryStatus !== 'COLLECTED' &&
                  !item.payoutBatchId &&
                  item.reconciliationStatus !== 'SETTLED' &&
                  (item.saleOutstandingUsd === null ||
                    item.saleOutstandingUsd === undefined ||
                    Number(item.saleOutstandingUsd) > 0.005);

                const canResolveVariance =
                  (canApproveVariance || isAdmin) &&
                  (item.reconciliationStatus === 'VARIANCE_FLAGGED' ||
                    item.reconciliationStatus === 'DISPUTED');

                const paidDateText =
                  item.payoutDate ||
                  (item.saleAmountCollectedAt ? item.saleAmountCollectedAt.slice(0, 10) : null);

                return (
                  <tr
                    key={item.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="px-4 py-3 align-top">
                      <div className="flex items-center gap-1.5 text-slate-900 dark:text-slate-100 font-medium">
                        <span className="font-mono">
                          {item.invoiceNumber ||
                            (locale === 'km' ? 'មិនទាន់ភ្ជាប់វិក្កយបត្រ' : 'Unlinked')}
                        </span>
                        <span aria-hidden="true" className="text-slate-400">
                          ·
                        </span>
                        <span className="font-mono font-semibold">{item.awbNumber}</span>
                        {item.tripleCheckPassed && (
                          <CheckCircle2
                            className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                            aria-label="Triple-Check Verified"
                          />
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span>{item.shipDate}</span>
                        {item.providerCode && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.providerCode}</span>
                          </>
                        )}
                        {item.waybillSortingCode && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">
                              {locale === 'km' ? 'ប័ណ្ណ' : 'Bill'} {item.waybillSortingCode}
                            </span>
                          </>
                        )}
                        {item.source === 'AI' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-indigo-700 dark:text-indigo-300">
                              {locale === 'km' ? 'ស្វ័យប្រវត្តិ' : 'AI'}
                              {item.aiConfidence != null
                                ? ` ${Math.round(item.aiConfidence * 100)}%`
                                : ''}
                            </span>
                          </>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top whitespace-nowrap">
                      <div className="text-slate-800 dark:text-slate-200">
                        <span className="text-slate-500 dark:text-slate-400">
                          {locale === 'km' ? 'ផ្ញើ' : 'From'}:{' '}
                        </span>
                        <span className="font-mono">{senderPhone}</span>
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                        <span className="text-slate-500 dark:text-slate-400">
                          {locale === 'km' ? 'ទទួល' : 'To'}:{' '}
                        </span>
                        <span className="font-mono">{recipientPhone}</span>
                        {recipientName && (
                          <span className="text-slate-500 dark:text-slate-400">
                            {' '}
                            · {recipientName}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {Math.round(item.codAmountKhr).toLocaleString()}{' '}
                        {locale === 'km' ? 'រៀល' : 'Riels'}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {locale === 'km' ? 'សេវាដឹក' : 'Fee'}{' '}
                        {Math.round(item.deliveryFeeKhr).toLocaleString()}៛ ·{' '}
                        {locale === 'km' ? 'សុទ្ធ' : 'Net'}{' '}
                        {Math.round(effectiveNet).toLocaleString()}៛
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top whitespace-nowrap">
                      {isFailedOrReturned ? (
                        <div className="inline-flex items-center gap-1.5 font-medium text-red-700 dark:text-red-400">
                          <XCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>{messages.phase5.deliveryFailedReturnedLabel}</span>
                        </div>
                      ) : isDelivered ? (
                        <div className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>{messages.phase5.deliveryDeliveredLabel}</span>
                        </div>
                      ) : isInTransit ? (
                        <div className="inline-flex items-center gap-1.5 font-medium text-sky-700 dark:text-sky-400">
                          <Truck className="w-3.5 h-3.5 shrink-0" />
                          <span>{messages.phase5.deliveryInTransitLabel}</span>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 font-medium text-slate-600 dark:text-slate-400">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span>{messages.phase5.deliveryPendingLabel}</span>
                        </div>
                      )}
                      {(derived.reasonCode === 'UNLINKED_WAYBILL' ||
                        derived.reasonCode === 'SALE_VOIDED') &&
                        reasonLabel && (
                          <p
                            className="text-[11px] text-orange-700 dark:text-orange-300 mt-0.5 max-w-[200px] truncate"
                            title={reasonLabel}
                          >
                            {reasonLabel}
                          </p>
                        )}
                    </td>

                    <td className="px-4 py-3 align-top whitespace-nowrap">
                      {isPaid ? (
                        <>
                          <div
                            className={`inline-flex items-center gap-1.5 font-medium ${
                              isSettledPaid
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-teal-700 dark:text-teal-400'
                            }`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {isSettledPaid
                                ? messages.phase5.paymentPaidLabel
                                : messages.phase5.courierStatusReceivedLabel}
                            </span>
                          </div>
                          {(paidDateText || hasWriteOff) && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {paidDateText || ''}
                              {paidDateText && hasWriteOff ? ' · ' : ''}
                              {hasWriteOff
                                ? locale === 'km'
                                  ? `លុបបំណុល $${writtenOffUsd.toFixed(2)}`
                                  : `Write-off $${writtenOffUsd.toFixed(2)}`
                                : ''}
                            </p>
                          )}
                        </>
                      ) : hasPaymentAttention ? (
                        <>
                          <div className="inline-flex items-center gap-1.5 font-medium text-orange-700 dark:text-orange-400">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>{messages.phase5.paymentUnpaidLabel}</span>
                          </div>
                          <p
                            className="text-[11px] text-orange-700 dark:text-orange-300 mt-0.5 max-w-[210px] truncate"
                            title={
                              reasonLabel || item.varianceReason || getCourierDisplayLabel(derived, locale)
                            }
                          >
                            {item.varianceReason ||
                              reasonLabel ||
                              getCourierDisplayLabel(derived, locale)}
                          </p>
                        </>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span>{messages.phase5.paymentUnpaidLabel}</span>
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {canMarkDelivered && (
                          <button
                            type="button"
                            disabled={markingDeliveredId === item.id}
                            onClick={() => void handleMarkDelivered(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 text-xs font-medium text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-900/60 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>
                              {markingDeliveredId === item.id
                                ? messages.controls.checking
                                : messages.phase5.markDeliveredActionBtn}
                            </span>
                          </button>
                        )}

                        {canSettleDirectly && onCollectCod && (
                          <button
                            type="button"
                            onClick={() => onCollectCod(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-700 hover:bg-emerald-800 text-xs font-medium text-white whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Banknote className="w-3.5 h-3.5" />
                            <span>{messages.phase5.settleCodActionBtn}</span>
                          </button>
                        )}

                        {canResolveVariance && (
                          <button
                            type="button"
                            onClick={() => setVarianceTargetShipment(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <FileWarning className="w-3.5 h-3.5" />
                            <span>{messages.phase5.resolveVarianceBtn}</span>
                          </button>
                        )}

                        {canManageWaybills && (
                          <button
                            type="button"
                            onClick={() => onEditShipment(item)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>
                              {(canApproveVariance || isAdmin) &&
                              (item.reviewStatus === 'DRAFT_AI' ||
                                item.reviewStatus === 'NEEDS_RESCAN')
                                ? messages.phase5.reviewWaybillBtn
                                : locale === 'km'
                                  ? 'មើល/កែ'
                                  : 'Edit'}
                            </span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {!loading && visibleShipments.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-xs text-slate-500">
                    <div className="inline-flex flex-col items-center gap-2.5">
                      <Truck className="w-6 h-6 text-slate-400" />
                      <span>{messages.phase5.noWaybillsFound}</span>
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
                  <th className="py-1.5 pr-3">
                    {locale === 'km' ? 'លេខបាច់' : 'Batch #'}
                  </th>
                  <th className="py-1.5 pr-3">{messages.phase5.payoutDateLabel}</th>
                  <th className="py-1.5 pr-3">{messages.phase5.payoutPaymentMethodLabel}</th>
                  <th className="py-1.5 pr-3 text-right">
                    {locale === 'km' ? 'ចំនួនប័ណ្ណ' : 'Parcels'}
                  </th>
                  <th className="py-1.5 pr-3 text-right">
                    {locale === 'km' ? 'ត្រូវប្រមូល (រៀល)' : 'COD (KHR)'}
                  </th>
                  <th className="py-1.5 pr-3 text-right">
                    {locale === 'km' ? 'ថ្លៃដឹក (រៀល)' : 'Fee (KHR)'}
                  </th>
                  <th className="py-1.5 pr-3 text-right">
                    {locale === 'km' ? 'ទូទាត់សុទ្ធ (រៀល)' : 'Net Payout (KHR)'}
                  </th>
                  <th className="py-1.5 text-right">
                    {locale === 'km' ? 'សកម្មភាព' : 'Actions'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {payoutBatches.map((batch) => (
                  <tr key={batch.id}>
                    <td className="py-2 pr-3 font-mono font-semibold text-slate-800 dark:text-slate-200">
                      <span>{batch.batchNumber}</span>
                      {batch.autoSettledWithinTolerance && (
                        <span className="ml-2 text-[11px] font-sans font-medium text-teal-700 dark:text-teal-300">
                          · {locale === 'km' ? 'ក្នុងដែនកំណត់ស្វ័យប្រវត្តិ' : '±Tol Auto'}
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
                      {Math.round(batch.totalNetPayoutKhr).toLocaleString()}{' '}
                      {locale === 'km' ? 'រៀល' : 'Riels'}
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
          await loadData();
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
          await loadData();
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

      {parcelDetailModal}
    </div>
  );
}
