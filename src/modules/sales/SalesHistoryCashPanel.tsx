import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Check,
  CheckCircle2,
  Eye,
  FileText,
  PackageCheck,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
  Truck,
  Wallet,
  X,
} from 'lucide-react';
import {
  ActionConfirmDialog,
  type ConfirmActionSpec,
} from '@/src/components/common/ActionConfirmDialog';
import { Phase5SchemaNotice, usePhase5SchemaReady } from '@/src/components/common/Phase5SchemaNotice';
import { ThermalReceiptContent } from '@/src/components/common/ThermalReceiptContent';
import { useI18n } from '@/src/i18n';
import { apiFetch, subscribeNetworkRetryStatus } from '@/src/lib/api/client';
import { formatMoney, roundKhr, roundUsd } from '@/src/lib/utils/currency';
import {
  deriveCourierDisplayStatus,
  getCourierAttentionReasonLabel,
  getCourierDisplayLabel,
  getInTransitActionAvailability,
} from '@/src/lib/utils/courierDisplayStatus';
import {
  hasNoWaybillYetBadge,
  isAllowedCodStatusTransition,
} from '@/src/lib/utils/posTerminal';
import { useAuth } from '@/src/modules/auth/AuthContext';
import { CourierExceptionQueueTab } from '@/src/modules/sales/CourierExceptionQueueTab';
import {
  CourierTrackingTab,
  type CodConfirmNotReceivedTarget,
  type CodConfirmReceivedTarget,
} from '@/src/modules/sales/CourierTrackingTab';
import {
  WaybillAttachModal,
  type WaybillSaleSummary,
} from '@/src/modules/sales/WaybillAttachModal';
import type {
  CashRegisterRecord,
  CashSessionRecord,
  CashSessionXZReport,
  CodDeliveryStatus,
  CodParcelFilterStatus,
  CourierFeeRuleRecord,
  CourierShipmentRecord,
  CurrencyCode,
  CustomerRecord,
  PaymentMethodRecord,
  PosDiscountType,
  PosPriceType,
  RoleDiscountLimitRecord,
  ShippingProviderRecord,
  SystemSettingsRecord,
  VoidApprovalThresholdRecord,
} from '@/src/types/domain';

interface SaleRow {
  id: string;
  invoice_number: string;
  status: string;
  customer_id: string | null;
  customer_name_snapshot: string;
  customer_phone_snapshot: string | null;
  customer_address_snapshot: string | null;
  recipient_fb_name_snapshot?: string | null;
  price_type: PosPriceType;
  currency_code: CurrencyCode;
  fx_rate_snapshot: number;
  subtotal_usd: number;
  discount_type: PosDiscountType;
  discount_value: number;
  discount_usd: number;
  total_usd: number;
  total_khr: number;
  paid_usd: number;
  outstanding_usd: number;
  seller_id?: string | null;
  seller_name_snapshot: string;
  notes: string | null;
  delivery_status?: CodDeliveryStatus | null;
  courier_name?: string | null;
  shipping_provider_id?: string | null;
  amount_collected_at?: string | null;
  written_off_at?: string | null;
  written_off_usd?: number;
  failed_at?: string | null;
  updated_at?: string | null;
  shipping_providers?: {
    id: string;
    code: string;
    name_en: string;
    name_km: string;
  } | null;
  archived_at?: string | null;
  archived_by?: string | null;
  created_at: string;
  sale_items?: Array<{
    id: string;
    variant_id: string;
    sku_snapshot: string;
    product_name_en_snapshot: string;
    product_name_km_snapshot: string;
    quantity_pcs: number;
    returned_qty_pcs: number;
    unit_price_usd_snapshot: number;
    line_total_usd: number;
  }>;
  sale_payments?: Array<{
    id: string;
    payment_number: string;
    payment_method: string;
    currency_code: CurrencyCode;
    amount_original: number;
    amount_usd: number;
  }>;
  active_waybill?: CourierShipmentRecord | null;
  no_waybill_yet?: boolean;
}

interface SalesReturnRow {
  id: string;
  return_number: string;
  sale_id: string;
  reason: string;
  total_refund_usd: number;
  total_debt_reduction_usd: number;
  pending_debt_reduction_usd?: number;
  inspection_status?: 'CONFIRMED' | 'PENDING_INSPECTION';
  inspected_condition?: 'AVAILABLE' | 'DAMAGED' | null;
  created_at: string;
  sales?: { invoice_number?: string } | null;
  customers?: { customer_code?: string; name_en?: string; name_km?: string } | null;
  sales_return_items?: Array<{
    id: string;
    stock_condition: 'AVAILABLE' | 'DAMAGED' | 'RETURN_PENDING';
    quantity_pcs: number;
    refund_usd: number;
    debt_reduction_usd: number;
  }>;
}

interface SaleVoidRequestRow {
  id: string;
  void_number: string;
  sale_id: string;
  reason: string;
  sale_total_usd: number;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  requires_admin_approval: boolean;
  requested_by: string;
  created_at: string;
  sales?: { invoice_number?: string; total_usd?: number; status?: string } | null;
}

type HistorySubTab =
  | 'invoices'
  | 'returnsAndVoids'
  | 'cashSessions'
  | 'posSettings'
  | 'courierTracking'
  | 'courierExceptions';
type InvoiceStatusFilter =
  | 'ALL'
  | 'PARTIAL_PAID'
  | 'UNPAID'
  | 'VOIDED'
  | 'ARCHIVED';

export interface SalesHistoryInitialView {
  subTab?: HistorySubTab;
  invoiceFilter?: InvoiceStatusFilter;
  codParcelFilter?: CodParcelFilterStatus;
  nonce?: number;
}

