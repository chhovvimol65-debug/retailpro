import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Eye,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  Wallet,
  X,
} from 'lucide-react';
import { Phase5SchemaNotice, usePhase5SchemaReady } from '@/src/components/common/Phase5SchemaNotice';
import { ThermalReceiptContent } from '@/src/components/common/ThermalReceiptContent';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  CashRegisterRecord,
  CashSessionRecord,
  CurrencyCode,
  CustomerRecord,
  PosDiscountType,
  PosPriceType,
  RoleDiscountLimitRecord,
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
  seller_name_snapshot: string;
  notes: string | null;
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
}

interface SalesReturnRow {
  id: string;
  return_number: string;
  sale_id: string;
  reason: string;
  total_refund_usd: number;
  total_debt_reduction_usd: number;
  created_at: string;
  sales?: { invoice_number?: string } | null;
  customers?: { customer_code?: string; name_en?: string; name_km?: string } | null;
  sales_return_items?: Array<{
    id: string;
    stock_condition: 'AVAILABLE' | 'DAMAGED';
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

type HistorySubTab = 'invoices' | 'returnsAndVoids' | 'cashSessions' | 'posSettings';

export function SalesHistoryCashPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const schemaReady = usePhase5SchemaReady();

  const [subTab, setSubTab] = useState<HistorySubTab>('invoices');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [sales, setSales] = useState<SaleRow[]>([]);
  const [returns, setReturns] = useState<SalesReturnRow[]>([]);
  const [voidRequests, setVoidRequests] = useState<SaleVoidRequestRow[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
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

  // Void Modal
  const [voidSale, setVoidSale] = useState<SaleRow | null>(null);
  const [voidReason, setVoidReason] = useState('');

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

  // Threshold form
  const [threshType, setThreshType] = useState<'SALE_VOID' | 'SALES_RETURN'>('SALE_VOID');
  const [threshRoleId, setThreshRoleId] = useState('');
  const [threshAutoMax, setThreshAutoMax] = useState('10');
  const [threshAdminAbove, setThreshAdminAbove] = useState('50');

  const canVoid = hasPermission('sales.void');
  const canManageSettings = hasPermission('settings.manage');

  const loadAll = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const [salesRes, retRes, voidRes, custRes, regRes, sessRes, limRes, threshRes, sysRes] =
        await Promise.all([
          apiFetch<{ ok: true; sales: SaleRow[] }>(`/api/sales${qs}`, { accessToken, locale }),
          apiFetch<{ ok: true; returns: SalesReturnRow[] }>('/api/sales-returns', {
            accessToken,
            locale,
          }),
          apiFetch<{ ok: true; voidRequests: SaleVoidRequestRow[] }>('/api/sale-voids', {
            accessToken,
            locale,
          }),
          apiFetch<{ ok: true; customers: CustomerRecord[] }>('/api/customers', {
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
          apiFetch<{ ok: true; thresholds: VoidApprovalThresholdRecord[] }>(
            '/api/pos/void-thresholds',
            { accessToken, locale },
          ),
          apiFetch<{ ok: true; settings: SystemSettingsRecord }>('/api/settings/system', {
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
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR, openRegisterId, profile?.id, returnCashSessionId, search]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openNonFinancialEdit = (sale: SaleRow) => {
    setEditSale(sale);
    setEditCustomerId(sale.customer_id ?? '');
    setEditPhone(sale.customer_phone_snapshot ?? '');
    setEditAddress(sale.customer_address_snapshot ?? '');
    setEditNotes(sale.notes ?? '');
  };

  const handleSaveNonFinancial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !editSale) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/sales/${editSale.id}/nonfinancial`, {
        method: 'PATCH',
        accessToken,
        locale,
        body: {
          customerId: editCustomerId || null,
          customerPhone: editPhone.trim(),
          customerAddress: editAddress.trim(),
          notes: editNotes.trim(),
        },
      });
      setEditSale(null);
      setNotice(
        locale === 'km'
          ? 'បានកែប្រែព័ត៌មានមិនមែនហិរញ្ញវត្ថុរួចរាល់'
          : 'Non-financial invoice metadata updated',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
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

  const handleSubmitVoidRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !voidSale) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: true;
        autoExecuted: boolean;
        requiresAdminApproval: boolean;
      }>(`/api/sales/${voidSale.id}/void-request`, {
        method: 'POST',
        accessToken,
        locale,
        body: { reason: voidReason.trim() },
      });
      setVoidSale(null);
      setVoidReason('');
      setNotice(
        res.autoExecuted
          ? locale === 'km'
            ? 'វិក្កយបត្រត្រូវបានបោះបង់ និងស្តារស្តុកដោយស្វ័យប្រវត្តិ'
            : 'Sale voided & stock restored automatically'
          : locale === 'km'
            ? 'សំណើបោះបង់ត្រូវបានដាក់ជូនសម្រាប់ការអនុម័ត'
            : 'Void request submitted for approval',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleVoidDecision = async (id: string, approve: boolean) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/sale-voids/${id}/${approve ? 'approve' : 'reject'}`, {
        method: 'POST',
        accessToken,
        locale,
        body: approve ? {} : { reason: 'Rejected by reviewer' },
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
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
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
      setNotice(`Opened ${res.sessionNumber}`);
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
      setNotice(locale === 'km' ? 'បានរក្សាទុកកម្រិតអនុម័ត Void' : 'Void threshold saved');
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
            { id: 'invoices', label: locale === 'km' ? 'វិក្កយបត្រលក់' : 'Sales Invoices' },
            {
              id: 'returnsAndVoids',
              label: locale === 'km' ? 'ប្រគល់ទំនិញ & បោះបង់' : 'Returns & Voids',
            },
            { id: 'cashSessions', label: locale === 'km' ? 'វគ្គសាច់ប្រាក់' : 'Cash Sessions' },
            {
              id: 'posSettings',
              label: locale === 'km' ? 'ដែនកំណត់បញ្ចុះតម្លៃ & Void' : 'POS Limits & Thresholds',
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
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                locale === 'km'
                  ? 'ស្វែងរកតាមលេខវិក្កយបត្រ ឈ្មោះអតិថិជន ឬទូរស័ព្ទ...'
                  : 'Search by invoice #, customer name, or phone...'
              }
              className="w-full bg-transparent text-sm focus:outline-none"
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Invoice #</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'អតិថិជន' : 'Customer'}</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3 text-right">Paid</th>
                  <th className="px-4 py-3 text-right">Due</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {sales.map((sale) => (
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
                    <td className="px-4 py-3 text-xs font-medium">{sale.status}</td>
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
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setPreviewSale(sale)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>{locale === 'km' ? 'មើល' : 'View'}</span>
                        </button>
                        {sale.status !== 'VOIDED' && canVoid && (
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
                          (sale.sale_items ?? []).some(
                            (it) => it.quantity_pcs - it.returned_qty_pcs > 0,
                          ) && (
                            <button
                              type="button"
                              onClick={() => openReturnModal(sale)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>{locale === 'km' ? 'ប្រគល់' : 'Return'}</span>
                            </button>
                          )}
                        {canVoid &&
                          sale.status !== 'VOIDED' &&
                          sale.status !== 'VOID_PENDING' && (
                            <button
                              type="button"
                              onClick={() => {
                                setVoidSale(sale);
                                setVoidReason('');
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                            >
                              <ShieldAlert className="w-3.5 h-3.5" />
                              <span>Void</span>
                            </button>
                          )}
                      </div>
                    </td>
                  </tr>
                ))}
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
                {locale === 'km' ? 'សំណើបោះបង់វិក្កយបត្រ (Sale Void Requests)' : 'Sale Void Requests'}
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold">
                  <tr>
                    <th className="px-4 py-3">Void #</th>
                    <th className="px-4 py-3">Invoice #</th>
                    <th className="px-4 py-3">Reason</th>
                    <th className="px-4 py-3 text-right">Amount USD</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {voidRequests.map((vr) => {
                    const isSelf = vr.requested_by === profile?.id;
                    const needsAdminOnly = vr.requires_admin_approval && profile?.roleKey !== 'admin';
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
                          {vr.requires_admin_approval && ' (Admin)'}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {vr.status === 'PENDING_APPROVAL' && canVoid && !isSelf && !needsAdminOnly ? (
                            <div className="inline-flex gap-2">
                              <button
                                type="button"
                                onClick={() => void handleVoidDecision(vr.id, true)}
                                className="px-2.5 py-1 rounded bg-emerald-700 text-white font-medium cursor-pointer"
                              >
                                {messages.phase3.approve}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleVoidDecision(vr.id, false)}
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
                    <th className="px-4 py-3">Return #</th>
                    <th className="px-4 py-3">Invoice #</th>
                    <th className="px-4 py-3">Reason</th>
                    <th className="px-4 py-3 text-right">Refund USD</th>
                    <th className="px-4 py-3 text-right">Debt Reduced</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {returns.map((ret) => (
                    <tr key={ret.id}>
                      <td className="px-4 py-3 font-mono font-semibold">{ret.return_number}</td>
                      <td className="px-4 py-3 font-mono">{ret.sales?.invoice_number ?? '—'}</td>
                      <td className="px-4 py-3">{ret.reason}</td>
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

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold">
                  <tr>
                    <th className="px-4 py-3">Session #</th>
                    <th className="px-4 py-3">Register</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Expected USD</th>
                    <th className="px-4 py-3 text-right">Expected KHR</th>
                    <th className="px-4 py-3 text-right">Diff USD / KHR</th>
                    <th className="px-4 py-3 text-right">Actions</th>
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
                          {sess.status}
                        </span>
                        {sess.reviewedAt && (
                          <span className="ml-1.5 text-[10px] text-teal-700 dark:text-teal-400">
                            · Reviewed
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
                        {sess.status === 'OPEN' ? (
                          sess.openedBy === profile?.id || canVoid ? (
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
                          ) : (
                            '—'
                          )
                        ) : canVoid && !sess.reviewedAt ? (
                          <button
                            type="button"
                            onClick={() => {
                              setReviewTargetSession(sess);
                              setReviewNotes('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-teal-700 text-teal-700 dark:text-teal-400 font-medium cursor-pointer"
                          >
                            <Check className="w-3 h-3" />
                            <span>Review</span>
                          </button>
                        ) : (
                          '—'
                        )}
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
                    <th className="px-4 py-3">Role</th>
                    <th className="px-4 py-3">Max %</th>
                    <th className="px-4 py-3">Max USD</th>
                    <th className="px-4 py-3">Wholesale</th>
                    <th className="px-4 py-3">Credit Sale</th>
                    <th className="px-4 py-3 text-right">Save</th>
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
              {locale === 'km' ? 'ដែនកំណត់ការអនុម័ត Void (Void Thresholds)' : 'Void Approval Thresholds'}
            </h2>
            {canManageSettings && (
              <form
                onSubmit={(e) => void handleSaveThreshold(e)}
                className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end"
              >
                <label className="block space-y-1">
                  <span className="text-xs font-medium">Type</span>
                  <select
                    value={threshType}
                    onChange={(e) => setThreshType(e.target.value as 'SALE_VOID' | 'SALES_RETURN')}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="SALE_VOID">SALE_VOID</option>
                    <option value="SALES_RETURN">SALES_RETURN</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">Role Scope</span>
                  <select
                    value={threshRoleId}
                    onChange={(e) => setThreshRoleId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="">All Roles (Default)</option>
                    {discountLimits.map((l) => (
                      <option key={l.roleId} value={l.roleId}>
                        {l.roleKey}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">Auto-Approve Max ($)</span>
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
                  <span className="text-xs font-medium">Admin Above ($)</span>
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
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Role</th>
                    <th className="px-3 py-2 text-right">Auto-Approve Max</th>
                    <th className="px-3 py-2 text-right">Requires Admin Above</th>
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

      {/* Non-Financial Edit Modal */}
      {editSale && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSaveNonFinancial(e)}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {locale === 'km' ? 'កែប្រែព័ត៌មានមិនមែនហិរញ្ញវត្ថុ' : 'Edit Non-Financial Info'} ·{' '}
                {editSale.invoice_number}
              </h3>
              <button type="button" onClick={() => setEditSale(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Customer</span>
              <select
                value={editCustomerId}
                onChange={(e) => setEditCustomerId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">Walk-in Customer</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} · {locale === 'km' ? c.nameKm : c.nameEn}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Phone</span>
              <input
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Address</span>
              <input
                value={editAddress}
                onChange={(e) => setEditAddress(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Notes</span>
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
                <span className="text-xs font-medium">Reason *</span>
                <input
                  required
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">Cash Session (for refund out)</span>
                <select
                  value={returnCashSessionId}
                  onChange={(e) => setReturnCashSessionId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="">None</option>
                  {openSessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.registerCode} · {s.sessionNumber}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="space-y-2">
              {(returnSale.sale_items ?? []).map((item) => {
                const remaining = Math.max(0, item.quantity_pcs - item.returned_qty_pcs);
                if (remaining === 0) return null;
                const d = returnDrafts[item.id];
                if (!d) return null;
                return (
                  <div
                    key={item.id}
                    className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center text-xs"
                  >
                    <label className="sm:col-span-4 flex items-center gap-2">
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
                        {item.sku_snapshot} (Max {remaining})
                      </span>
                    </label>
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
                      className="sm:col-span-3 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="AVAILABLE">AVAILABLE</option>
                      <option value="DAMAGED">DAMAGED</option>
                    </select>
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
                      placeholder="Qty"
                      className="sm:col-span-2 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                    />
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
                      placeholder="Refund $"
                      className="sm:col-span-3 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                    />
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

      {/* Void Request Modal */}
      {voidSale && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSubmitVoidRequest(e)}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Void Sale · {voidSale.invoice_number}</h3>
              <button type="button" onClick={() => setVoidSale(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Void Reason *</span>
              <input
                required
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVoidSale(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-red-700 text-white text-xs font-medium cursor-pointer"
              >
                {messages.phase3.submit}
              </button>
            </div>
          </form>
        </div>
      )}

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
              <span className="text-xs font-medium">Register</span>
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
                <span className="text-xs font-medium">Opening USD</span>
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
                <span className="text-xs font-medium">Opening KHR</span>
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
            <div className="text-xs text-slate-500 tabular-nums">
              Expected: {formatMoney(closeTargetSession.expectedUsd, 'USD')} /{' '}
              {formatMoney(closeTargetSession.expectedKhr, 'KHR')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium">Actual USD</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={actualUsd}
                  onChange={(e) => setActualUsd(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">Actual KHR</span>
                <input
                  type="number"
                  min={0}
                  step="100"
                  required
                  value={actualKhr}
                  onChange={(e) => setActualKhr(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Closing Notes</span>
              <input
                value={closingNotes}
                onChange={(e) => setClosingNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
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
              <h3 className="text-sm font-semibold">Review {reviewTargetSession.sessionNumber}</h3>
              <button
                type="button"
                onClick={() => setReviewTargetSession(null)}
                className="cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Review Notes</span>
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
                Confirm Review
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
              <h3 className="text-sm font-semibold">New Cash Register</h3>
              <button type="button" onClick={() => setShowNewReg(false)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Code *</span>
              <input
                required
                value={regCode}
                onChange={(e) => setRegCode(e.target.value)}
                placeholder="REG-03"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Name (EN) *</span>
              <input
                required
                value={regNameEn}
                onChange={(e) => setRegNameEn(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Name (KM) *</span>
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
    </div>
  );
}