export function SalesHistoryCashPanel({
  initialView,
}: {
  initialView?: SalesHistoryInitialView | null;
}) {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const schemaReady = usePhase5SchemaReady();

  const [subTab, setSubTab] = useState<HistorySubTab>(initialView?.subTab ?? 'invoices');
  const [invoiceFilter, setInvoiceFilter] = useState<InvoiceStatusFilter>(
    initialView?.invoiceFilter ?? 'ALL',
  );
  const [codParcelFilter, setCodParcelFilter] = useState<CodParcelFilterStatus | undefined>(
    initialView?.codParcelFilter,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [sales, setSales] = useState<SaleRow[]>([]);
  const [returns, setReturns] = useState<SalesReturnRow[]>([]);
  const [voidRequests, setVoidRequests] = useState<SaleVoidRequestRow[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [couriers, setCouriers] = useState<ShippingProviderRecord[]>([]);
  const [feeRules, setFeeRules] = useState<CourierFeeRuleRecord[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodRecord[]>([]);
  const [registers, setRegisters] = useState<CashRegisterRecord[]>([]);
  const [sessions, setSessions] = useState<CashSessionRecord[]>([]);
  const [discountLimits, setDiscountLimits] = useState<RoleDiscountLimitRecord[]>([]);
  const [voidThresholds, setVoidThresholds] = useState<VoidApprovalThresholdRecord[]>([]);

  // Modals
  const [previewSale, setPreviewSale] = useState<SaleRow | null>(null);
  const [sysSettings, setSysSettings] = useState<SystemSettingsRecord | null>(null);
  const [receiptWidthMm, setReceiptWidthMm] = useState<58 | 80>(80);

  // Non-financial Edit Modal
  const [editSale, setEditSale] = useState<SaleRow | null>(null);
  const [editCustomerId, setEditCustomerId] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editFbName, setEditFbName] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editNotes, setEditNotes] = useState('');

  // Sales Return Modal
  const [returnSale, setReturnSale] = useState<SaleRow | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [returnCashSessionId, setReturnCashSessionId] = useState('');
  const [returnDrafts, setReturnDrafts] = useState<
    Record<
      string,
      {
        include: boolean;
        quantityPcs: string;
        stockCondition: 'AVAILABLE' | 'DAMAGED';
        refundUsd: string;
        debtReductionUsd: string;
      }
    >
  >({});

  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

  // COD Delivery Tracking Modal
  const [codStatusTarget, setCodStatusTarget] = useState<SaleRow | null>(null);
  const [codNextDeliveryStatus, setCodNextDeliveryStatus] =
    useState<Exclude<CodDeliveryStatus, 'COLLECTED'>>('IN_TRANSIT');
  const [codShippingProviderId, setCodShippingProviderId] = useState('');
  const [codCourierName, setCodCourierName] = useState('');
  const [codPhone, setCodPhone] = useState('');
  const [codAddress, setCodAddress] = useState('');
  const [codStatusNotes, setCodStatusNotes] = useState('');
  const [codSubmitting, setCodSubmitting] = useState(false);
  const [quickDeliveryUpdatingId, setQuickDeliveryUpdatingId] = useState<string | null>(null);

  // COD Payment Collection Modal
  type CodCollectTarget = Pick<
    SaleRow,
    'id' | 'invoice_number' | 'fx_rate_snapshot' | 'outstanding_usd'
  >;
  const [codCollectTarget, setCodCollectTarget] = useState<CodCollectTarget | null>(null);
  const [codCollectIdempotencyKey, setCodCollectIdempotencyKey] = useState('');
  const [codCollectMethodId, setCodCollectMethodId] = useState('');
  const [codCollectCurrency, setCodCollectCurrency] = useState<CurrencyCode>('USD');
  const [codCollectAmount, setCodCollectAmount] = useState('0');
  const [codCollectCashSessionId, setCodCollectCashSessionId] = useState('');
  const [codCollectRef, setCodCollectRef] = useState('');
  const [codCollectNotes, setCodCollectNotes] = useState('');
  const [codCollecting, setCodCollecting] = useState(false);

  // COD Parcel Confirmation (Recipient Received / Not Received)
  const [codNotReceivedTarget, setCodNotReceivedTarget] =
    useState<CodConfirmNotReceivedTarget | null>(null);
  const [codNotReceivedOutcome, setCodNotReceivedOutcome] = useState<'FAILED' | 'RETURNED'>(
    'FAILED',
  );
  const [codNotReceivedReason, setCodNotReceivedReason] = useState('');
  const [codNotReceivedSubmitting, setCodNotReceivedSubmitting] = useState(false);

  // COD Return Warehouse Inspection Modal
  const [codConfirmTarget, setCodConfirmTarget] = useState<SaleRow | null>(null);
  const [codConfirmCondition, setCodConfirmCondition] = useState<'AVAILABLE' | 'DAMAGED'>('AVAILABLE');
  const [codConfirmNotes, setCodConfirmNotes] = useState('');
  const [codConfirming, setCodConfirming] = useState(false);

  // Courier Waybill Modal
  const [waybillModalOpen, setWaybillModalOpen] = useState(false);
  const [waybillTargetSale, setWaybillTargetSale] = useState<WaybillSaleSummary | null>(null);
  const [waybillTargetShipment, setWaybillTargetShipment] =
    useState<CourierShipmentRecord | null>(null);
  const [courierRefreshSignal, setCourierRefreshSignal] = useState(0);

  // Cash Session Open / Close / Review / Register
  const [showOpenSession, setShowOpenSession] = useState(false);
  const [openRegisterId, setOpenRegisterId] = useState('');
  const [openUsd, setOpenUsd] = useState('100');
  const [openKhr, setOpenKhr] = useState('400000');

  const [closeTargetSession, setCloseTargetSession] = useState<CashSessionRecord | null>(null);
  const [actualUsd, setActualUsd] = useState('0');
  const [actualKhr, setActualKhr] = useState('0');
  const [closingNotes, setClosingNotes] = useState('');

  const [reviewTargetSession, setReviewTargetSession] = useState<CashSessionRecord | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');

  const [showNewReg, setShowNewReg] = useState(false);
  const [regCode, setRegCode] = useState('');
  const [regNameEn, setRegNameEn] = useState('');
  const [regNameKm, setRegNameKm] = useState('');

  // Cash Session X/Z Report Modal
  const [xzReport, setXzReport] = useState<CashSessionXZReport | null>(null);
  const [xzLoading, setXzLoading] = useState(false);
  const [xzPaperMode, setXzPaperMode] = useState<'thermal' | 'a4'>('thermal');

  // Threshold form
  const [threshType, setThreshType] = useState<'SALE_VOID' | 'SALES_RETURN'>('SALE_VOID');
  const [threshRoleId, setThreshRoleId] = useState('');
  const [threshAutoMax, setThreshAutoMax] = useState('10');
  const [threshAdminAbove, setThreshAdminAbove] = useState('50');

  const canVoid = hasPermission('sales.void');
  const canManageSettings = hasPermission('settings.manage');
  const canManageWaybills = hasPermission('cod.waybill.manage');
  const canConfirmCodReceived = hasPermission('cod.received.confirm');
  const canApproveVariance =
    hasPermission('cod.variance.approve') || hasPermission('settings.manage');
  const canExportReports = hasPermission('reports.export');
  const canInspectCodReturns =
    hasPermission('inventory.adjust') || hasPermission('inventory.approve');
  const isAdminProfile = profile?.roleKey === 'admin';
  const codRequireWaybill = sysSettings?.codRequireWaybillBeforeDispatch ?? true;
  const payoutReconciliationEnabled =
    sysSettings?.courierPayoutReconciliationEnabled ?? false;

  const [networkRetrying, setNetworkRetrying] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false,
  );

  useEffect(() => {
    const unsub = subscribeNetworkRetryStatus(setNetworkRetrying);
    const onOffline = () => setBrowserOffline(true);
    const onOnline = () => setBrowserOffline(false);
    if (typeof window !== 'undefined') {
      window.addEventListener('offline', onOffline);
      window.addEventListener('online', onOnline);
    }
    return () => {
      unsub();
      if (typeof window !== 'undefined') {
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('online', onOnline);
      }
    };
  }, []);

  useEffect(() => {
    if (!initialView) return;
    if (initialView.subTab) setSubTab(initialView.subTab);
    if (initialView.invoiceFilter) setInvoiceFilter(initialView.invoiceFilter);
    setCodParcelFilter(initialView.codParcelFilter);
  }, [initialView?.nonce, initialView]);

  const loadAll = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('saleCategory', 'INSTANT');
      if (search.trim()) params.set('search', search.trim());
      if (invoiceFilter === 'ARCHIVED') {
        params.set('archivedOnly', 'true');
      } else if (invoiceFilter !== 'ALL') {
        params.set('status', invoiceFilter);
      }
      const qs = params.toString() ? `?${params.toString()}` : '';
      const [
        salesRes,
        retRes,
        voidRes,
        custRes,
        regRes,
        sessRes,
        limRes,
        threshRes,
        sysRes,
        courierRes,
        methodRes,
        feeRuleRes,
      ] = await Promise.all([
        apiFetch<{
          ok: true;
          sales: SaleRow[];
        }>(`/api/sales${qs}`, {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; returns: SalesReturnRow[] }>('/api/sales-returns', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; voidRequests: SaleVoidRequestRow[] }>('/api/sale-voids', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; customers: CustomerRecord[] }>('/api/customers?pageSize=100', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; registers: CashRegisterRecord[] }>('/api/cash-registers', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; sessions: CashSessionRecord[] }>('/api/cash-sessions', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; limits: RoleDiscountLimitRecord[] }>('/api/pos/discount-limits', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; thresholds: VoidApprovalThresholdRecord[] }>('/api/pos/void-thresholds', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; settings: SystemSettingsRecord }>('/api/settings/system', {
          accessToken,
          locale,
        }).catch(() => null),
        apiFetch<{ ok: true; couriers: ShippingProviderRecord[] }>('/api/sales/couriers', {
          accessToken,
          locale,
        }).catch(() => null),
        apiFetch<{ ok: true; paymentMethods: PaymentMethodRecord[] }>('/api/payment-methods', {
          accessToken,
          locale,
        }).catch(() => null),
        apiFetch<{ ok: true; feeRules: CourierFeeRuleRecord[] }>('/api/shipments/fee-rules', {
          accessToken,
          locale,
        }).catch(() => null),
      ]);

      setSales(salesRes.sales);
      setReturns(retRes.returns);
      setVoidRequests(voidRes.voidRequests);
      setCustomers(custRes.customers.filter((c) => c.isActive));
      setRegisters(regRes.registers);
      setSessions(sessRes.sessions);
      setDiscountLimits(limRes.limits);
      setVoidThresholds(threshRes.thresholds);
      if (courierRes?.couriers) {
        setCouriers(courierRes.couriers.filter((c) => c.isActive));
      }
      if (methodRes?.paymentMethods) {
        setPaymentMethods(methodRes.paymentMethods.filter((m) => m.isActive));
      }
      if (feeRuleRes?.feeRules) {
        setFeeRules(feeRuleRes.feeRules);
      }
      if (sysRes?.settings) {
        setSysSettings(sysRes.settings);
        setReceiptWidthMm(sysRes.settings.receiptPaperWidthMm === 58 ? 58 : 80);
      }

      if (regRes.registers.length > 0 && !openRegisterId) {
        setOpenRegisterId(regRes.registers[0]?.id ?? '');
      }
      const openSess = sessRes.sessions.find(
        (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
      );
      if (openSess && !returnCashSessionId) {
        setReturnCashSessionId(openSess.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    invoiceFilter,
    locale,
    messages.errors.INTERNAL_ERROR,
    openRegisterId,
    profile?.id,
    returnCashSessionId,
    search,
  ]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const fetchSaleById = useCallback(
    async (saleId: string): Promise<SaleRow | null> => {
      const existing = sales.find((s) => s.id === saleId);
      if (existing) return existing;
      if (!accessToken) return null;
      try {
        const res = await apiFetch<{ ok: true; sale: SaleRow }>(`/api/sales/${saleId}`, {
          accessToken,
          locale,
        });
        return res.sale;
      } catch (err) {
        setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
        return null;
      }
    },
    [accessToken, locale, messages.errors.INTERNAL_ERROR, sales],
  );

  const openNonFinancialEdit = (sale: SaleRow) => {
    setEditSale(sale);
    setEditCustomerId(sale.customer_id ?? '');
    setEditPhone(sale.customer_phone_snapshot ?? '');
    setEditFbName(sale.recipient_fb_name_snapshot ?? '');
    setEditAddress(sale.customer_address_snapshot ?? '');
    setEditNotes(sale.notes ?? '');
  };

  const openSalePreviewById = async (saleId: string) => {
    const sale = await fetchSaleById(saleId);
    if (sale) setPreviewSale(sale);
  };

  const openNonFinancialEditById = async (saleId: string) => {
    const sale = await fetchSaleById(saleId);
    if (sale) openNonFinancialEdit(sale);
  };

  const handleOpenXZReport = async (sessionId: string) => {
    if (!accessToken) return;
    setXzLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: true; report: CashSessionXZReport }>(
        `/api/cash-sessions/${sessionId}/xz-report`,
        { accessToken, locale },
      );
      setXzReport(res.report);
      setReceiptWidthMm(res.report.store.paperWidthMm);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setXzLoading(false);
    }
  };

  const handleSaveNonFinancial = (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !editSale) return;

    const currentCustomerId = editSale.customer_id ?? '';
    const nextCustomerId = editCustomerId || '';
    const customerChanged = currentCustomerId !== nextCustomerId;
    const nextCustomerObj = customers.find((c) => c.id === nextCustomerId) ?? null;
    const targetCustomerLabel = nextCustomerObj
      ? locale === 'km'
        ? nextCustomerObj.nameKm
        : nextCustomerObj.nameEn
      : locale === 'km'
        ? 'អតិថិជនទូទៅ'
        : 'Walk-in Customer';

    const impactNotes: string[] = [];
    if (customerChanged) {
      if (Number(editSale.outstanding_usd) > 0) {
        impactNotes.push(
          locale === 'km'
            ? `បំណុលនៅសល់ ${formatMoney(Number(editSale.outstanding_usd), 'USD')} នឹងត្រូវផ្ទេរទៅ "${targetCustomerLabel}" ក្នុងកំណត់ត្រាបំណុលអតិថិជន។`
            : `Outstanding receivable ${formatMoney(Number(editSale.outstanding_usd), 'USD')} will be reallocated to "${targetCustomerLabel}".`,
        );
      } else {
        impactNotes.push(
          locale === 'km'
            ? `អតិថិជននៅលើវិក្កយបត្រនឹងត្រូវប្តូរទៅ "${targetCustomerLabel}"។`
            : `Invoice customer assignment will change to "${targetCustomerLabel}".`,
        );
      }
    }
    impactNotes.push(
      locale === 'km'
        ? 'តម្លៃសរុប បញ្ចុះតម្លៃ និងមុខទំនិញមិនត្រូវបានកែប្រែឡើយ ដើម្បីរក្សាសុវត្ថិភាពគណនេយ្យ។'
        : 'Invoice totals, discounts, and line items remain locked for accounting integrity.',
    );

    setConfirmRequest({
      severity: customerChanged && Number(editSale.outstanding_usd) > 0 ? 'warning' : 'info',
      title:
        locale === 'km'
          ? 'បញ្ជាក់ការកែប្រែព័ត៌មានវិក្កយបត្រ'
          : 'Confirm Invoice Information Update',
      targetLabel: editSale.invoice_number,
      targetMeta: formatMoney(Number(editSale.total_usd), 'USD'),
      description:
        locale === 'km'
          ? 'តើអ្នកពិតជាចង់រក្សាទុកការកែប្រែព័ត៌មានអតិថិជន និងការដឹកជញ្ជូនសម្រាប់វិក្កយបត្រនេះមែនទេ?'
          : 'Save these customer and delivery updates on this sales invoice?',
      impactNotes,
      confirmLabel: messages.controls.save,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/sales/${editSale.id}/nonfinancial`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            customerId: editCustomerId || null,
            customerPhone: editPhone.trim(),
            recipientFbName: editFbName.trim(),
            customerAddress: editAddress.trim(),
            notes: editNotes.trim(),
          },
        });
        setEditSale(null);
        setNotice(
          locale === 'km'
            ? 'បានកែប្រែព័ត៌មានវិក្កយបត្ររួចរាល់'
            : 'Invoice information updated',
        );
        setCourierRefreshSignal((n) => n + 1);
        await loadAll();
      },
    });
  };

  const openReturnModal = (sale: SaleRow) => {
    const drafts: typeof returnDrafts = {};
    for (const item of sale.sale_items ?? []) {
      const rem = Math.max(0, item.quantity_pcs - item.returned_qty_pcs);
      if (rem > 0) {
        drafts[item.id] = {
          include: true,
          quantityPcs: '1',
          stockCondition: 'AVAILABLE',
          refundUsd: String(Number(item.unit_price_usd_snapshot)),
          debtReductionUsd: '0',
        };
      }
    }
    setReturnDrafts(drafts);
    setReturnReason('');
    setReturnSale(sale);
  };

  const openCodRestockModal = (sale: SaleRow) => {
    const drafts: typeof returnDrafts = {};
    let remainingDebtUsd = Math.max(0, roundUsd(Number(sale.outstanding_usd ?? 0)));
    const eligibleItems = (sale.sale_items ?? []).filter(
      (item) => item.quantity_pcs - item.returned_qty_pcs > 0,
    );

    eligibleItems.forEach((item, index) => {
      const rem = Math.max(0, item.quantity_pcs - item.returned_qty_pcs);
      const maxLineUsd = roundUsd(rem * Number(item.unit_price_usd_snapshot));
      const isLast = index === eligibleItems.length - 1;
      const lineDebtReduction =
        remainingDebtUsd > 0
          ? isLast
            ? Math.min(remainingDebtUsd, maxLineUsd)
            : Math.min(remainingDebtUsd, maxLineUsd)
          : 0;
      remainingDebtUsd = Math.max(0, roundUsd(remainingDebtUsd - lineDebtReduction));

      drafts[item.id] = {
        include: true,
        quantityPcs: String(rem),
        stockCondition: 'AVAILABLE',
        refundUsd: '0',
        debtReductionUsd: String(lineDebtReduction),
      };
    });

    setReturnDrafts(drafts);
    setReturnReason(
      locale === 'km'
        ? 'ការដឹកជញ្ជូនបរាជ័យ ឬអតិថិជនបដិសេធមិនទទួល'
        : 'COD delivery failed / refused by customer',
    );
    setReturnSale(sale);
  };

  const openCodStatusModal = (
    sale: SaleRow,
    preferredNext?: Exclude<CodDeliveryStatus, 'COLLECTED'>,
  ) => {
    setCodStatusTarget(sale);
    setCodNextDeliveryStatus(
      preferredNext ??
        (sale.delivery_status && sale.delivery_status !== 'COLLECTED'
          ? sale.delivery_status
          : 'IN_TRANSIT'),
    );
    setCodShippingProviderId(sale.shipping_provider_id ?? '');
    setCodCourierName(sale.courier_name ?? '');
    setCodPhone(sale.customer_phone_snapshot ?? '');
    setCodAddress(sale.customer_address_snapshot ?? '');
    setCodStatusNotes(sale.notes ?? '');
  };

  const requestQuickDeliveryTransition = (
    sale: SaleRow,
    nextStatus: 'DELIVERED',
  ) => {
    if (!accessToken) return;
    if (!isAllowedCodStatusTransition(sale.status, sale.delivery_status, nextStatus)) return;
    setConfirmRequest({
      severity: 'info',
      title:
        locale === 'km'
          ? 'បញ្ជាក់ថាបានដឹកជញ្ជូនដល់ភ្ញៀវ'
          : 'Confirm COD Delivery Completed',
      targetLabel: sale.invoice_number,
      targetMeta: `${formatMoney(Number(sale.outstanding_usd), 'USD')} · ${sale.customer_name_snapshot}`,
      description:
        locale === 'km'
          ? 'តើអ្នកប្រាកដថាអ្នកដឹកជញ្ជូនបានប្រគល់ទំនិញដល់អតិថិជនរួចរាល់ហើយមែនទេ?'
          : 'Confirm that this COD parcel has been delivered to the customer?',
      impactNotes: [
        locale === 'km'
          ? 'ស្ថានភាពដឹកជញ្ជូននឹងប្តូរទៅជាបានដឹកដល់ ប៉ុន្តែបំណុលទូទាត់ពេលដឹកដល់នៅរង់ចាំការទូទាត់ពីអ្នកដឹកជញ្ជូន។'
          : 'Delivery status changes to DELIVERED; COD receivable stays open until payout collection.',
      ],
      confirmLabel: messages.phase5.codDeliveredBtn,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        setQuickDeliveryUpdatingId(sale.id);
        try {
          await apiFetch<{ ok: true }>(`/api/sales/${sale.id}/cod-status`, {
            method: 'PATCH',
            accessToken,
            locale,
            body: {
              deliveryStatus: nextStatus,
              shippingProviderId: sale.shipping_provider_id || null,
              courierName: sale.courier_name ?? '',
              recipientPhone: sale.customer_phone_snapshot ?? '',
              recipientAddress: sale.customer_address_snapshot ?? '',
              notes: sale.notes ?? '',
            },
          });
          setNotice(
            locale === 'km'
              ? 'បានបញ្ជាក់ស្ថានភាពដឹកជញ្ជូន៖ បានដឹកដល់'
              : 'Delivery status updated to Delivered',
          );
          await loadAll();
        } finally {
          setQuickDeliveryUpdatingId(null);
        }
      },
    });
  };

  const handleUpdateCodStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !codStatusTarget) return;
    setError(null);
    setNotice(null);
    setCodSubmitting(true);
    try {
      const res = await apiFetch<{ ok: true; autoRestockReturnId?: string | null }>(
        `/api/sales/${codStatusTarget.id}/cod-status`,
        {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            deliveryStatus: codNextDeliveryStatus,
            shippingProviderId: codShippingProviderId || null,
            courierName: codCourierName.trim(),
            recipientPhone: codPhone.trim(),
            recipientAddress: codAddress.trim(),
            notes: codStatusNotes.trim(),
          },
        },
      );
      setCodStatusTarget(null);
      setNotice(
        res.autoRestockReturnId
          ? locale === 'km'
            ? 'បានបញ្ជាក់ការត្រឡប់ទំនិញ និងដាក់ទំនិញក្នុងស្ថានភាពរង់ចាំត្រួតពិនិត្យឃ្លាំង។ បំណុលនឹងត្រូវលុបបន្ទាប់ពីឃ្លាំងបញ្ជាក់ទទួល។'
            : 'COD marked RETURNED and placed into pending warehouse inspection (RETURN_PENDING). Receivable clears after warehouse confirmation.'
          : locale === 'km'
            ? 'បានធ្វើបច្ចុប្បន្នភាពស្ថានភាពដឹកជញ្ជូនរួចរាល់'
            : 'COD delivery tracking updated',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setCodSubmitting(false);
    }
  };

  const handleConfirmCodReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !codConfirmTarget) return;
    setError(null);
    setNotice(null);
    setCodConfirming(true);
    try {
      await apiFetch(`/api/sales/${codConfirmTarget.id}/cod-return/confirm`, {
        method: 'POST',
        accessToken,
        locale,
        body: {
          targetCondition: codConfirmCondition,
          notes: codConfirmNotes.trim(),
        },
      });
      setCodConfirmTarget(null);
      setCodConfirmNotes('');
      setNotice(
        locale === 'km'
          ? `បានបញ្ជាក់ទទួលទំនិញត្រឡប់ (${codConfirmCondition === 'AVAILABLE' ? 'ស្តុកលក់បាន' : 'ខូចខាត'}) និងសម្អាតបំណុលរួចរាល់។`
          : `COD return inspection confirmed (${codConfirmCondition}) and receivable cleared.`,
      );
      setCourierRefreshSignal((n) => n + 1);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setCodConfirming(false);
    }
  };

  const openCodCollectModal = (sale: CodCollectTarget) => {
    const preferredMethod =
      paymentMethods.find((m) => m.code === 'CASH') ?? paymentMethods[0] ?? null;
    const myOpenSess = sessions.find(
      (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
    );
    const key =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `cod-col-${crypto.randomUUID()}`
        : `cod-col-${Date.now()}`;

    setCodCollectTarget(sale);
    setCodCollectIdempotencyKey(key);
    setCodCollectMethodId(preferredMethod?.id ?? '');
    setCodCollectCurrency('USD');
    setCodCollectAmount(String(roundUsd(Number(sale.outstanding_usd ?? 0))));
    setCodCollectCashSessionId(myOpenSess?.id ?? '');
    setCodCollectRef('');
    setCodCollectNotes('');
  };

  const openCodCollectFromShipment = (shipment: CourierShipmentRecord) => {
    if (!shipment.saleId) return;
    const matchedSale = sales.find((s) => s.id === shipment.saleId) ?? null;
    if (matchedSale) {
      openCodCollectModal(matchedSale);
      return;
    }
    const fx =
      Number(
        shipment.saleFxRateSnapshot ||
          shipment.retailproFxRateSnapshot ||
          shipment.courierFxRate ||
          4100,
      ) || 4100;
    const outstandingUsd =
      shipment.saleOutstandingUsd !== null && shipment.saleOutstandingUsd !== undefined
        ? roundUsd(Number(shipment.saleOutstandingUsd))
        : roundUsd(Number(shipment.codAmountKhr ?? 0) / fx);
    openCodCollectModal({
      id: shipment.saleId,
      invoice_number: shipment.invoiceNumber || shipment.awbNumber,
      fx_rate_snapshot: fx,
      outstanding_usd: outstandingUsd,
    });
  };

  const handleCollectCod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !codCollectTarget) return;
    setError(null);
    setNotice(null);
    const chosenMethod = paymentMethods.find((m) => m.id === codCollectMethodId);
    if (!chosenMethod) {
      setError(
        locale === 'km'
          ? 'សូមជ្រើសរើសវិធីសាស្ត្រទូទាត់'
          : 'Please select an active payment method.',
      );
      return;
    }
    if (chosenMethod.affectsCashSession && !codCollectCashSessionId) {
      setError(
        locale === 'km'
          ? 'តម្រូវឱ្យជ្រើសវគ្គសាច់ប្រាក់ដែលកំពុងបើករបស់អ្នក សម្រាប់ការទូទាត់ជាសាច់ប្រាក់'
          : 'Select your open cash session when collecting physical cash.',
      );
      return;
    }

    // Preserve codCollectIdempotencyKey on failure so retries reuse the same key safely
    setCodCollecting(true);
    try {
      const res = await apiFetch<{ ok: true; paymentNumber: string }>(
        `/api/sales/${codCollectTarget.id}/cod-collect`,
        {
          method: 'POST',
          accessToken,
          locale,
          body: {
            idempotencyKey: codCollectIdempotencyKey,
            paymentMethodId: codCollectMethodId,
            currencyCode: codCollectCurrency,
            amountOriginal: Number(codCollectAmount),
            cashSessionId: chosenMethod.affectsCashSession ? codCollectCashSessionId : null,
            referenceNo: codCollectRef.trim(),
            notes: codCollectNotes.trim(),
          },
        },
      );
      setCodCollectTarget(null);
      setNotice(
        locale === 'km'
          ? `បានប្រមូលប្រាក់ទូទាត់ពេលដឹកដល់ និងកត់ត្រាការទូទាត់ ${res.paymentNumber} រួចរាល់`
          : `COD payment ${res.paymentNumber} collected and posted`,
      );
      setCourierRefreshSignal((n) => n + 1);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setCodCollecting(false);
    }
  };

  const requestCodRecipientReceived = (target: CodConfirmReceivedTarget) => {
    if (!accessToken || !canConfirmCodReceived) return;
    const needsWaybillOverride = !target.hasWaybill && codRequireWaybill;
    const idempotencyKey =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `cod-rcv-${crypto.randomUUID()}`
        : `cod-rcv-${Date.now()}`;

    setConfirmRequest({
      severity: needsWaybillOverride ? 'warning' : 'info',
      title: messages.phase5.codConfirmReceivedTitle,
      targetLabel: target.invoiceNumber,
      targetMeta: `${formatMoney(target.outstandingUsd, 'USD')} · ${roundKhr(target.outstandingUsd * (target.fxRate || 4100)).toLocaleString()} ${locale === 'km' ? 'រៀល' : 'Riels'}`,
      description: messages.phase5.codConfirmReceivedDesc,
      impactNotes: [
        messages.phase5.codPayoutViaCourierHint,
        ...(needsWaybillOverride
          ? [
              locale === 'km'
                ? 'កញ្ចប់នេះមិនទាន់មានប័ណ្ណដឹកជញ្ជូនទេ។ សូមបញ្ចូលមូលហេតុអនុញ្ញាតខាងក្រោមដើម្បីបន្ត។'
                : 'No active waybill is attached yet. Enter an override reason below to confirm anyway.',
            ]
          : []),
      ],
      showReason: needsWaybillOverride,
      requireReason: needsWaybillOverride,
      minReasonLength: 3,
      reasonLabel: needsWaybillOverride ? messages.phase5.codOverrideNoWaybillLabel : undefined,
      confirmLabel: messages.phase5.codReceivedBtn,
      onConfirm: async (reason) => {
        setError(null);
        setNotice(null);
        const res = await apiFetch<{ ok: true; paymentNumber?: string | null }>(
          `/api/sales/${target.saleId}/cod-received`,
          {
            method: 'POST',
            accessToken,
            locale,
            body: {
              idempotencyKey,
              ...(needsWaybillOverride && reason.trim()
                ? { overrideNoWaybillReason: reason.trim() }
                : {}),
            },
          },
        );
        setNotice(
          locale === 'km'
            ? `បានបញ្ជាក់ «${messages.phase5.codReceivedBtn}» (${target.invoiceNumber})${res.paymentNumber ? ` · ${res.paymentNumber}` : ''}`
            : `Confirmed Recipient Received (${target.invoiceNumber})${res.paymentNumber ? ` · ${res.paymentNumber}` : ''}`,
        );
        setCourierRefreshSignal((n) => n + 1);
        await loadAll();
      },
    });
  };

  const openCodNotReceivedModal = (target: CodConfirmNotReceivedTarget) => {
    setCodNotReceivedTarget(target);
    setCodNotReceivedOutcome('FAILED');
    setCodNotReceivedReason('');
  };

  const handleSubmitCodNotReceived = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !codNotReceivedTarget) return;
    setError(null);
    setNotice(null);
    setCodNotReceivedSubmitting(true);
    try {
      const res = await apiFetch<{ ok: true; autoRestockReturnId?: string | null }>(
        `/api/sales/${codNotReceivedTarget.saleId}/cod-not-received`,
        {
          method: 'POST',
          accessToken,
          locale,
          body: {
            outcome: codNotReceivedOutcome,
            reason: codNotReceivedReason.trim(),
          },
        },
      );
      const targetInv = codNotReceivedTarget.invoiceNumber;
      setCodNotReceivedTarget(null);
      setCodNotReceivedReason('');
      setNotice(
        res.autoRestockReturnId
          ? locale === 'km'
            ? `បានកត់ត្រាការត្រឡប់វិញ (${targetInv}) និងបញ្ជូនទៅត្រួតពិនិត្យឃ្លាំងរួចរាល់`
            : `Marked Returned (${targetInv}) and queued for warehouse restock inspection`
          : locale === 'km'
            ? `បានកត់ត្រាថាដឹកជញ្ជូនបរាជ័យ (${targetInv})`
            : `Marked delivery failed (${targetInv})`,
      );
      setCourierRefreshSignal((n) => n + 1);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setCodNotReceivedSubmitting(false);
    }
  };

  const handleCreateReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !returnSale) return;
    setError(null);
    setNotice(null);

    const items = Object.entries(returnDrafts)
      .filter(([, d]) => d.include && Number(d.quantityPcs) > 0)
      .map(([saleItemId, d]) => ({
        saleItemId,
        stockCondition: d.stockCondition,
        quantityPcs: Number(d.quantityPcs),
        refundUsd: Number(d.refundUsd) || 0,
        debtReductionUsd: Number(d.debtReductionUsd) || 0,
      }));

    if (items.length === 0) {
      setError(locale === 'km' ? 'សូមជ្រើសរើសមុខទំនិញយ៉ាងហោចណាស់ ១' : 'Select at least one return item');
      return;
    }

    try {
      const res = await apiFetch<{ ok: true; returnNumber: string }>('/api/sales-returns', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          saleId: returnSale.id,
          cashSessionId: returnCashSessionId || null,
          reason: returnReason.trim(),
          items,
        },
      });
      setReturnSale(null);
      setNotice(
        locale === 'km'
          ? `បានកត់ត្រាការប្រគល់ទំនិញ ${res.returnNumber} រួចរាល់`
          : `Sales return ${res.returnNumber} confirmed`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestVoidSale = (sale: SaleRow) => {
    if (!accessToken) return;
    const itemCount = (sale.sale_items ?? []).length;
    const impactNotes: string[] = [
      locale === 'km'
        ? `ប្រព័ន្ធមិនលុបទិន្នន័យចេញពីមូលដ្ឋានទិន្នន័យទេ ប៉ុន្តែនឹងបោះបង់វិក្កយបត្រ និងស្តារស្តុក (${itemCount} មុខ) ត្រឡប់ទៅឃ្លាំងវិញ។`
        : `Posted invoices cannot be hard-deleted; Voiding restores inventory (${itemCount} line(s)) and keeps audit history.`,
    ];
    if (Number(sale.outstanding_usd) > 0.001) {
      impactNotes.push(
        locale === 'km'
          ? `បំណុលនៅសល់ ${formatMoney(Number(sale.outstanding_usd), 'USD')} នឹងត្រូវសម្អាតចេញពីកំណត់ត្រាបំណុលអតិថិជន។`
          : `Open receivable of ${formatMoney(Number(sale.outstanding_usd), 'USD')} will be reversed from customer balance.`,
      );
    }
    if (Number(sale.paid_usd) > 0.001) {
      impactNotes.push(
        locale === 'km'
          ? `វិក្កយបត្រនេះមានការបង់ប្រាក់ ${formatMoney(Number(sale.paid_usd), 'USD')} រួចហើយ — គណនេយ្យ និងសាច់ប្រាក់នឹងត្រូវបញ្ច្រាសតាមគោលការណ៍បោះបង់។`
          : `This invoice has ${formatMoney(Number(sale.paid_usd), 'USD')} in recorded payments — payment/ledger entries will be reversed per void policy.`,
      );
    }
    if (sale.active_waybill?.reconciliationStatus === 'SETTLED') {
      impactNotes.push(
        locale === 'km'
          ? 'សម្គាល់៖ បណ្ណដឹកជញ្ជូនភ្ជាប់ជាមួយវិក្កយបត្រនេះត្រូវបានទូទាត់ជុំរួចហើយ។'
          : 'Note: The linked courier shipment is already marked SETTLED in a payout batch.',
      );
    }

    setConfirmRequest({
      severity: 'danger',
      title:
        locale === 'km'
          ? 'បញ្ជាក់ការបោះបង់វិក្កយបត្រ'
          : 'Confirm Safe Delete / Void Invoice',
      targetLabel: sale.invoice_number,
      targetMeta: `${formatMoney(Number(sale.total_usd), 'USD')} · ${sale.customer_name_snapshot}`,
      description:
        locale === 'km'
          ? 'ការបោះបង់នឹងបញ្ច្រាសស្តុក និងបញ្ជីគណនេយ្យដោយសុវត្ថិភាព។ សូមបញ្ចូលមូលហេតុខាងក្រោម៖'
          : 'Voiding safely reverses inventory and accounting entries while preserving the audit trail. Enter a reason below:',
      impactNotes,
      requireReason: true,
      minReasonLength: 3,
      reasonLabel: locale === 'km' ? 'មូលហេតុនៃការបោះបង់ *' : 'Void Reason *',
      confirmLabel: locale === 'km' ? 'បញ្ជាក់បោះបង់វិក្កយបត្រ' : 'Void Invoice',
      onConfirm: async (reason) => {
        setError(null);
        setNotice(null);
        const res = await apiFetch<{
          ok: true;
          autoExecuted: boolean;
          requiresAdminApproval: boolean;
        }>(`/api/sales/${sale.id}/void-request`, {
          method: 'POST',
          accessToken,
          locale,
          body: { reason },
        });
        setNotice(
          res.autoExecuted
            ? locale === 'km'
              ? 'វិក្កយបត្រត្រូវបានបោះបង់ និងស្តារស្តុកដោយស្វ័យប្រវត្តិ'
              : 'Sale voided & stock restored automatically'
            : locale === 'km'
              ? 'សំណើបោះបង់វិក្កយបត្រត្រូវបានដាក់ជូនសម្រាប់ការអនុម័ត'
              : 'Void request submitted for approval',
        );
        setCourierRefreshSignal((n) => n + 1);
        await loadAll();
      },
    });
  };

  const requestArchiveSale = (sale: SaleRow, archive: boolean) => {
    if (!accessToken) return;
    setConfirmRequest({
      severity: archive ? 'warning' : 'info',
      title: archive ? messages.confirm.archiveTitle : messages.controls.archive,
      targetLabel: sale.invoice_number,
      targetMeta: `${formatMoney(Number(sale.total_usd), 'USD')} · ${sale.customer_name_snapshot}`,
      description: archive
        ? locale === 'km'
          ? 'វិក្កយបត្រដែលបានបោះបង់នេះនឹងត្រូវលាក់ពីតារាងប្រវត្តិប្រចាំថ្ងៃ ដោយរក្សាទុកកំណត់ត្រាសវនកម្មទាំងស្រុង។'
          : 'This VOIDED invoice will be hidden from the active history view while keeping all accounting and audit history.'
        : locale === 'km'
          ? 'ស្ដារវិក្កយបត្រដែលបានដាក់ក្នុងប័ណ្ណសារនេះឱ្យបង្ហាញក្នុងបញ្ជីឡើងវិញ។'
          : 'Restore this archived voided invoice back into the main sales history list.',
      impactNotes: archive
        ? [
            locale === 'km'
              ? 'អ្នកអាចស្វែងរក និងស្ដារឡើងវិញបានគ្រប់ពេលតាមតម្រង «ប័ណ្ណសារ»។'
              : 'Admins can view or restore this record anytime via the "Archived" filter.',
          ]
        : undefined,
      showReason: true,
      requireReason: archive,
      minReasonLength: 2,
      confirmLabel: archive
        ? locale === 'km'
          ? 'ដាក់ក្នុងប័ណ្ណសារ'
          : 'Archive Invoice'
        : locale === 'km'
          ? 'ស្ដារឡើងវិញ'
          : 'Restore Invoice',
      onConfirm: async (reason) => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/sales/${sale.id}/archive`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { archived: archive, reason },
        });
        setNotice(
          archive
            ? locale === 'km'
              ? `បានដាក់វិក្កយបត្រ ${sale.invoice_number} ក្នុងប័ណ្ណសាររួចរាល់`
              : `Archived voided invoice ${sale.invoice_number}`
            : locale === 'km'
              ? `បានស្ដារវិក្កយបត្រ ${sale.invoice_number} ឡើងវិញរួចរាល់`
              : `Restored invoice ${sale.invoice_number} from archive`,
        );
        await loadAll();
      },
    });
  };

  const requestVoidDecision = (vr: SaleVoidRequestRow, approve: boolean) => {
    if (!accessToken) return;
    setConfirmRequest({
      severity: approve ? 'warning' : 'danger',
      title: approve
        ? locale === 'km'
          ? 'អនុម័តការបោះបង់វិក្កយបត្រ'
          : 'Approve Sale Void Request'
        : locale === 'km'
          ? 'បដិសេធសំណើបោះបង់វិក្កយបត្រ'
          : 'Reject Sale Void Request',
      targetLabel: vr.void_number,
      targetMeta: `${vr.sales?.invoice_number ?? '—'} · ${formatMoney(Number(vr.sale_total_usd), 'USD')}`,
      description: approve
        ? locale === 'km'
          ? 'ការអនុម័តនឹងបោះបង់វិក្កយបត្រ ស្តារស្តុកទំនិញ និងបញ្ច្រាសប្រតិបត្តិការគណនេយ្យភ្លាមៗ។'
          : 'Approving immediately voids the sale, restores inventory, and posts ledger reversals.'
        : locale === 'km'
          ? 'ការបដិសេធនឹងស្ដារស្ថានភាពវិក្កយបត្រឱ្យដំណើរការធម្មតាវិញ។'
          : 'Rejecting restores the invoice back to its active operational status.',
      showReason: !approve,
      requireReason: !approve,
      minReasonLength: 2,
      confirmLabel: approve ? messages.phase3.approve : messages.phase3.reject,
      onConfirm: async (reason) => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/sale-voids/${vr.id}/${approve ? 'approve' : 'reject'}`, {
          method: 'POST',
          accessToken,
          locale,
          body: approve ? {} : { reason },
        });
        setNotice(
          approve
            ? locale === 'km'
              ? 'បានអនុម័តការបោះបង់វិក្កយបត្រ'
              : 'Sale void approved & executed'
            : locale === 'km'
              ? 'បានបដិសេធសំណើបោះបង់'
              : 'Sale void request rejected',
        );
        await loadAll();
      },
    });
  };

  const handleOpenSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !openRegisterId) return;
    setError(null);
    try {
      const res = await apiFetch<{ ok: true; sessionNumber: string }>('/api/cash-sessions/open', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          registerId: openRegisterId,
          openingUsd: Number(openUsd) || 0,
          openingKhr: Number(openKhr) || 0,
        },
      });
      setShowOpenSession(false);
      setNotice(
        locale === 'km'
          ? `បានបើកវគ្គ ${res.sessionNumber} រួចរាល់`
          : `Opened ${res.sessionNumber}`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCloseSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !closeTargetSession) return;
    setError(null);
    try {
      await apiFetch(`/api/cash-sessions/${closeTargetSession.id}/close`, {
        method: 'POST',
        accessToken,
        locale,
        body: {
          actualUsd: Number(actualUsd) || 0,
          actualKhr: Number(actualKhr) || 0,
          closingNotes: closingNotes.trim(),
        },
      });
      setCloseTargetSession(null);
      setClosingNotes('');
      setNotice(locale === 'km' ? 'បានបិទវគ្គសាច់ប្រាក់រួចរាល់' : 'Cash session closed & reconciled');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleReviewSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !reviewTargetSession) return;
    setError(null);
    try {
      await apiFetch(`/api/cash-sessions/${reviewTargetSession.id}/review`, {
        method: 'POST',
        accessToken,
        locale,
        body: { reviewNotes: reviewNotes.trim() },
      });
      setReviewTargetSession(null);
      setReviewNotes('');
      setNotice(locale === 'km' ? 'បានពិនិត្យបញ្ជាក់វគ្គសាច់ប្រាក់' : 'Cash session reviewed');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCreateRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch('/api/cash-registers', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          code: regCode.trim().toUpperCase(),
          nameEn: regNameEn.trim(),
          nameKm: regNameKm.trim(),
        },
      });
      setShowNewReg(false);
      setRegCode('');
      setRegNameEn('');
      setRegNameKm('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleSaveRoleLimit = async (limit: RoleDiscountLimitRecord) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/pos/discount-limits', {
        method: 'PUT',
        accessToken,
        locale,
        body: {
          roleId: limit.roleId,
          maxDiscountPct: Number(limit.maxDiscountPct) || 0,
          maxDiscountUsd: Number(limit.maxDiscountUsd) || 0,
          allowWholesalePrice: limit.allowWholesalePrice,
          allowCreditSale: limit.allowCreditSale,
        },
      });
      setNotice(
        locale === 'km'
          ? `បានរក្សាទុកដែនកំណត់តួនាទី ${limit.roleKey}`
          : `Saved limits for ${limit.roleKey}`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleSaveThreshold = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/pos/void-thresholds', {
        method: 'PUT',
        accessToken,
        locale,
        body: {
          transactionType: threshType,
          roleId: threshRoleId || null,
          autoApproveMaxUsd: Number(threshAutoMax) || 0,
          requiresAdminAboveUsd: Number(threshAdminAbove) || 0,
          isActive: true,
        },
      });
      setNotice(locale === 'km' ? 'បានរក្សាទុកកម្រិតអនុម័តការបោះបង់' : 'Void threshold saved');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const openSessions = sessions.filter(
    (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
  );

  return (
    <div className="space-y-6">
      <div className={previewSale ? 'space-y-6 no-print' : 'space-y-6'}>
      <Phase5SchemaNotice schemaReady={schemaReady} />

      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase5.salesHistoryTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {messages.phase5.salesHistorySubtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 self-start cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{messages.controls.refresh}</span>
        </button>
      </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        {(
          [
            { id: 'invoices', label: messages.phase5.instantSalesTab },
            {
              id: 'returnsAndVoids',
              label: locale === 'km' ? 'ប្រគល់ទំនិញ & បោះបង់' : 'Returns & Voids',
            },
            { id: 'cashSessions', label: locale === 'km' ? 'វគ្គសាច់ប្រាក់' : 'Cash Sessions' },
            {
              id: 'posSettings',
              label: locale === 'km' ? 'ដែនកំណត់បញ្ចុះតម្លៃ និងការបោះបង់' : 'POS Limits & Thresholds',
            },
            {
              id: 'courierTracking',
              label: messages.phase5.courierTrackingTab,
            },
            {
              id: 'courierExceptions',
              label: messages.phase5.courierExceptionsTab,
            },
          ] as Array<{ id: HistorySubTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer ${
              subTab === tab.id
                ? 'bg-teal-700 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {(networkRetrying || browserOffline) && (
        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-300">
          <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
          <span>{messages.phase5.networkLostRetrying}</span>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* SubTab 1: Sales Invoices */}
      {subTab === 'invoices' && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 self-start">
                {(
                  [
                    { id: 'ALL', label: locale === 'km' ? 'វិក្កយបត្រទាំងអស់' : 'All Invoices' },
                    { id: 'PARTIAL_PAID', label: locale === 'km' ? 'បង់ខ្លះ' : 'Partial Paid' },
                    { id: 'UNPAID', label: locale === 'km' ? 'ជំពាក់' : 'Unpaid' },
                    { id: 'VOIDED', label: locale === 'km' ? 'បោះបង់' : 'Voided' },
                    ...(isAdminProfile
                      ? [
                          {
                            id: 'ARCHIVED' as InvoiceStatusFilter,
                            label: locale === 'km' ? 'ប័ណ្ណសារ' : 'Archived',
                          },
                        ]
                      : []),
                  ] as Array<{ id: InvoiceStatusFilter; label: string }>
                ).map((flt) => (
                  <button
                    key={flt.id}
                    type="button"
                    onClick={() => setInvoiceFilter(flt.id)}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer tabular-nums transition-colors ${
                      invoiceFilter === flt.id
                        ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {flt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2.5 flex-1 lg:max-w-sm border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-1.5 bg-slate-50 dark:bg-slate-950">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  locale === 'km'
                    ? 'ស្វែងរកតាមលេខវិក្កយបត្រ ឈ្មោះ ឬទូរស័ព្ទអតិថិជន...'
                    : 'Search invoice #, customer, or phone...'
                }
                className="w-full bg-transparent text-xs focus:outline-none"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'លេខវិក្កយបត្រ' : 'Invoice #'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'អតិថិជន' : 'Customer'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'សរុប' : 'Total'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'បានបង់' : 'Paid'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'នៅជំពាក់' : 'Due'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {sales.map((sale) => {
                  const hasReturnableItems = (sale.sale_items ?? []).some(
                    (it) => it.quantity_pcs - it.returned_qty_pcs > 0,
                  );
                  const isCodOrder = sale.status === 'COD' || Boolean(sale.delivery_status);
                  const pendingInspectionReturn = returns.find(
                    (ret) => ret.sale_id === sale.id && ret.inspection_status === 'PENDING_INSPECTION',
                  );
                  const isAwaitingCodInspection =
                    sale.delivery_status === 'RETURNED' &&
                    (Boolean(pendingInspectionReturn) || Number(sale.outstanding_usd) > 0.001);
                  const isCodFailed = sale.delivery_status === 'FAILED';
                  const canCollectCod =
                    !sale.active_waybill &&
                    sale.status === 'COD' &&
                    sale.delivery_status !== 'RETURNED' &&
                    sale.delivery_status !== 'FAILED' &&
                    Number(sale.outstanding_usd) > 0.001;
                  const canManageAllCod = canVoid || canManageSettings;
                  const isInvoiceOwner = !sale.seller_id || sale.seller_id === profile?.id;
                  const canConfirmThisCodReturn =
                    isAwaitingCodInspection &&
                    canInspectCodReturns &&
                    (!isInvoiceOwner || isAdminProfile);
                  const canUpdateCodDelivery =
                    sale.status === 'COD' &&
                    sale.delivery_status !== 'COLLECTED' &&
                    sale.delivery_status !== 'RETURNED' &&
                    (canManageAllCod || isInvoiceOwner);
                  const isInTransitCod =
                    canUpdateCodDelivery && sale.delivery_status === 'IN_TRANSIT';
                  const transitActions = isInTransitCod
                    ? getInTransitActionAvailability(sale.status, sale.delivery_status)
                    : null;
                  const codDisplay = isCodOrder
                    ? deriveCourierDisplayStatus({
                        deliveryStatus: sale.delivery_status,
                        reviewStatus: sale.active_waybill?.reviewStatus ?? null,
                        reconciliationStatus: sale.active_waybill?.reconciliationStatus ?? null,
                        saleStatus: sale.status,
                        saleId: sale.id,
                        codAmountKhr:
                          sale.active_waybill?.codAmountKhr ?? Number(sale.total_khr ?? 0),
                        varianceReason: sale.active_waybill?.varianceReason ?? null,
                        receivedAt: sale.active_waybill?.receivedAt ?? null,
                      })
                    : null;
                  const codAttentionReason = codDisplay
                    ? getCourierAttentionReasonLabel(codDisplay, locale)
                    : null;

                  return (
                    <tr key={sale.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-mono text-xs font-semibold">
                        {sale.invoice_number}
                        <p className="text-[11px] font-sans font-normal text-slate-500">
                          {sale.seller_name_snapshot}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <p className="font-medium">{sale.customer_name_snapshot}</p>
                        <p className="text-slate-500">{sale.customer_phone_snapshot || '—'}</p>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {codDisplay ? (
                          <div className="space-y-0.5">
                            <span
                              className={`inline-block px-2 py-0.5 rounded border text-[11px] font-semibold ${codDisplay.badgeClass}`}
                            >
                              {getCourierDisplayLabel(codDisplay, locale)}
                            </span>
                            {codAttentionReason && (
                              <p className="text-[11px] font-medium text-orange-700 dark:text-orange-300">
                                {codAttentionReason}
                              </p>
                            )}
                          </div>
                        ) : (
                          <p
                            className={`font-semibold ${
                              sale.status === 'VOIDED'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-slate-800 dark:text-slate-200'
                            }`}
                          >
                            {sale.status}
                          </p>
                        )}
                        {isAwaitingCodInspection && (
                          <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300 mt-0.5">
                            {messages.phase5.codReturnPendingBadge}
                          </p>
                        )}
                        {isCodFailed && (
                          <p className="text-[11px] font-medium text-red-700 dark:text-red-300 mt-0.5 tabular-nums">
                            {locale === 'km'
                              ? `បរាជ័យ${sale.failed_at ? ` · ${new Date(sale.failed_at).toLocaleDateString()}` : ''}`
                              : `Failed${sale.failed_at ? ` · ${new Date(sale.failed_at).toLocaleDateString()}` : ''}`}
                          </p>
                        )}
                        {isCodOrder && (sale.courier_name || sale.amount_collected_at) && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                            {sale.courier_name ?? ''}
                            {sale.courier_name && sale.amount_collected_at ? ' · ' : ''}
                            {sale.amount_collected_at
                              ? `${locale === 'km' ? 'ប្រមូល' : 'Collected'} ${new Date(sale.amount_collected_at).toLocaleDateString()}`
                              : ''}
                          </p>
                        )}
                        {(Number(sale.written_off_usd ?? 0) > 0.005 || Boolean(sale.written_off_at)) && (
                          <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300 tabular-nums mt-0.5">
                            {locale === 'km'
                              ? `លុបចោលបំណុលដឹកជញ្ជូន ${formatMoney(Number(sale.written_off_usd ?? 0), 'USD')}`
                              : `Courier Write-Off ${formatMoney(Number(sale.written_off_usd ?? 0), 'USD')}`}
                            {sale.written_off_at
                              ? ` · ${new Date(sale.written_off_at).toLocaleDateString()}`
                              : ''}
                          </p>
                        )}
                        {sale.active_waybill && (
                          <p className="text-[11px] font-mono text-teal-700 dark:text-teal-300 mt-0.5 flex items-center gap-1 tabular-nums">
                            <span>{sale.active_waybill.awbNumber}</span>
                            {sale.active_waybill.tripleCheckPassed && (
                              <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            )}
                            <span className="font-sans text-slate-500 dark:text-slate-400">
                              · {sale.active_waybill.shippingFeePaymentType}
                              {sale.active_waybill.codAmountKhr > 0
                                ? ` / ${locale === 'km' ? 'ទូទាត់ពេលដឹកដល់' : 'COD'} ${Math.round(sale.active_waybill.codAmountKhr).toLocaleString()}៛`
                                : ''}
                            </span>
                          </p>
                        )}
                        {hasNoWaybillYetBadge(sale) && (
                          <p className="mt-1">
                            <span className="inline-block px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-[11px] font-semibold">
                              {messages.phase5.noWaybillYetBadge}
                            </span>
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold">
                        {formatMoney(Number(sale.total_usd), 'USD')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs text-emerald-700 dark:text-emerald-400">
                        {formatMoney(Number(sale.paid_usd), 'USD')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs text-amber-700 dark:text-amber-400">
                        {formatMoney(Number(sale.outstanding_usd), 'USD')}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => setPreviewSale(sale)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>{locale === 'km' ? 'មើល' : 'View'}</span>
                          </button>
                          {sale.status !== 'VOIDED' &&
                            canManageWaybills &&
                            (canManageAllCod || isInvoiceOwner) &&
                            (Boolean(sale.active_waybill) ||
                              (sale.status === 'COD' &&
                                sale.delivery_status !== 'FAILED' &&
                                sale.delivery_status !== 'RETURNED')) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setWaybillTargetSale(sale);
                                  setWaybillTargetShipment(sale.active_waybill ?? null);
                                  setWaybillModalOpen(true);
                                }}
                                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 dark:text-indigo-400 hover:underline cursor-pointer"
                              >
                                <ScanBarcode className="w-3.5 h-3.5" />
                                <span>
                                  {sale.active_waybill
                                    ? messages.phase5.viewEditWaybillBtn
                                    : messages.phase5.uploadWaybillActionBtn}
                                </span>
                              </button>
                            )}
                          {canConfirmCodReceived &&
                            sale.status === 'COD' &&
                            sale.delivery_status !== 'COLLECTED' &&
                            sale.delivery_status !== 'FAILED' &&
                            sale.delivery_status !== 'RETURNED' &&
                            Number(sale.outstanding_usd) > 0.001 && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    requestCodRecipientReceived({
                                      saleId: sale.id,
                                      invoiceNumber: sale.invoice_number,
                                      outstandingUsd: Number(sale.outstanding_usd),
                                      fxRate: Number(sale.fx_rate_snapshot) || 4100,
                                      hasWaybill: Boolean(sale.active_waybill),
                                    })
                                  }
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>{messages.phase5.codReceivedBtn}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    openCodNotReceivedModal({
                                      saleId: sale.id,
                                      invoiceNumber: sale.invoice_number,
                                      outstandingUsd: Number(sale.outstanding_usd),
                                    })
                                  }
                                  className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 dark:text-rose-400 hover:underline cursor-pointer"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span>{messages.phase5.codNotReceivedBtn}</span>
                                </button>
                              </>
                            )}
                          {canCollectCod &&
                            (payoutReconciliationEnabled || !canConfirmCodReceived) && (
                              <button
                                type="button"
                                onClick={() => openCodCollectModal(sale)}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                              >
                                <PackageCheck className="w-3.5 h-3.5" />
                                <span>{locale === 'km' ? 'ប្រមូលប្រាក់' : 'Collect COD'}</span>
                              </button>
                            )}
                          {canConfirmThisCodReturn && (
                            <button
                              type="button"
                              onClick={() => {
                                setCodConfirmTarget(sale);
                                setCodConfirmCondition('AVAILABLE');
                                setCodConfirmNotes('');
                              }}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                            >
                              <PackageCheck className="w-3.5 h-3.5" />
                              <span>{messages.phase5.confirmCodReturn}</span>
                            </button>
                          )}
                          {isInTransitCod && transitActions ? (
                            payoutReconciliationEnabled || !canConfirmCodReceived ? (
                              <>
                                {transitActions.canMarkDelivered && (
                                  <button
                                    type="button"
                                    disabled={quickDeliveryUpdatingId === sale.id}
                                    onClick={() => requestQuickDeliveryTransition(sale, 'DELIVERED')}
                                    className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline disabled:opacity-50 cursor-pointer"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>{messages.phase5.codDeliveredBtn}</span>
                                  </button>
                                )}
                                {(transitActions.canMarkFailed || transitActions.canMarkReturned) && (
                                  <button
                                    type="button"
                                    disabled={quickDeliveryUpdatingId === sale.id}
                                    onClick={() =>
                                      openCodStatusModal(
                                        sale,
                                        transitActions.canMarkFailed ? 'FAILED' : 'RETURNED',
                                      )
                                    }
                                    className="inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-400 hover:underline disabled:opacity-50 cursor-pointer"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                    <span>{messages.phase5.codFailedReturnedBtn}</span>
                                  </button>
                                )}
                              </>
                            ) : null
                          ) : (
                            canUpdateCodDelivery && (
                              <button
                                type="button"
                                onClick={() => openCodStatusModal(sale)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
                              >
                                <Truck className="w-3.5 h-3.5" />
                                <span>{locale === 'km' ? 'ដឹកជញ្ជូន' : 'Delivery'}</span>
                              </button>
                            )
                          )}
                          {sale.status !== 'VOIDED' &&
                            isCodFailed &&
                            hasReturnableItems && (
                              <button
                                type="button"
                                onClick={() => openCodRestockModal(sale)}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>{locale === 'km' ? 'ចូលស្តុកវិញ' : 'Restock'}</span>
                              </button>
                            )}
                          {sale.status !== 'VOIDED' && (canVoid || isAdminProfile) && (
                            <button
                              type="button"
                              onClick={() => openNonFinancialEdit(sale)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>{locale === 'km' ? 'កែព័ត៌មាន' : 'Edit Info'}</span>
                            </button>
                          )}
                          {sale.status !== 'VOIDED' &&
                            !isCodFailed &&
                            !isAwaitingCodInspection &&
                            hasReturnableItems && (
                              <button
                                type="button"
                                onClick={() => openReturnModal(sale)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>{locale === 'km' ? 'ប្រគល់' : 'Return'}</span>
                              </button>
                            )}
                          {(canVoid || isAdminProfile) &&
                            sale.status !== 'VOIDED' &&
                            sale.status !== 'VOID_PENDING' && (
                              <button
                                type="button"
                                onClick={() => requestVoidSale(sale)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>{locale === 'km' ? 'បោះបង់' : 'Void'}</span>
                              </button>
                            )}
                          {sale.status === 'VOIDED' && isAdminProfile && !sale.archived_at && (
                            <button
                              type="button"
                              onClick={() => requestArchiveSale(sale, true)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                            >
                              <Archive className="w-3.5 h-3.5" />
                              <span>{messages.controls.archive}</span>
                            </button>
                          )}
                          {sale.status === 'VOIDED' && isAdminProfile && Boolean(sale.archived_at) && (
                            <button
                              type="button"
                              onClick={() => requestArchiveSale(sale, false)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              <ArchiveRestore className="w-3.5 h-3.5" />
                              <span>{locale === 'km' ? 'ស្ដារឡើងវិញ' : 'Restore'}</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {sales.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                      {loading ? messages.controls.checking : 'No sales invoices yet'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SubTab 2: Returns & Voids */}
      {subTab === 'returnsAndVoids' && (
        <div className="space-y-6">
          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold">
                {locale === 'km' ? 'សំណើបោះបង់វិក្កយបត្រ' : 'Sale Void Requests'}
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខសំណើ' : 'Void #'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខវិក្កយបត្រ' : 'Invoice #'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'មូលហេតុ' : 'Reason'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'ទឹកប្រាក់ (ដុល្លារ)' : 'Amount USD'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {voidRequests.map((vr) => {
                    const isSelf = vr.requested_by === profile?.id;
                    const isAdmin = profile?.roleKey === 'admin';
                    const needsAdminOnly = vr.requires_admin_approval && !isAdmin;
                    return (
                      <tr key={vr.id}>
                        <td className="px-4 py-3 font-mono font-semibold">{vr.void_number}</td>
                        <td className="px-4 py-3 font-mono">{vr.sales?.invoice_number ?? '—'}</td>
                        <td className="px-4 py-3">{vr.reason}</td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {formatMoney(Number(vr.sale_total_usd), 'USD')}
                        </td>
                        <td className="px-4 py-3">
                          {vr.status}
                          {vr.requires_admin_approval && (locale === 'km' ? ' (អ្នកគ្រប់គ្រង)' : ' (Admin)')}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {vr.status === 'PENDING_APPROVAL' && canVoid && (!isSelf || isAdmin) && !needsAdminOnly ? (
                            <div className="inline-flex gap-2">
                              <button
                                type="button"
                                onClick={() => requestVoidDecision(vr, true)}
                                className="px-2.5 py-1 rounded bg-emerald-700 text-white font-medium cursor-pointer"
                              >
                                {messages.phase3.approve}
                              </button>
                              <button
                                type="button"
                                onClick={() => requestVoidDecision(vr, false)}
                                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 cursor-pointer"
                              >
                                {messages.phase3.reject}
                              </button>
                            </div>
                          ) : (
                            <span className="text-slate-400">
                              {vr.status === 'PENDING_APPROVAL' && isSelf
                                ? locale === 'km'
                                  ? 'មិនអាចអនុម័តខ្លួនឯង'
                                  : 'Self-approval blocked'
                                : '—'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {voidRequests.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                        —
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold">
                {locale === 'km' ? 'ប្រវត្តិការប្រគល់ទំនិញលក់ត្រឡប់' : 'Sales Returns History'}
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខប្រគល់' : 'Return #'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខវិក្កយបត្រ' : 'Invoice #'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ការត្រួតពិនិត្យ / មូលហេតុ' : 'Inspection / Reason'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'សងប្រាក់ (ដុល្លារ)' : 'Refund USD'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'កាត់បំណុល' : 'Debt Reduced'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {returns.map((ret) => (
                    <tr key={ret.id}>
                      <td className="px-4 py-3 font-mono font-semibold">{ret.return_number}</td>
                      <td className="px-4 py-3 font-mono">{ret.sales?.invoice_number ?? '—'}</td>
                      <td className="px-4 py-3">
                        <p>{ret.reason}</p>
                        {ret.inspection_status === 'PENDING_INSPECTION' && (
                          <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 mt-0.5">
                            {messages.phase5.codReturnPendingBadge}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {formatMoney(Number(ret.total_refund_usd), 'USD')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                        {formatMoney(Number(ret.total_debt_reduction_usd), 'USD')}
                      </td>
                    </tr>
                  ))}
                  {returns.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                        —
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* SubTab 3: Cash Sessions & Registers */}
      {subTab === 'cashSessions' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {registers.map((r) => (
                <div
                  key={r.id}
                  className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs flex items-center gap-2"
                >
                  <Wallet className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                  <span className="font-mono font-semibold">{r.code}</span>
                  <span>{locale === 'km' ? r.nameKm : r.nameEn}</span>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2">
              {canManageSettings && (
                <button
                  type="button"
                  onClick={() => setShowNewReg(true)}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{locale === 'km' ? 'បន្ថែមបញ្ជរ' : 'Add Register'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowOpenSession(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{messages.phase5.newCashSession}</span>
              </button>
            </div>
          </div>

          {/* Active Open Session Quick Banner */}
          {sessions.filter((s) => s.status === 'OPEN').length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {sessions
                .filter((s) => s.status === 'OPEN')
                .map((openSess) => (
                  <div
                    key={openSess.id}
                    className="p-4 rounded-xl bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="inline-block w-2 h-2 rounded-full bg-emerald-500" />
                        <span className="font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
                          {openSess.sessionNumber} · {openSess.registerCode}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                        {locale === 'km' ? 'សាច់ប្រាក់រំពឹងទុក៖' : 'Expected:'}{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {formatMoney(openSess.expectedUsd, 'USD')}
                        </strong>{' '}
                        / <strong>{formatMoney(openSess.expectedKhr, 'KHR')}</strong>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={xzLoading}
                        onClick={() => void handleOpenXZReport(openSess.id)}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-teal-700 bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>{messages.accountingPhaseC.xReportBtn}</span>
                      </button>
                      {(openSess.openedBy === profile?.id || canVoid) && (
                        <button
                          type="button"
                          onClick={() => {
                            setCloseTargetSession(openSess);
                            setActualUsd(String(openSess.expectedUsd));
                            setActualKhr(String(openSess.expectedKhr));
                          }}
                          className="min-h-[40px] px-4 py-2 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {messages.phase5.closeCashSession}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          )}

          {/* Mobile Cash Sessions Cards */}
          <div className="md:hidden space-y-3">
            {sessions.map((sess) => (
              <div
                key={sess.id}
                className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {sess.sessionNumber} · {sess.registerCode}
                    </p>
                    <p className="text-[11px] text-slate-500">{sess.openedByEmail ?? ''}</p>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      sess.status === 'OPEN'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {locale === 'km' ? (sess.status === 'OPEN' ? 'កំពុងបើក' : 'បានបិទ') : sess.status}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 dark:bg-slate-950/60 p-2.5 rounded-lg tabular-nums">
                  <div>
                    <span className="text-[11px] text-slate-500 block">
                      {locale === 'km' ? 'រំពឹងទុក (USD / KHR)' : 'Expected'}
                    </span>
                    <span className="font-semibold">
                      {formatMoney(sess.expectedUsd, 'USD')} / {formatMoney(sess.expectedKhr, 'KHR')}
                    </span>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-500 block">
                      {locale === 'km' ? 'គម្លាត' : 'Variance'}
                    </span>
                    <span className="font-semibold">
                      {sess.status === 'CLOSED'
                        ? `${formatMoney(sess.differenceUsd ?? 0, 'USD')} / ${formatMoney(sess.differenceKhr ?? 0, 'KHR')}`
                        : '—'}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={xzLoading}
                    onClick={() => void handleOpenXZReport(sess.id)}
                    className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>
                      {sess.status === 'OPEN'
                        ? messages.accountingPhaseC.xReportBtn
                        : messages.accountingPhaseC.zReportBtn}
                    </span>
                  </button>
                  {sess.status === 'OPEN' && (sess.openedBy === profile?.id || canVoid) && (
                    <button
                      type="button"
                      onClick={() => {
                        setCloseTargetSession(sess);
                        setActualUsd(String(sess.expectedUsd));
                        setActualKhr(String(sess.expectedKhr));
                      }}
                      className="flex-1 min-h-[38px] px-3 py-2 rounded-lg bg-amber-700 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                    >
                      {messages.phase5.closeCashSession}
                    </button>
                  )}
                  {sess.status === 'CLOSED' && canVoid && !sess.reviewedAt && (
                    <button
                      type="button"
                      onClick={() => {
                        setReviewTargetSession(sess);
                        setReviewNotes('');
                      }}
                      className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-teal-700 text-teal-700 dark:text-teal-400 text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{locale === 'km' ? 'ត្រួតពិនិត្យវគ្គ' : 'Review Session'}</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="hidden md:block rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខវគ្គ' : 'Session #'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'បញ្ជរគិតលុយ' : 'Register'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'រំពឹងទុក (ដុល្លារ)' : 'Expected USD'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'រំពឹងទុក (រៀល)' : 'Expected KHR'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'គម្លាត ដុល្លារ / រៀល' : 'Diff USD / KHR'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                  {sessions.map((sess) => (
                    <tr key={sess.id}>
                      <td className="px-4 py-3 font-mono font-semibold">
                        {sess.sessionNumber}
                        <p className="font-sans font-normal text-slate-500">{sess.openedByEmail ?? ''}</p>
                      </td>
                      <td className="px-4 py-3">{sess.registerCode}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-semibold ${
                            sess.status === 'OPEN'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {locale === 'km' ? (sess.status === 'OPEN' ? 'កំពុងបើក' : 'បានបិទ') : sess.status}
                        </span>
                        {sess.reviewedAt && (
                          <span className="ml-1.5 text-[10px] text-teal-700 dark:text-teal-400">
                            · {locale === 'km' ? 'បានត្រួតពិនិត្យ' : 'Reviewed'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">{formatMoney(sess.expectedUsd, 'USD')}</td>
                      <td className="px-4 py-3 text-right">{formatMoney(sess.expectedKhr, 'KHR')}</td>
                      <td className="px-4 py-3 text-right">
                        {sess.status === 'CLOSED'
                          ? `${formatMoney(sess.differenceUsd ?? 0, 'USD')} / ${formatMoney(sess.differenceKhr ?? 0, 'KHR')}`
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={xzLoading}
                            onClick={() => void handleOpenXZReport(sess.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium cursor-pointer disabled:opacity-60"
                          >
                            <FileText className="w-3 h-3" />
                            <span>
                              {sess.status === 'OPEN'
                                ? messages.accountingPhaseC.xReportBtn
                                : messages.accountingPhaseC.zReportBtn}
                            </span>
                          </button>
                          {sess.status === 'OPEN' ? (
                            (sess.openedBy === profile?.id || canVoid) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCloseTargetSession(sess);
                                  setActualUsd(String(sess.expectedUsd));
                                  setActualKhr(String(sess.expectedKhr));
                                }}
                                className="px-2.5 py-1 rounded bg-amber-700 text-white font-medium cursor-pointer"
                              >
                                {messages.phase5.closeCashSession}
                              </button>
                            )
                          ) : (
                            canVoid &&
                            !sess.reviewedAt && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewTargetSession(sess);
                                  setReviewNotes('');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-teal-700 text-teal-700 dark:text-teal-400 font-medium cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                <span>{locale === 'km' ? 'ត្រួតពិនិត្យ' : 'Review'}</span>
                              </button>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SubTab 4: POS Discount Limits & Void Thresholds */}
      {subTab === 'posSettings' && (
        <div className="space-y-6">
          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
              <Settings className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              <h2 className="text-sm font-semibold">
                {locale === 'km'
                  ? 'កម្រិតបញ្ចុះតម្លៃ និងសិទ្ធិលក់ដុំ/ជំពាក់តាមតួនាទី'
                  : 'Role-Based POS Discount, Wholesale & Credit Limits'}
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'តួនាទី' : 'Role'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'អតិបរមា (%)' : 'Max %'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'អតិបរមា (ដុល្លារ)' : 'Max USD'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'លក់ដុំ' : 'Wholesale'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'លក់ជំពាក់' : 'Credit Sale'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'រក្សាទុក' : 'Save'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {discountLimits.map((lim) => (
                    <tr key={lim.roleId}>
                      <td className="px-4 py-3 font-semibold">{lim.roleKey}</td>
                      <td className="px-4 py-3">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          disabled={!canManageSettings}
                          value={lim.maxDiscountPct}
                          onChange={(e) =>
                            setDiscountLimits((prev) =>
                              prev.map((x) =>
                                x.roleId === lim.roleId
                                  ? { ...x, maxDiscountPct: Number(e.target.value) }
                                  : x,
                              ),
                            )
                          }
                          className="w-20 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <input
                          type="number"
                          min={0}
                          disabled={!canManageSettings}
                          value={lim.maxDiscountUsd}
                          onChange={(e) =>
                            setDiscountLimits((prev) =>
                              prev.map((x) =>
                                x.roleId === lim.roleId
                                  ? { ...x, maxDiscountUsd: Number(e.target.value) }
                                  : x,
                              ),
                            )
                          }
                          className="w-24 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          disabled={!canManageSettings}
                          checked={lim.allowWholesalePrice}
                          onChange={(e) =>
                            setDiscountLimits((prev) =>
                              prev.map((x) =>
                                x.roleId === lim.roleId
                                  ? { ...x, allowWholesalePrice: e.target.checked }
                                  : x,
                              ),
                            )
                          }
                        />
                      </td>
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          disabled={!canManageSettings}
                          checked={lim.allowCreditSale}
                          onChange={(e) =>
                            setDiscountLimits((prev) =>
                              prev.map((x) =>
                                x.roleId === lim.roleId
                                  ? { ...x, allowCreditSale: e.target.checked }
                                  : x,
                              ),
                            )
                          }
                        />
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canManageSettings && (
                          <button
                            type="button"
                            onClick={() => void handleSaveRoleLimit(lim)}
                            className="px-3 py-1 rounded bg-teal-700 text-white font-medium cursor-pointer"
                          >
                            {messages.controls.save}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h2 className="text-sm font-semibold">
              {locale === 'km' ? 'ដែនកំណត់ការអនុម័តបោះបង់វិក្កយបត្រ' : 'Void Approval Thresholds'}
            </h2>
            {canManageSettings && (
              <form
                onSubmit={(e) => void handleSaveThreshold(e)}
                className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end"
              >
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</span>
                  <select
                    value={threshType}
                    onChange={(e) => setThreshType(e.target.value as 'SALE_VOID' | 'SALES_RETURN')}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="SALE_VOID">{locale === 'km' ? 'បោះបង់ការលក់' : 'SALE_VOID'}</option>
                    <option value="SALES_RETURN">{locale === 'km' ? 'ប្រគល់ទំនិញលក់' : 'SALES_RETURN'}</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{locale === 'km' ? 'វិសាលភាពតួនាទី' : 'Role Scope'}</span>
                  <select
                    value={threshRoleId}
                    onChange={(e) => setThreshRoleId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="">{locale === 'km' ? 'គ្រប់តួនាទី (លំនាំដើម)' : 'All Roles (Default)'}</option>
                    {discountLimits.map((l) => (
                      <option key={l.roleId} value={l.roleId}>
                        {l.roleKey}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'អនុម័តស្វ័យប្រវត្តិអតិបរមា ($)' : 'Auto-Approve Max ($)'}
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={threshAutoMax}
                    onChange={(e) => setThreshAutoMax(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'ត្រូវការអ្នកគ្រប់គ្រងលើស ($)' : 'Admin Above ($)'}
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={threshAdminAbove}
                    onChange={(e) => setThreshAdminAbove(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
                <button
                  type="submit"
                  className="px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.controls.save}
                </button>
              </form>
            )}
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60">
                  <tr>
                    <th className="px-3 py-2">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</th>
                    <th className="px-3 py-2">{locale === 'km' ? 'តួនាទី' : 'Role'}</th>
                    <th className="px-3 py-2 text-right">{locale === 'km' ? 'អនុម័តស្វ័យប្រវត្តិអតិបរមា' : 'Auto-Approve Max'}</th>
                    <th className="px-3 py-2 text-right">{locale === 'km' ? 'ត្រូវការអ្នកគ្រប់គ្រងលើស' : 'Requires Admin Above'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                  {voidThresholds.map((t) => (
                    <tr key={t.id}>
                      <td className="px-3 py-2 font-mono">{t.transactionType}</td>
                      <td className="px-3 py-2">{t.roleKey ?? 'Default'}</td>
                      <td className="px-3 py-2 text-right">{formatMoney(t.autoApproveMaxUsd, 'USD')}</td>
                      <td className="px-3 py-2 text-right">
                        {formatMoney(t.requiresAdminAboveUsd, 'USD')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* SubTab 5: Courier Waybills & COD Parcels Tracking */}
      {subTab === 'courierTracking' && (
        <CourierTrackingTab
          accessToken={accessToken}
          couriers={couriers}
          paymentMethods={paymentMethods}
          openCashSessions={openSessions}
          feeRules={feeRules}
          canExport={canExportReports}
          canManageWaybills={canManageWaybills}
          canConfirmCodReceived={canConfirmCodReceived}
          canApproveVariance={canApproveVariance}
          isAdmin={isAdminProfile}
          payoutReconciliationEnabledProp={payoutReconciliationEnabled}
          codRequireWaybillProp={codRequireWaybill}
          locale={locale}
          messages={messages}
          refreshSignal={courierRefreshSignal}
          initialParcelFilter={codParcelFilter}
          onEditShipment={(shipment) => {
            const matchedSale: WaybillSaleSummary | null = shipment.saleId
              ? sales.find((s) => s.id === shipment.saleId) ?? {
                  id: shipment.saleId,
                  invoice_number: shipment.invoiceNumber || '',
                  status: shipment.saleStatus || 'COD',
                  customer_name_snapshot:
                    shipment.saleCustomerName || shipment.recipientNameWaybill || 'Walk-in',
                  customer_phone_snapshot:
                    shipment.saleCustomerPhone ?? shipment.recipientPhoneWaybill ?? null,
                  customer_address_snapshot:
                    shipment.saleCustomerAddress ?? shipment.recipientAddressWaybill ?? null,
                  recipient_fb_name_snapshot:
                    shipment.recipientFbName ?? shipment.saleRecipientFbName ?? null,
                  fx_rate_snapshot:
                    shipment.saleFxRateSnapshot ?? shipment.retailproFxRateSnapshot ?? 4100,
                  total_usd: shipment.saleTotalUsd ?? 0,
                  total_khr: shipment.codAmountKhr ?? 0,
                  outstanding_usd: shipment.saleOutstandingUsd ?? 0,
                  delivery_status: shipment.saleDeliveryStatus ?? null,
                  shipping_provider_id: shipment.shippingProviderId ?? null,
                }
              : null;
            setWaybillTargetSale(matchedSale);
            setWaybillTargetShipment(shipment);
            setWaybillModalOpen(true);
          }}
          onUploadWaybillForParcel={(parcel) => {
            const matchedSale = parcel.saleId
              ? sales.find((s) => s.id === parcel.saleId) ?? {
                  id: parcel.saleId,
                  invoice_number: parcel.invoiceNumber || '',
                  status: parcel.saleStatus || 'COD',
                  customer_name_snapshot: parcel.recipientName || 'Walk-in',
                  customer_phone_snapshot: parcel.recipientPhone,
                  customer_address_snapshot: parcel.recipientAddress,
                  recipient_fb_name_snapshot: parcel.recipientFbName ?? null,
                  fx_rate_snapshot: 4100,
                  total_usd: parcel.codAmountUsd,
                  total_khr: parcel.codAmountKhr,
                  outstanding_usd: parcel.saleOutstandingUsd,
                  delivery_status: parcel.saleDeliveryStatus,
                  shipping_provider_id: parcel.shippingProviderId,
                }
              : null;
            setWaybillTargetSale(matchedSale);
            setWaybillTargetShipment(parcel.shipment ?? null);
            setWaybillModalOpen(true);
          }}
          onCollectCod={openCodCollectFromShipment}
          onConfirmCodReceived={requestCodRecipientReceived}
          onConfirmCodNotReceived={openCodNotReceivedModal}
          onInspectInvoice={(saleId) => void openSalePreviewById(saleId)}
          onEditCodInfo={(saleId) => void openNonFinancialEditById(saleId)}
          onDeliveryUpdated={async () => {
            await loadAll();
          }}
          onPayoutSettled={async () => {
            setCourierRefreshSignal((n) => n + 1);
            await loadAll();
          }}
        />
      )}

      {/* SubTab 6: Courier & COD Exception Queue */}
      {subTab === 'courierExceptions' && (
        <CourierExceptionQueueTab
          accessToken={accessToken}
          couriers={couriers}
          paymentMethods={paymentMethods}
          openCashSessions={openSessions}
          feeRules={feeRules}
          canApproveVariance={canApproveVariance}
          payoutReconciliationEnabled={payoutReconciliationEnabled}
          locale={locale}
          messages={messages}
          refreshSignal={courierRefreshSignal}
          onEditShipment={(shipment, saleId) => {
            const targetSaleId = shipment?.saleId ?? saleId ?? null;
            const matchedSale = targetSaleId
              ? sales.find((s) => s.id === targetSaleId) ?? null
              : null;
            setWaybillTargetSale(matchedSale);
            setWaybillTargetShipment(shipment);
            setWaybillModalOpen(true);
          }}
          onOpenCodCollect={(saleId) => {
            const matchedSale = sales.find((s) => s.id === saleId) ?? null;
            if (matchedSale) {
              openCodCollectModal(matchedSale);
            } else {
              setWaybillTargetSale(null);
              setWaybillTargetShipment(null);
              setWaybillModalOpen(true);
            }
          }}
          onActionCompleted={async () => {
            setCourierRefreshSignal((n) => n + 1);
            await loadAll();
          }}
        />
      )}
      </div>

      {/* Preview / Print Thermal Invoice Modal */}
      {previewSale && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4 print-modal-backdrop">
          <div
            className={`w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 max-h-[90vh] overflow-y-auto print-modal-sheet ${
              receiptWidthMm === 58 ? 'print-thermal-58' : 'print-thermal-80'
            }`}
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5 no-print">
              <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setReceiptWidthMm(58)}
                  className={`px-2 py-1 rounded-md cursor-pointer ${
                    receiptWidthMm === 58
                      ? 'bg-white dark:bg-slate-900 font-semibold text-teal-700'
                      : 'text-slate-500'
                  }`}
                >
                  58mm
                </button>
                <button
                  type="button"
                  onClick={() => setReceiptWidthMm(80)}
                  className={`px-2 py-1 rounded-md cursor-pointer ${
                    receiptWidthMm === 80
                      ? 'bg-white dark:bg-slate-900 font-semibold text-teal-700'
                      : 'text-slate-500'
                  }`}
                >
                  80mm
                </button>
              </div>
              <button type="button" onClick={() => setPreviewSale(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            {hasNoWaybillYetBadge(previewSale) && (
              <div className="no-print rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-amber-800 dark:text-amber-300">
                  {messages.phase5.noWaybillYetBadge}
                </span>
                {canManageWaybills && (
                  <button
                    type="button"
                    onClick={() => {
                      setWaybillTargetSale(previewSale);
                      setWaybillTargetShipment(null);
                      setPreviewSale(null);
                      setWaybillModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-700 hover:bg-indigo-800 text-white font-semibold cursor-pointer"
                  >
                    <ScanBarcode className="w-3.5 h-3.5" />
                    <span>{messages.phase5.uploadWaybillActionBtn}</span>
                  </button>
                )}
              </div>
            )}

            <ThermalReceiptContent
              paperWidthMm={receiptWidthMm}
              locale={locale}
              settings={sysSettings}
              sale={{
                invoiceNumber: previewSale.invoice_number,
                createdAt: previewSale.created_at,
                status: previewSale.status,
                customerName: previewSale.customer_name_snapshot,
                customerPhone: previewSale.customer_phone_snapshot,
                customerAddress: previewSale.customer_address_snapshot,
                recipientFbName: previewSale.recipient_fb_name_snapshot ?? null,
                awbNumber: previewSale.active_waybill?.awbNumber ?? null,
                deliveryStatus: previewSale.delivery_status ?? null,
                courierName: previewSale.courier_name ?? null,
                amountCollectedAt: previewSale.amount_collected_at ?? null,
                writtenOffAt: previewSale.written_off_at ?? null,
                writtenOffUsd: Number(previewSale.written_off_usd ?? 0),
                sellerName: previewSale.seller_name_snapshot,
                priceType: previewSale.price_type,
                fxRateSnapshot: Number(previewSale.fx_rate_snapshot),
                subtotalUsd: Number(previewSale.subtotal_usd),
                discountUsd: Number(previewSale.discount_usd),
                totalUsd: Number(previewSale.total_usd),
                totalKhr: Number(previewSale.total_khr),
                paidUsd: Number(previewSale.paid_usd),
                outstandingUsd: Number(previewSale.outstanding_usd),
                items: (previewSale.sale_items ?? []).map((it) => ({
                  id: it.id,
                  skuSnapshot: it.sku_snapshot,
                  productNameEn: it.product_name_en_snapshot,
                  productNameKm: it.product_name_km_snapshot,
                  quantityPcs: it.quantity_pcs,
                  returnedQtyPcs: it.returned_qty_pcs,
                  unitPriceUsd: Number(it.unit_price_usd_snapshot),
                  lineTotalUsd: Number(it.line_total_usd),
                })),
                payments: (previewSale.sale_payments ?? []).map((p) => ({
                  id: p.id,
                  paymentMethod: p.payment_method,
                  currencyCode: p.currency_code,
                  amountOriginal: Number(p.amount_original),
                })),
                notes: previewSale.notes,
              }}
            />

            <div className="flex justify-end gap-2 no-print">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{messages.phase5.printInvoice}</span>
              </button>
              <button
                type="button"
                onClick={() => setPreviewSale(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cash Session X/Z Report Modal (Thermal 58/80mm & A4 Printable) */}
      {xzReport && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 print-modal-backdrop">
          <div
            className={`w-full ${
              xzPaperMode === 'a4' ? 'max-w-2xl' : 'max-w-md'
            } rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 max-h-[90vh] overflow-y-auto print-modal-sheet ${
              xzPaperMode === 'thermal'
                ? receiptWidthMm === 58
                  ? 'print-thermal-58'
                  : 'print-thermal-80'
                : 'print-report-portrait'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5 no-print">
              <div className="flex items-center gap-1.5">
                <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setXzPaperMode('thermal');
                      setReceiptWidthMm(58);
                    }}
                    className={`px-2 py-1 rounded-md cursor-pointer ${
                      xzPaperMode === 'thermal' && receiptWidthMm === 58
                        ? 'bg-white dark:bg-slate-900 font-semibold text-teal-700'
                        : 'text-slate-500'
                    }`}
                  >
                    58mm
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setXzPaperMode('thermal');
                      setReceiptWidthMm(80);
                    }}
                    className={`px-2 py-1 rounded-md cursor-pointer ${
                      xzPaperMode === 'thermal' && receiptWidthMm === 80
                        ? 'bg-white dark:bg-slate-900 font-semibold text-teal-700'
                        : 'text-slate-500'
                    }`}
                  >
                    80mm
                  </button>
                  <button
                    type="button"
                    onClick={() => setXzPaperMode('a4')}
                    className={`px-2 py-1 rounded-md cursor-pointer ${
                      xzPaperMode === 'a4'
                        ? 'bg-white dark:bg-slate-900 font-semibold text-teal-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {messages.accountingPhaseC.xzPrintA4}
                  </button>
                </div>
              </div>
              <button type="button" onClick={() => setXzReport(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              className={`mx-auto bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100 space-y-3 tabular-nums ${
                xzPaperMode === 'a4'
                  ? 'w-full text-xs'
                  : receiptWidthMm === 58
                    ? 'max-w-[240px] text-[11px]'
                    : 'max-w-[330px] text-xs'
              }`}
            >
              {/* Store & Shift Title */}
              <div className="text-center border-b border-dashed border-slate-300 dark:border-slate-700 pb-2.5 space-y-0.5">
                <p className="font-bold text-sm">
                  {locale === 'km' ? xzReport.store.nameKm : xzReport.store.nameEn}
                </p>
                {(locale === 'km' ? xzReport.store.addressKm : xzReport.store.addressEn) && (
                  <p className="text-[10px] text-slate-500">
                    {locale === 'km' ? xzReport.store.addressKm : xzReport.store.addressEn}
                  </p>
                )}
                {xzReport.store.phone && (
                  <p className="text-[10px] font-mono text-slate-500">{xzReport.store.phone}</p>
                )}
                <p className="pt-1 font-bold uppercase tracking-wide text-teal-700 dark:text-teal-400">
                  {xzReport.reportType === 'X'
                    ? messages.accountingPhaseC.xzReportTitleX
                    : messages.accountingPhaseC.xzReportTitleZ}
                </p>
              </div>

              {/* Session Metadata */}
              <div className="border-b border-dashed border-slate-300 dark:border-slate-700 pb-2 space-y-0.5 text-[11px]">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">{locale === 'km' ? 'លេខវគ្គ៖' : 'Session:'}</span>
                  <span className="font-mono font-semibold">{xzReport.session.sessionNumber}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">{locale === 'km' ? 'បញ្ជរគិតលុយ៖' : 'Register:'}</span>
                  <span className="font-medium text-right">
                    {xzReport.session.registerCode} ·{' '}
                    {locale === 'km'
                      ? xzReport.session.registerNameKm
                      : xzReport.session.registerNameEn}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">{locale === 'km' ? 'អ្នកបើកវេន៖' : 'Opened By:'}</span>
                  <span>{xzReport.session.openedByName}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">{locale === 'km' ? 'បើកនៅ៖' : 'Opened At:'}</span>
                  <span>{new Date(xzReport.session.openedAt).toLocaleString()}</span>
                </div>
                {xzReport.session.closedAt && (
                  <>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">{locale === 'km' ? 'អ្នកបិទវេន៖' : 'Closed By:'}</span>
                      <span>{xzReport.session.closedByName ?? '—'}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">{locale === 'km' ? 'បិទនៅ៖' : 'Closed At:'}</span>
                      <span>{new Date(xzReport.session.closedAt).toLocaleString()}</span>
                    </div>
                  </>
                )}
                {xzReport.session.reviewedAt && (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">{locale === 'km' ? 'ត្រួតពិនិត្យ៖' : 'Reviewed By:'}</span>
                    <span>{xzReport.session.reviewedByName ?? '—'}</span>
                  </div>
                )}
              </div>

              {/* Sales Summary */}
              <div className="border-b border-dashed border-slate-300 dark:border-slate-700 pb-2 space-y-1 text-[11px]">
                <p className="font-semibold text-slate-700 dark:text-slate-300">
                  {messages.accountingPhaseC.xzSalesSummary}
                </p>
                <div className="flex justify-between">
                  <span className="text-slate-500">{messages.accountingPhaseC.xzInvoices}</span>
                  <span className="font-mono font-semibold">{xzReport.salesSummary.invoiceCount}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{messages.accountingPhaseC.xzGrossSales}</span>
                  <span className="font-mono">{formatMoney(xzReport.salesSummary.grossSalesUsd, 'USD')}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{messages.accountingPhaseC.xzDiscounts}</span>
                  <span className="font-mono text-amber-700 dark:text-amber-400">
                    -{formatMoney(xzReport.salesSummary.discountTotalUsd, 'USD')}
                  </span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>{messages.accountingPhaseC.xzNetSales}</span>
                  <span className="font-mono text-emerald-700 dark:text-emerald-400">
                    {formatMoney(xzReport.salesSummary.netSalesUsd, 'USD')}
                  </span>
                </div>
                {xzReport.salesSummary.voidedCount > 0 && (
                  <div className="flex justify-between text-rose-700 dark:text-rose-400">
                    <span>
                      {messages.accountingPhaseC.xzVoided} ({xzReport.salesSummary.voidedCount})
                    </span>
                    <span className="font-mono">
                      {formatMoney(xzReport.salesSummary.voidedTotalUsd, 'USD')}
                    </span>
                  </div>
                )}
                {xzReport.salesSummary.refundCount > 0 && (
                  <>
                    <div className="flex justify-between text-amber-700 dark:text-amber-400">
                      <span>
                        {messages.accountingPhaseC.xzCashRefunds} ({xzReport.salesSummary.refundCount})
                      </span>
                      <span className="font-mono">
                        {formatMoney(xzReport.salesSummary.cashRefundsUsd, 'USD')}
                      </span>
                    </div>
                    {xzReport.salesSummary.debtReductionRefundsUsd > 0 && (
                      <div className="flex justify-between text-slate-500">
                        <span>{messages.accountingPhaseC.xzDebtReductions}</span>
                        <span className="font-mono">
                          {formatMoney(xzReport.salesSummary.debtReductionRefundsUsd, 'USD')}
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Tender Breakdown */}
              <div className="border-b border-dashed border-slate-300 dark:border-slate-700 pb-2 space-y-1 text-[11px]">
                <p className="font-semibold text-slate-700 dark:text-slate-300">
                  {messages.accountingPhaseC.xzTenderBreakdown}
                </p>
                {xzReport.tenderBreakdown.length === 0 ? (
                  <p className="text-slate-500 italic">{messages.accountingPhaseC.xzNoTenders}</p>
                ) : (
                  <div className="space-y-1">
                    {xzReport.tenderBreakdown.map((t) => (
                      <div key={t.paymentMethodCode} className="flex justify-between gap-2">
                        <span>
                          {locale === 'km' ? t.labelKm : t.labelEn}{' '}
                          <span className="text-slate-400 font-mono">({t.txCount})</span>
                        </span>
                        <span className="font-mono text-right">
                          {formatMoney(t.totalUsdEquivalent, 'USD')}
                          {t.totalOriginalKhr > 0 && (
                            <span className="block text-[10px] text-slate-500">
                              {formatMoney(t.totalOriginalKhr, 'KHR')}
                            </span>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Cash Drawer Reconciliation */}
              <div className="space-y-1 text-[11px]">
                <p className="font-semibold text-slate-700 dark:text-slate-300">
                  {messages.accountingPhaseC.xzDrawerReconciliation}
                </p>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">{messages.accountingPhaseC.xzOpening}</span>
                  <span className="font-mono">
                    {formatMoney(xzReport.drawerReconciliation.openingUsd, 'USD')} /{' '}
                    {formatMoney(xzReport.drawerReconciliation.openingKhr, 'KHR')}
                  </span>
                </div>
                <div className="flex justify-between gap-2 text-emerald-700 dark:text-emerald-400">
                  <span>{messages.accountingPhaseC.xzCashIn}</span>
                  <span className="font-mono">
                    {formatMoney(xzReport.drawerReconciliation.cashInUsd, 'USD')} /{' '}
                    {formatMoney(xzReport.drawerReconciliation.cashInKhr, 'KHR')}
                  </span>
                </div>
                <div className="flex justify-between gap-2 text-amber-700 dark:text-amber-400">
                  <span>{messages.accountingPhaseC.xzCashOut}</span>
                  <span className="font-mono">
                    {formatMoney(xzReport.drawerReconciliation.cashOutUsd, 'USD')} /{' '}
                    {formatMoney(xzReport.drawerReconciliation.cashOutKhr, 'KHR')}
                  </span>
                </div>
                <div className="flex justify-between gap-2 font-bold border-t border-slate-200 dark:border-slate-700 pt-1">
                  <span>{messages.accountingPhaseC.xzExpected}</span>
                  <span className="font-mono">
                    {formatMoney(xzReport.drawerReconciliation.expectedUsd, 'USD')} /{' '}
                    {formatMoney(xzReport.drawerReconciliation.expectedKhr, 'KHR')}
                  </span>
                </div>
                {xzReport.drawerReconciliation.actualUsd !== null && (
                  <>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">{messages.accountingPhaseC.xzActual}</span>
                      <span className="font-mono">
                        {formatMoney(xzReport.drawerReconciliation.actualUsd, 'USD')} /{' '}
                        {formatMoney(xzReport.drawerReconciliation.actualKhr ?? 0, 'KHR')}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 font-bold">
                      <span>{messages.accountingPhaseC.xzDifference}</span>
                      <span className="font-mono">
                        {formatMoney(xzReport.drawerReconciliation.differenceUsd ?? 0, 'USD')} /{' '}
                        {formatMoney(xzReport.drawerReconciliation.differenceKhr ?? 0, 'KHR')}
                      </span>
                    </div>
                  </>
                )}
                {xzReport.session.closingNotes && (
                  <p className="pt-1 text-[10px] text-slate-500">
                    {locale === 'km' ? 'កំណត់ចំណាំ៖ ' : 'Notes: '}
                    {xzReport.session.closingNotes}
                  </p>
                )}
              </div>

              <div className="pt-2 border-t border-dashed border-slate-300 dark:border-slate-700 text-center text-[10px] text-slate-400 font-mono">
                {new Date(xzReport.generatedAt).toLocaleString()} · RetailPro{' '}
                {xzReport.reportType}-Report
              </div>
            </div>

            <div className="flex justify-end gap-2 no-print">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{messages.accountingPhaseC.xzPrintBtn}</span>
              </button>
              <button
                type="button"
                onClick={() => setXzReport(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Non-Financial Edit Modal */}
      {editSale && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveNonFinancial}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {locale === 'km' ? 'កែប្រែព័ត៌មានវិក្កយបត្រ (មិនប៉ះពាល់ទឹកប្រាក់)' : 'Edit Invoice Info (Non-Financial)'} ·{' '}
                {editSale.invoice_number}
              </h3>
              <button type="button" onClick={() => setEditSale(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-2.5 text-slate-600 dark:text-slate-300">
              {locale === 'km'
                ? 'សម្គាល់៖ តម្លៃសរុប បញ្ចុះតម្លៃ និងបរិមាណទំនិញត្រូវបានចាក់សោដើម្បីការពារគណនេយ្យ។ ដើម្បីកែតួលេខទឹកប្រាក់ សូមបោះបង់វិក្កយបត្រនេះ រួចចេញវិក្កយបត្រថ្មី។'
                : 'Totals, discounts, and line items are locked to protect inventory and ledger integrity. Void and reissue if amounts or items must change.'}
            </p>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'អតិថិជន' : 'Customer'}</span>
              <select
                value={editCustomerId}
                onChange={(e) => setEditCustomerId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">{locale === 'km' ? 'អតិថិជនទូទៅ' : 'Walk-in Customer'}</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} · {locale === 'km' ? c.nameKm : c.nameEn}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.phase5.recipientFbNameLabel}</span>
              <input
                value={editFbName}
                onChange={(e) => setEditFbName(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'លេខទូរស័ព្ទ' : 'Phone'}</span>
              <input
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.phase5.recipientLocationLabel}</span>
              <input
                value={editAddress}
                onChange={(e) => setEditAddress(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'កំណត់ចំណាំ' : 'Notes'}</span>
              <input
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditSale(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
              >
                {messages.controls.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Sales Return Modal */}
      {returnSale && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCreateReturn(e)}
            className="w-full max-w-2xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {locale === 'km' ? 'ប្រគល់ទំនិញលក់ត្រឡប់' : 'Create Sales Return'} ·{' '}
                {returnSale.invoice_number}
              </h3>
              <button type="button" onClick={() => setReturnSale(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium">{locale === 'km' ? 'មូលហេតុ *' : 'Reason *'}</span>
                <input
                  required
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'វគ្គសាច់ប្រាក់ (សម្រាប់ដកប្រាក់សង)' : 'Cash Session (for refund out)'}
                </span>
                <select
                  value={returnCashSessionId}
                  onChange={(e) => setReturnCashSessionId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="">{locale === 'km' ? 'គ្មាន' : 'None'}</option>
                  {openSessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.registerCode} · {s.sessionNumber}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {Number(returnSale.outstanding_usd) > 0 && (
              <div className="px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300 tabular-nums">
                {locale === 'km' ? 'ទឹកប្រាក់នៅជំពាក់ ឬមិនទាន់ប្រមូល' : 'Outstanding / COD Due'}:{' '}
                <span className="font-semibold">
                  {formatMoney(Number(returnSale.outstanding_usd), 'USD')}
                </span>
              </div>
            )}

            <div className="space-y-2">
              {(returnSale.sale_items ?? []).map((item) => {
                const remaining = Math.max(0, item.quantity_pcs - item.returned_qty_pcs);
                if (remaining === 0) return null;
                const d = returnDrafts[item.id];
                if (!d) return null;
                const showDebtCol = Number(returnSale.outstanding_usd) > 0;
                return (
                  <div
                    key={item.id}
                    className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end text-xs"
                  >
                    <label className="sm:col-span-3 flex items-center gap-2 self-center">
                      <input
                        type="checkbox"
                        checked={d.include}
                        onChange={(e) =>
                          setReturnDrafts((prev) => ({
                            ...prev,
                            [item.id]: { ...d, include: e.target.checked },
                          }))
                        }
                      />
                      <span>
                        {item.sku_snapshot} ({locale === 'km' ? `អតិបរមា ${remaining}` : `Max ${remaining}`})
                      </span>
                    </label>
                    <label className={showDebtCol ? 'sm:col-span-3 space-y-1' : 'sm:col-span-4 space-y-1'}>
                      <span className="block text-[10px] text-slate-500">
                        {locale === 'km' ? 'ស្ថានភាពទំនិញ' : 'Condition'}
                      </span>
                      <select
                        value={d.stockCondition}
                        onChange={(e) =>
                          setReturnDrafts((prev) => ({
                            ...prev,
                            [item.id]: {
                              ...d,
                              stockCondition: e.target.value as 'AVAILABLE' | 'DAMAGED',
                            },
                          }))
                        }
                        className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="AVAILABLE">{locale === 'km' ? 'ស្តុកលក់បាន' : 'AVAILABLE'}</option>
                        <option value="DAMAGED">{locale === 'km' ? 'ខូចខាត' : 'DAMAGED'}</option>
                      </select>
                    </label>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="block text-[10px] text-slate-500">{locale === 'km' ? 'ចំនួន' : 'Qty'}</span>
                      <input
                        type="number"
                        min={1}
                        max={remaining}
                        value={d.quantityPcs}
                        onChange={(e) =>
                          setReturnDrafts((prev) => ({
                            ...prev,
                            [item.id]: { ...d, quantityPcs: e.target.value },
                          }))
                        }
                        placeholder={locale === 'km' ? 'ចំនួន' : 'Qty'}
                        className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                      />
                    </label>
                    <label className={showDebtCol ? 'sm:col-span-2 space-y-1' : 'sm:col-span-3 space-y-1'}>
                      <span className="block text-[10px] text-slate-500">
                        {locale === 'km' ? 'សងប្រាក់ ($)' : 'Refund ($)'}
                      </span>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={d.refundUsd}
                        onChange={(e) =>
                          setReturnDrafts((prev) => ({
                            ...prev,
                            [item.id]: { ...d, refundUsd: e.target.value },
                          }))
                        }
                        placeholder={locale === 'km' ? 'សងប្រាក់' : 'Refund $'}
                        className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                      />
                    </label>
                    {showDebtCol && (
                      <label className="sm:col-span-2 space-y-1">
                        <span className="block text-[10px] text-slate-500">
                          {locale === 'km' ? 'កាត់បំណុល ($)' : 'Debt Red. ($)'}
                        </span>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={d.debtReductionUsd}
                          onChange={(e) =>
                            setReturnDrafts((prev) => ({
                              ...prev,
                              [item.id]: { ...d, debtReductionUsd: e.target.value },
                            }))
                          }
                          placeholder={locale === 'km' ? 'កាត់បំណុល' : 'Debt Red. $'}
                          className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                        />
                      </label>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReturnSale(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
              >
                {messages.phase3.submit}
              </button>
            </div>
          </form>
        </div>
      )}



      {/* COD Delivery Tracking Modal */}
      {codStatusTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleUpdateCodStatus(e)}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {locale === 'km' ? 'ធ្វើបច្ចុប្បន្នភាពការដឹកជញ្ជូន' : 'Update COD Delivery'} ·{' '}
                {codStatusTarget.invoice_number}
              </h3>
              <button
                type="button"
                onClick={() => setCodStatusTarget(null)}
                className="cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {codStatusTarget.delivery_status === 'IN_TRANSIT' ? (
              <div className="space-y-2">
                <span className="block text-xs font-medium">
                  {locale === 'km' ? 'ជ្រើសលទ្ធផលដឹកជញ្ជូន *' : 'Select Delivery Outcome *'}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(['FAILED', 'RETURNED'] as const)
                    .filter((st) =>
                      isAllowedCodStatusTransition(
                        codStatusTarget.status,
                        codStatusTarget.delivery_status,
                        st,
                      ),
                    )
                    .map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setCodNextDeliveryStatus(st)}
                        className={`px-3 py-2 rounded-lg border text-xs font-semibold cursor-pointer ${
                          codNextDeliveryStatus === st
                            ? st === 'RETURNED'
                              ? 'border-amber-500 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                              : 'border-red-500 bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-200'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {st === 'FAILED'
                          ? locale === 'km'
                            ? 'ដឹកជញ្ជូនបរាជ័យ'
                            : 'Failed Delivery'
                          : locale === 'km'
                            ? 'ត្រឡប់វិញ'
                            : 'Returned to Sender'}
                      </button>
                    ))}
                </div>
              </div>
            ) : (
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ស្ថានភាពដឹកជញ្ជូន *' : 'Delivery Status *'}
                </span>
                <select
                  value={codNextDeliveryStatus}
                  onChange={(e) =>
                    setCodNextDeliveryStatus(
                      e.target.value as Exclude<CodDeliveryStatus, 'COLLECTED'>,
                    )
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  {(
                    [
                      'PENDING_DISPATCH',
                      'IN_TRANSIT',
                      'DELIVERED',
                      'FAILED',
                      'RETURNED',
                    ] as const
                  )
                    .filter((st) =>
                      isAllowedCodStatusTransition(
                        codStatusTarget.status,
                        codStatusTarget.delivery_status,
                        st,
                      ),
                    )
                    .map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                </select>
              </label>
            )}

            {codNextDeliveryStatus === 'RETURNED' && (
              <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-[11px] text-amber-800 dark:text-amber-200">
                {locale === 'km'
                  ? 'ការជ្រើសត្រឡប់វិញ នឹងដាក់ទំនិញចូលស្ថានភាពរង់ចាំត្រួតពិនិត្យឃ្លាំង។ ទំនិញមិនទាន់អាចលក់វិញបានទេ ហើយបំណុលនៅបើកដដែលរហូតដល់បុគ្គលិកឃ្លាំងបញ្ជាក់ទទួល។'
                  : 'Selecting RETURNED places returned units into warehouse pending inspection (RETURN_PENDING). Stock is not sellable and COD receivable stays open until warehouse confirmation.'}
              </div>
            )}
            {codNextDeliveryStatus === 'FAILED' && (
              <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300">
                {messages.phase5.codFailedHint}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ក្រុមហ៊ុនដឹកជញ្ជូន' : 'Shipping Provider'}
                </span>
                <select
                  value={codShippingProviderId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setCodShippingProviderId(nextId);
                    const found = couriers.find((c) => c.id === nextId);
                    if (found) {
                      setCodCourierName(locale === 'km' ? found.nameKm : found.nameEn);
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="">
                    {locale === 'km' ? '— បញ្ចូលឈ្មោះដោយដៃ —' : '— Manual Rider / Courier —'}
                  </option>
                  {couriers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {locale === 'km' ? c.nameKm : c.nameEn}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ឈ្មោះអ្នកដឹកជញ្ជូន' : 'Courier / Rider Name'}
                </span>
                <input
                  value={codCourierName}
                  onChange={(e) => setCodCourierName(e.target.value)}
                  placeholder={locale === 'km' ? 'ឈ្មោះក្រុមហ៊ុន ឬអ្នកដឹក...' : 'J&T, Virak Buntham, Rider...'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'លេខទូរស័ព្ទអ្នកទទួល' : 'Recipient Phone'}
              </span>
              <input
                value={codPhone}
                onChange={(e) => setCodPhone(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'អាសយដ្ឋានដឹកជញ្ជូន' : 'Delivery Address'}
              </span>
              <input
                value={codAddress}
                onChange={(e) => setCodAddress(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'កំណត់ចំណាំ' : 'Notes'}
              </span>
              <input
                value={codStatusNotes}
                onChange={(e) => setCodStatusNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCodStatusTarget(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                disabled={codSubmitting}
                className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
              >
                {codSubmitting ? messages.controls.checking : messages.controls.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Collect COD Payment Modal */}
      {codCollectTarget && (() => {
        const selectedMethod = paymentMethods.find((m) => m.id === codCollectMethodId) ?? null;
        const requiresCashSession = Boolean(selectedMethod?.affectsCashSession);
        const fx = Number(codCollectTarget.fx_rate_snapshot) || 4100;
        const remainingUsd = roundUsd(Number(codCollectTarget.outstanding_usd));
        const remainingKhr = roundKhr(remainingUsd * fx);

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
            <form
              onSubmit={(e) => void handleCollectCod(e)}
              className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  {locale === 'km' ? 'ប្រមូលប្រាក់ទូទាត់ពេលដឹកដល់' : 'Collect COD Payment'} ·{' '}
                  {codCollectTarget.invoice_number}
                </h3>
                <button
                  type="button"
                  onClick={() => setCodCollectTarget(null)}
                  className="cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs flex items-center justify-between tabular-nums">
                <span className="text-slate-600 dark:text-slate-400">
                  {locale === 'km' ? 'ទឹកប្រាក់ត្រូវប្រមូល' : 'Balance Due'}
                </span>
                <span className="font-semibold text-amber-700 dark:text-amber-400">
                  {formatMoney(remainingUsd, 'USD')} ({formatMoney(remainingKhr, 'KHR')})
                </span>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'វិធីសាស្ត្រទូទាត់ *' : 'Payment Method *'}
                </span>
                <select
                  required
                  value={codCollectMethodId}
                  onChange={(e) => setCodCollectMethodId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  {paymentMethods.map((m) => (
                    <option key={m.id} value={m.id}>
                      {locale === 'km' ? m.nameKm : m.nameEn} ({m.code})
                    </option>
                  ))}
                </select>
              </label>

              {requiresCashSession && (
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'វគ្គសាច់ប្រាក់របស់អ្នក *' : 'Your Open Cash Session *'}
                  </span>
                  {openSessions.length > 0 ? (
                    <select
                      required
                      value={codCollectCashSessionId}
                      onChange={(e) => setCodCollectCashSessionId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      {openSessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.registerCode} · {s.sessionNumber}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-[11px] text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
                      <span>
                        {locale === 'km'
                          ? 'គណនីរបស់អ្នកមិនទាន់មានវគ្គសាច់ប្រាក់បើកទេ។'
                          : 'No open cash session found for your account.'}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCodCollectTarget(null);
                          setSubTab('cashSessions');
                          setShowOpenSession(true);
                        }}
                        className="font-semibold underline shrink-0 cursor-pointer"
                      >
                        {messages.phase5.newCashSession}
                      </button>
                    </div>
                  )}
                </label>
              )}

              <div className="grid grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'រូបិយប័ណ្ណ' : 'Currency'}
                  </span>
                  <select
                    value={codCollectCurrency}
                    onChange={(e) => {
                      const nextCur = e.target.value as CurrencyCode;
                      setCodCollectCurrency(nextCur);
                      setCodCollectAmount(
                        nextCur === 'KHR' ? String(remainingKhr) : String(remainingUsd),
                      );
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="USD">{locale === 'km' ? 'ដុល្លារ' : 'USD'}</option>
                    <option value="KHR">{locale === 'km' ? 'រៀល' : 'KHR'}</option>
                  </select>
                </label>
                <label className="col-span-2 block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'ចំនួនប្រាក់ប្រមូលបាន *' : 'Collected Amount *'}
                  </span>
                  <input
                    type="number"
                    required
                    min={codCollectCurrency === 'KHR' ? '100' : '0.01'}
                    step={codCollectCurrency === 'KHR' ? '100' : '0.01'}
                    value={codCollectAmount}
                    onChange={(e) => setCodCollectAmount(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'លេខយោង / វិក្កយបត្រធនាគារ' : 'Reference / Slip #'}
                </span>
                <input
                  value={codCollectRef}
                  onChange={(e) => setCodCollectRef(e.target.value)}
                  placeholder={
                    locale === 'km' ? 'លេខយោងធនាគារ ឬបង្កាន់ដៃដឹកជញ្ជូន...' : 'ABA ref, Wing slip, courier receipt...'
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'កំណត់ចំណាំ' : 'Notes'}
                </span>
                <input
                  value={codCollectNotes}
                  onChange={(e) => setCodCollectNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCodCollectTarget(null)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  disabled={codCollecting || (requiresCashSession && !codCollectCashSessionId)}
                  className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {codCollecting
                    ? messages.controls.checking
                    : locale === 'km'
                      ? 'បញ្ជាក់ការប្រមូលប្រាក់'
                      : 'Confirm COD Collection'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Open / Close / Review Cash Session & New Register Modals */}
      {showOpenSession && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleOpenSession(e)}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{messages.phase5.newCashSession}</h3>
              <button
                type="button"
                onClick={() => setShowOpenSession(false)}
                className="cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'បញ្ជរគិតលុយ' : 'Register'}</span>
              <select
                required
                value={openRegisterId}
                onChange={(e) => setOpenRegisterId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                {registers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} · {locale === 'km' ? r.nameKm : r.nameEn}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'សាច់ប្រាក់ដើមគ្រា (ដុល្លារ)' : 'Opening USD'}
                </span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={openUsd}
                  onChange={(e) => setOpenUsd(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'សាច់ប្រាក់ដើមគ្រា (រៀល)' : 'Opening KHR'}
                </span>
                <input
                  type="number"
                  min={0}
                  step="100"
                  value={openKhr}
                  onChange={(e) => setOpenKhr(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowOpenSession(false)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
              >
                {messages.phase5.newCashSession}
              </button>
            </div>
          </form>
        </div>
      )}

      {closeTargetSession && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCloseSession(e)}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {messages.phase5.closeCashSession} · {closeTargetSession.sessionNumber}
              </h3>
              <button
                type="button"
                onClick={() => setCloseTargetSession(null)}
                className="cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                {locale === 'km' ? 'ចំនួនរំពឹងទុក៖' : 'Expected:'}{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {formatMoney(closeTargetSession.expectedUsd, 'USD')}
                </strong>{' '}
                / <strong>{formatMoney(closeTargetSession.expectedKhr, 'KHR')}</strong>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActualUsd(String(closeTargetSession.expectedUsd));
                  setActualKhr(String(closeTargetSession.expectedKhr));
                }}
                className="px-2.5 py-1 rounded-md bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 text-[11px] font-semibold cursor-pointer"
              >
                {locale === 'km' ? 'បំពេញស្មើរំពឹងទុក' : 'Match Expected'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ប្រាក់ជាក់ស្តែង (ដុល្លារ)' : 'Actual USD'}
                </span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={actualUsd}
                  onChange={(e) => setActualUsd(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ប្រាក់ជាក់ស្តែង (រៀល)' : 'Actual KHR'}
                </span>
                <input
                  type="number"
                  min={0}
                  step="100"
                  required
                  value={actualKhr}
                  onChange={(e) => setActualKhr(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
            </div>
            {(() => {
              const diffUsd = roundUsd((Number(actualUsd) || 0) - closeTargetSession.expectedUsd);
              const diffKhr = roundKhr((Number(actualKhr) || 0) - closeTargetSession.expectedKhr);
              const hasDiff = Math.abs(diffUsd) >= 0.01 || Math.abs(diffKhr) >= 100;
              return (
                <div
                  className={`px-3 py-2 rounded-lg text-xs flex items-center justify-between tabular-nums ${
                    hasDiff
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                      : 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                  }`}
                >
                  <span>{locale === 'km' ? 'គម្លាត (ជាក់ស្តែង - រំពឹងទុក)៖' : 'Difference (Actual - Expected):'}</span>
                  <span className="font-bold">
                    {formatMoney(diffUsd, 'USD')} / {formatMoney(diffKhr, 'KHR')}
                  </span>
                </div>
              );
            })()}
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'កំណត់ចំណាំបិទវគ្គ' : 'Closing Notes'}
              </span>
              <input
                value={closingNotes}
                onChange={(e) => setClosingNotes(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCloseTargetSession(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-amber-700 text-white text-xs font-medium cursor-pointer"
              >
                {messages.phase5.closeCashSession}
              </button>
            </div>
          </form>
        </div>
      )}

      {reviewTargetSession && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleReviewSession(e)}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {locale === 'km' ? 'ត្រួតពិនិត្យវគ្គ' : 'Review'} {reviewTargetSession.sessionNumber}
              </h3>
              <button
                type="button"
                onClick={() => setReviewTargetSession(null)}
                className="cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'កំណត់ចំណាំត្រួតពិនិត្យ' : 'Review Notes'}
              </span>
              <input
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReviewTargetSession(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
              >
                {locale === 'km' ? 'បញ្ជាក់ការត្រួតពិនិត្យ' : 'Confirm Review'}
              </button>
            </div>
          </form>
        </div>
      )}

      {showNewReg && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCreateRegister(e)}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {locale === 'km' ? 'បញ្ជរគិតលុយថ្មី' : 'New Cash Register'}
              </h3>
              <button type="button" onClick={() => setShowNewReg(false)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'កូដ *' : 'Code *'}</span>
              <input
                required
                value={regCode}
                onChange={(e) => setRegCode(e.target.value)}
                placeholder="REG-03"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ឈ្មោះ (ភាសាអង់គ្លេស) *' : 'Name (EN) *'}
              </span>
              <input
                required
                value={regNameEn}
                onChange={(e) => setRegNameEn(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ឈ្មោះ (ភាសាខ្មែរ) *' : 'Name (KM) *'}
              </span>
              <input
                required
                value={regNameKm}
                onChange={(e) => setRegNameKm(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewReg(false)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
              >
                {messages.controls.create}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* COD Return Warehouse Confirmation Modal */}
      {codConfirmTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleConfirmCodReturn(e)}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {messages.phase5.confirmCodReturn} · {codConfirmTarget.invoice_number}
              </h3>
              <button
                type="button"
                onClick={() => setCodConfirmTarget(null)}
                className="cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'លទ្ធផលត្រួតពិនិត្យស្តុក *' : 'Warehouse Inspection Outcome *'}
              </span>
              <select
                value={codConfirmCondition}
                onChange={(e) =>
                  setCodConfirmCondition(e.target.value as 'AVAILABLE' | 'DAMAGED')
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="AVAILABLE">
                  {locale === 'km' ? 'ស្តុកលក់បាន' : 'AVAILABLE (Sellable Stock)'}
                </option>
                <option value="DAMAGED">
                  {locale === 'km' ? 'ខូចខាត' : 'DAMAGED (Quarantine / Repair)'}
                </option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'កំណត់ចំណាំឃ្លាំង' : 'Inspection Notes'}
              </span>
              <input
                value={codConfirmNotes}
                onChange={(e) => setCodConfirmNotes(e.target.value)}
                placeholder={
                  locale === 'km'
                    ? 'ឧ. កញ្ចប់នៅល្អ ឬខូចខាត...'
                    : 'e.g. Package sealed and verified in WH-MAIN'
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCodConfirmTarget(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                disabled={codConfirming}
                className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
              >
                {codConfirming ? messages.controls.checking : messages.phase5.confirmCodReturn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* COD Not Received / Returned Modal */}
      {codNotReceivedTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitCodNotReceived}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {messages.phase5.codConfirmNotReceivedTitle} · {codNotReceivedTarget.invoiceNumber}
              </h3>
              <button
                type="button"
                onClick={() => setCodNotReceivedTarget(null)}
                className="cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300 block">
                {messages.phase5.codNotReceivedOutcomeLabel}
              </span>
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => setCodNotReceivedOutcome('FAILED')}
                  className={`px-3 py-2.5 rounded-lg border text-left font-medium cursor-pointer ${
                    codNotReceivedOutcome === 'FAILED'
                      ? 'border-rose-600 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {messages.phase5.codNotReceivedOutcomeFailed}
                </button>
                <button
                  type="button"
                  onClick={() => setCodNotReceivedOutcome('RETURNED')}
                  className={`px-3 py-2.5 rounded-lg border text-left font-medium cursor-pointer ${
                    codNotReceivedOutcome === 'RETURNED'
                      ? 'border-amber-600 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {messages.phase5.codNotReceivedOutcomeReturned}
                </button>
              </div>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                {messages.phase5.codNotReceivedReasonLabel}
              </span>
              <input
                type="text"
                value={codNotReceivedReason}
                onChange={(e) => setCodNotReceivedReason(e.target.value)}
                placeholder={
                  locale === 'km'
                    ? 'ឧ. អតិថិជនមិនទទួលទូរស័ព្ទ ឬបដិសេធទំនិញ...'
                    : 'e.g. Customer unreachable / refused delivery'
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCodNotReceivedTarget(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                disabled={codNotReceivedSubmitting}
                className="px-4 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
              >
                {codNotReceivedSubmitting
                  ? messages.controls.checking
                  : messages.phase5.codNotReceivedBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Attach / Edit Courier Waybill Modal */}
      <WaybillAttachModal
        isOpen={waybillModalOpen}
        sale={waybillTargetSale}
        couriers={couriers}
        feeRules={feeRules}
        initialShipment={waybillTargetShipment}
        accessToken={accessToken}
        locale={locale}
        messages={messages}
        isAdmin={isAdminProfile}
        canApproveVariance={canApproveVariance}
        onClose={() => {
          setWaybillModalOpen(false);
          setWaybillTargetSale(null);
          setWaybillTargetShipment(null);
        }}
        onSaved={async () => {
          setWaybillModalOpen(false);
          setWaybillTargetSale(null);
          setWaybillTargetShipment(null);
          setCourierRefreshSignal((n) => n + 1);
          await loadAll();
        }}
      />
      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
