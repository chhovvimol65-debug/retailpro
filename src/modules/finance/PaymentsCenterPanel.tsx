import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  ActionConfirmDialog,
  type ConfirmActionSpec,
} from '@/src/components/common/ActionConfirmDialog';
import { Phase6SchemaNotice, usePhase6SchemaReady } from '@/src/components/common/Phase6SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney, fromUnits4, toUnits4 } from '@/src/lib/utils/currency';
import {
  buildFullAllocationMap,
  computeFinanceOverviewSummary,
  convertTenderToUsd,
} from '@/src/lib/utils/finance';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  CashSessionRecord as CashSessionType,
  CurrencyCode as CurrencyType,
  ExpenseRecord,
  PaymentMethodRecord,
  PaymentMethodType,
  PaymentScope,
} from '@/src/types/domain';
import type { DebtAgingBuckets as AgingBucketsType } from '@/src/lib/utils/finance';

interface CustomerDebtRow {
  id: string;
  customerCode: string;
  customerType: string;
  nameEn: string;
  nameKm: string;
  phone: string | null;
  creditLimitUsd: number;
  outstandingBalanceUsd: number;
  availableCreditUsd: number;
  aging: AgingBucketsType;
  openInvoices: Array<{
    id: string;
    invoiceNumber: string;
    status: string;
    totalUsd: number;
    paidUsd: number;
    outstandingUsd: number;
    createdAt: string;
  }>;
}

interface SupplierPayableRow {
  id: string;
  code: string;
  nameEn: string;
  nameKm: string;
  phone: string | null;
  paymentTermsDays: number;
  totalPayableUsd: number;
  totalPaidUsd: number;
  outstandingBalanceUsd: number;
  openReceipts: Array<{
    id: string;
    receiptNumber: string;
    poNumber: string;
    totalPayableUsd: number;
    paidUsd: number;
    outstandingUsd: number;
    confirmedAt: string;
  }>;
}

interface ShippingPayableRow {
  id: string;
  trackingNumber: string | null;
  poNumber: string;
  providerNameEn: string;
  providerNameKm: string;
  deliveryStatus: string;
  shopShareUsd: number;
  paidUsd: number;
  outstandingUsd: number;
}

interface PaymentHistoryRow {
  id: string;
  payment_number: string;
  payment_direction: string;
  payment_scope: PaymentScope;
  status: 'POSTED' | 'REVERSED';
  payment_date: string;
  currency_code: CurrencyType;
  fx_rate_snapshot: number;
  total_amount_usd: number;
  allocated_amount_usd: number;
  notes: string | null;
  reversal_reason: string | null;
  created_at: string;
  customers: { customer_code?: string; name_en?: string; name_km?: string } | null;
  suppliers: { code?: string; name_en?: string; name_km?: string } | null;
  payment_tenders: Array<{
    id: string;
    payment_method_code: string;
    currency_code: CurrencyType;
    amount_original: number;
    amount_usd: number;
    reference_no: string | null;
  }>;
  payment_allocations: Array<{
    id: string;
    allocated_usd: number;
    is_reversed: boolean;
    sales?: { invoice_number?: string } | null;
    purchase_receipts?: { receipt_number?: string } | null;
    expenses?: { expense_number?: string; title_en?: string } | null;
    purchase_shipments?: { tracking_number?: string | null } | null;
  }>;
}

type PaymentTab = 'record' | 'customerDebt' | 'supplierPayables' | 'history' | 'methods';

export function PaymentsCenterPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const schemaReady = usePhase6SchemaReady();

  const [tab, setTab] = useState<PaymentTab>('record');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [fxRate, setFxRate] = useState(4100);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodRecord[]>([]);
  const [openSessions, setOpenSessions] = useState<CashSessionType[]>([]);
  const [customerDebt, setCustomerDebt] = useState<CustomerDebtRow[]>([]);
  const [overallAging, setOverallAging] = useState<AgingBucketsType | null>(null);
  const [supplierPayables, setSupplierPayables] = useState<SupplierPayableRow[]>([]);
  const [shippingPayables, setShippingPayables] = useState<ShippingPayableRow[]>([]);
  const [unpaidExpenses, setUnpaidExpenses] = useState<ExpenseRecord[]>([]);
  const [payments, setPayments] = useState<PaymentHistoryRow[]>([]);

  // Unified Payment Builder State
  const [scope, setScope] = useState<PaymentScope>('CUSTOMER_RECEIPT');
  const [selectedPartyId, setSelectedPartyId] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [paymentDate, setPaymentDate] = useState(() =>
    new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10),
  );
  const [paymentNotes, setPaymentNotes] = useState('');
  const [allocationAmounts, setAllocationAmounts] = useState<Record<string, string>>({});
  const [tenders, setTenders] = useState<
    Array<{ paymentMethodId: string; currencyCode: CurrencyType; amountOriginal: string; referenceNo: string }>
  >([]);
  const [paymentIdempotencyKey, setPaymentIdempotencyKey] = useState<string>(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `pay-${crypto.randomUUID()}`
      : `pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  );
  const [debtSearch, setDebtSearch] = useState('');

  // Confirmation dialog state
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

  // Payment method create / edit state
  const [editingPmId, setEditingPmId] = useState<string | null>(null);
  const [pmCode, setPmCode] = useState('');
  const [pmType, setPmType] = useState<PaymentMethodType>('BANK_TRANSFER');
  const [pmNameEn, setPmNameEn] = useState('');
  const [pmNameKm, setPmNameKm] = useState('');
  const [pmAccount, setPmAccount] = useState('1020');
  const [pmAffectsCash, setPmAffectsCash] = useState(false);

  const canManageSettings = hasPermission('settings.manage');
  const canReverse =
    hasPermission('sales.void') || hasPermission('expenses.approve') || hasPermission('settings.manage');
  const canRecordCustomer = hasPermission('pos.access');
  const canRecordSupplier =
    hasPermission('payments.supplier.create') ||
    hasPermission('purchases.approve') ||
    hasPermission('expenses.approve');
  const canRecordExpense =
    hasPermission('expenses.approve') ||
    hasPermission('expenses.create') ||
    hasPermission('settings.manage');
  const canRecordAny = canRecordCustomer || canRecordSupplier || canRecordExpense;
  const canViewCustomerDebt = hasPermission('pos.access') || hasPermission('reports.view');
  const canViewSupplierPayables = hasPermission('purchases.view') || hasPermission('reports.view');

  const permittedScopes = useMemo<PaymentScope[]>(() => {
    const list: PaymentScope[] = [];
    if (canRecordCustomer) list.push('CUSTOMER_RECEIPT');
    if (canRecordSupplier) list.push('SUPPLIER_PAYABLE');
    if (canRecordExpense) list.push('EXPENSE_PAYMENT');
    if (canRecordSupplier) list.push('SHIPPING_PAYMENT');
    return list;
  }, [canRecordCustomer, canRecordExpense, canRecordSupplier]);

  useEffect(() => {
    if (permittedScopes.length > 0 && !permittedScopes.includes(scope)) {
      setScope(permittedScopes[0]!);
      setSelectedPartyId('');
      setAllocationAmounts({});
    }
  }, [permittedScopes, scope]);

  useEffect(() => {
    if (tab === 'record' && !canRecordAny) {
      setTab(canViewCustomerDebt ? 'customerDebt' : canViewSupplierPayables ? 'supplierPayables' : 'history');
    } else if (tab === 'customerDebt' && !canViewCustomerDebt) {
      setTab(canRecordAny ? 'record' : 'history');
    } else if (tab === 'supplierPayables' && !canViewSupplierPayables) {
      setTab(canRecordAny ? 'record' : 'history');
    }
  }, [canRecordAny, canViewCustomerDebt, canViewSupplierPayables, tab]);

  const loadAll = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [pmRes, payRes] = await Promise.all([
        apiFetch<{ ok: true; paymentMethods: PaymentMethodRecord[] }>('/api/payment-methods', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; payments: PaymentHistoryRow[] }>('/api/payments', {
          accessToken,
          locale,
        }),
      ]);

      setPaymentMethods(pmRes.paymentMethods);
      setPayments(payRes.payments);
      if (tenders.length === 0 && pmRes.paymentMethods[0]) {
        setTenders([
          {
            paymentMethodId: pmRes.paymentMethods[0].id,
            currencyCode: 'USD',
            amountOriginal: '',
            referenceNo: '',
          },
        ]);
      }

      if (hasPermission('pos.access') || hasPermission('reports.view')) {
        const [cdRes, csRes] = await Promise.all([
          apiFetch<{ ok: true; overallAging: AgingBucketsType; customers: CustomerDebtRow[] }>(
            '/api/finance/customer-debt',
            { accessToken, locale },
          ),
          hasPermission('pos.access')
            ? apiFetch<{ ok: true; sessions: CashSessionType[] }>('/api/cash-sessions?status=OPEN', {
                accessToken,
                locale,
              })
            : Promise.resolve({ ok: true as const, sessions: [] }),
        ]);
        const myOpenSessions = csRes.sessions.filter(
          (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
        );
        setOverallAging(cdRes.overallAging);
        setCustomerDebt(cdRes.customers);
        setOpenSessions(myOpenSessions);
        setSelectedSessionId((prev) =>
          myOpenSessions.some((s) => s.id === prev) ? prev : (myOpenSessions[0]?.id ?? ''),
        );
      }

      if (hasPermission('purchases.view') || hasPermission('reports.view')) {
        const [spRes, shpRes] = await Promise.all([
          apiFetch<{ ok: true; suppliers: SupplierPayableRow[] }>('/api/finance/supplier-payables', {
            accessToken,
            locale,
          }),
          apiFetch<{ ok: true; shipments: ShippingPayableRow[] }>('/api/finance/shipping-payables', {
            accessToken,
            locale,
          }),
        ]);
        setSupplierPayables(spRes.suppliers);
        setShippingPayables(shpRes.shipments);
      }

      if (
        hasPermission('expenses.create') ||
        hasPermission('expenses.approve') ||
        hasPermission('reports.view')
      ) {
        const expRes = await apiFetch<{ ok: true; expenses: ExpenseRecord[] }>('/api/expenses', {
          accessToken,
          locale,
        });
        setUnpaidExpenses(
          expRes.expenses.filter(
            (e) => (e.status === 'APPROVED' || e.status === 'PARTIAL_PAID') && e.outstandingUsd > 0.001,
          ),
        );
      }

      setFxRate(4100);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, hasPermission, locale, messages.errors.INTERNAL_ERROR, profile?.id, tenders.length]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const obligationOptions = useMemo(() => {
    if (scope === 'CUSTOMER_RECEIPT') {
      const cust = customerDebt.find((c) => c.id === selectedPartyId);
      return (cust?.openInvoices ?? []).map((inv) => ({
        id: inv.id,
        label: `${inv.invoiceNumber} (${inv.status})`,
        date: inv.createdAt.slice(0, 10),
        totalUsd: inv.totalUsd,
        paidUsd: inv.paidUsd,
        outstandingUsd: inv.outstandingUsd,
      }));
    }
    if (scope === 'SUPPLIER_PAYABLE') {
      const sup = supplierPayables.find((s) => s.id === selectedPartyId);
      return (sup?.openReceipts ?? []).map((rec) => ({
        id: rec.id,
        label: `${rec.receiptNumber} · PO ${rec.poNumber}`,
        date: rec.confirmedAt.slice(0, 10),
        totalUsd: rec.totalPayableUsd,
        paidUsd: rec.paidUsd,
        outstandingUsd: rec.outstandingUsd,
      }));
    }
    if (scope === 'EXPENSE_PAYMENT') {
      return unpaidExpenses.map((exp) => ({
        id: exp.id,
        label: `${exp.expenseNumber} — ${locale === 'km' ? exp.titleKm : exp.titleEn}`,
        date: exp.expenseDate,
        totalUsd: exp.amountUsd,
        paidUsd: exp.paidUsd,
        outstandingUsd: exp.outstandingUsd,
      }));
    }
    return shippingPayables.map((shp) => ({
      id: shp.id,
      label: `${shp.poNumber} · ${shp.trackingNumber ?? (locale === 'km' ? 'ដឹកជញ្ជូន' : 'Shipment')} (${locale === 'km' ? shp.providerNameKm : shp.providerNameEn})`,
      date: shp.deliveryStatus,
      totalUsd: shp.shopShareUsd,
      paidUsd: shp.paidUsd,
      outstandingUsd: shp.outstandingUsd,
    }));
  }, [customerDebt, locale, scope, selectedPartyId, shippingPayables, supplierPayables, unpaidExpenses]);

  const totalAllocatedUsd = useMemo(() => {
    let sumUnits = 0;
    for (const ob of obligationOptions) {
      const val = Number(allocationAmounts[ob.id] ?? 0);
      if (Number.isFinite(val) && val > 0) {
        sumUnits += toUnits4(val);
      }
    }
    return fromUnits4(sumUnits);
  }, [allocationAmounts, obligationOptions]);

  const totalTenderUsd = useMemo(() => {
    let sumUnits = 0;
    for (const t of tenders) {
      const amt = Number(t.amountOriginal ?? 0);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      sumUnits += toUnits4(
        convertTenderToUsd({ currencyCode: t.currencyCode, amountOriginal: amt }, fxRate).amountUsd,
      );
    }
    return fromUnits4(sumUnits);
  }, [fxRate, tenders]);

  const financeSummary = useMemo(
    () =>
      computeFinanceOverviewSummary({
        customers: customerDebt,
        overallAging,
        suppliers: supplierPayables,
        shipments: shippingPayables,
        unpaidExpenses,
      }),
    [customerDebt, overallAging, shippingPayables, supplierPayables, unpaidExpenses],
  );

  const filteredCustomerDebt = useMemo(() => {
    const q = debtSearch.trim().toLowerCase();
    if (!q) return customerDebt;
    return customerDebt.filter(
      (c) =>
        c.nameEn.toLowerCase().includes(q) ||
        c.nameKm.toLowerCase().includes(q) ||
        c.customerCode.toLowerCase().includes(q) ||
        (c.phone ?? '').toLowerCase().includes(q),
    );
  }, [customerDebt, debtSearch]);

  const nextPaymentIdempotencyKey = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `pay-${crypto.randomUUID()}`
      : `pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  const handleScopeChange = (nextScope: PaymentScope) => {
    setScope(nextScope);
    setSelectedPartyId('');
    setAllocationAmounts({});
    setPaymentIdempotencyKey(nextPaymentIdempotencyKey());
  };

  const applyTenderForTotalUsd = (targetTotalUsd: number) => {
    if (targetTotalUsd <= 0 || !tenders[0]) return;
    const first = tenders[0];
    const amt =
      first.currencyCode === 'KHR'
        ? String(Math.round(targetTotalUsd * fxRate))
        : targetTotalUsd.toFixed(2);
    setTenders([{ ...first, amountOriginal: amt }, ...tenders.slice(1)]);
  };

  const handleAutoFillTender = () => {
    applyTenderForTotalUsd(totalAllocatedUsd);
  };

  const handleFillAllAndMatchTender = () => {
    const { allocationAmounts: filled, totalUsd } = buildFullAllocationMap(obligationOptions);
    setAllocationAmounts(filled);
    applyTenderForTotalUsd(totalUsd);
  };

  const startQuickPaymentFlow = (params: {
    nextScope: PaymentScope;
    partyId?: string;
    obligations: Array<{ id: string; outstandingUsd: number }>;
  }) => {
    const { allocationAmounts: filled, totalUsd } = buildFullAllocationMap(params.obligations);
    setScope(params.nextScope);
    setSelectedPartyId(params.partyId ?? '');
    setAllocationAmounts(filled);
    setPaymentIdempotencyKey(nextPaymentIdempotencyKey());
    applyTenderForTotalUsd(totalUsd);
    setTab('record');
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);

    const allocations = obligationOptions
      .map((ob) => ({
        id: ob.id,
        val: fromUnits4(toUnits4(Number(allocationAmounts[ob.id] ?? 0))),
      }))
      .filter((x) => x.val > 0)
      .map((x) => ({
        ...(scope === 'CUSTOMER_RECEIPT' ? { saleId: x.id } : {}),
        ...(scope === 'SUPPLIER_PAYABLE' ? { purchaseReceiptId: x.id } : {}),
        ...(scope === 'EXPENSE_PAYMENT' ? { expenseId: x.id } : {}),
        ...(scope === 'SHIPPING_PAYMENT' ? { shipmentId: x.id } : {}),
        allocatedUsd: x.val,
      }));

    if (allocations.length === 0) {
      setError(locale === 'km' ? 'សូមបញ្ចូលចំនួនទឹកប្រាក់បែងចែកយ៉ាងតិច ១ មុខ។' : 'Enter at least one allocation amount.');
      return;
    }

    const validTenders = tenders
      .map((t) => ({
        paymentMethodId: t.paymentMethodId,
        currencyCode: t.currencyCode,
        amountOriginal: Number(t.amountOriginal),
        referenceNo: t.referenceNo.trim(),
      }))
      .filter((t) => t.paymentMethodId && Number.isFinite(t.amountOriginal) && t.amountOriginal > 0);

    if (validTenders.length === 0) {
      setError(locale === 'km' ? 'សូមបញ្ចូលវិធីសាស្ត្រទូទាត់។' : 'Enter at least one payment tender.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ ok: true; paymentId: string; paymentNumber: string }>('/api/payments', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          idempotencyKey: paymentIdempotencyKey,
          paymentScope: scope,
          customerId: scope === 'CUSTOMER_RECEIPT' ? selectedPartyId : null,
          supplierId: scope === 'SUPPLIER_PAYABLE' ? selectedPartyId : null,
          cashSessionId: selectedSessionId || null,
          paymentDate,
          currencyCode: 'USD',
          notes: paymentNotes,
          tenders: validTenders,
          allocations,
        },
      });
      setNotice(
        locale === 'km'
          ? `បានកត់ត្រាការទូទាត់ ${res.paymentNumber} ដោយជោគជ័យ`
          : `Payment ${res.paymentNumber} recorded successfully`,
      );
      setAllocationAmounts({});
      setPaymentNotes('');
      setPaymentIdempotencyKey(nextPaymentIdempotencyKey());
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const requestReversePayment = (p: PaymentHistoryRow) => {
    const allocNotes = (p.payment_allocations ?? []).map((a) => {
      const target =
        a.sales?.invoice_number ??
        a.purchase_receipts?.receipt_number ??
        a.expenses?.expense_number ??
        a.purchase_shipments?.tracking_number ??
        (locale === 'km' ? 'បែងចែក' : 'Allocation');
      return `${target}: ${formatMoney(Number(a.allocated_usd), 'USD')}`;
    });

    setConfirmRequest({
      severity: 'danger',
      title: locale === 'km' ? 'បញ្ជាក់ការត្រឡប់ប្រតិបត្តិការទូទាត់' : 'Confirm Payment Reversal',
      targetLabel: p.payment_number,
      targetMeta: `${p.payment_scope} · ${formatMoney(Number(p.total_amount_usd), 'USD')}`,
      description:
        locale === 'km'
          ? 'ការត្រឡប់ការទូទាត់នេះនឹងដកប្រាក់ចេញវិញ និងកែតម្រូវបំណុលអតិថិជន/អ្នកផ្គត់ផ្គង់ ព្រមទាំងសៀវភៅគណនេយ្យដោយស្វ័យប្រវត្តិ។'
          : 'Reversing this payment automatically restores open balances on linked invoices/payables and posts a reversing ledger journal.',
      impactNotes: [
        ...allocNotes,
        locale === 'km'
          ? 'ប្រវត្តិទូទាត់ដើមនៅតែរក្សាទុកជានិច្ចក្នុងកំណត់ត្រាសវនកម្ម។'
          : 'Original payment record stays permanently in the audit log with status REVERSED.',
      ],
      requireReason: true,
      minReasonLength: 2,
      confirmLabel: locale === 'km' ? 'បញ្ជាក់ត្រឡប់វិញ' : 'Reverse Payment',
      onConfirm: async (reason) => {
        if (!accessToken) return;
        setError(null);
        setNotice(null);
        try {
          await apiFetch(`/api/payments/${p.id}/reverse`, {
            method: 'POST',
            accessToken,
            locale,
            body: { reason },
          });
          setNotice(
            locale === 'km'
              ? `បានត្រឡប់ការទូទាត់ ${p.payment_number} វិញរួចរាល់`
              : `Payment ${p.payment_number} reversed cleanly`,
          );
          await loadAll();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const resetPaymentMethodForm = () => {
    setEditingPmId(null);
    setPmCode('');
    setPmType('BANK_TRANSFER');
    setPmNameEn('');
    setPmNameKm('');
    setPmAccount('1020');
    setPmAffectsCash(false);
  };

  const openEditPaymentMethod = (pm: PaymentMethodRecord) => {
    setEditingPmId(pm.id);
    setPmCode(pm.code);
    setPmType(pm.methodType);
    setPmNameEn(pm.nameEn);
    setPmNameKm(pm.nameKm);
    setPmAccount(pm.ledgerAccountCode);
    setPmAffectsCash(pm.affectsCashSession);
  };

  const handleSavePaymentMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      if (editingPmId) {
        await apiFetch(`/api/payment-methods/${editingPmId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            methodType: pmType,
            nameEn: pmNameEn.trim(),
            nameKm: pmNameKm.trim(),
            ledgerAccountCode: pmAccount.trim(),
            affectsCashSession: pmAffectsCash,
          },
        });
        setNotice(locale === 'km' ? 'បានកែប្រែវិធីសាស្ត្រទូទាត់' : 'Payment method updated');
      } else {
        await apiFetch('/api/payment-methods', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            code: pmCode.trim().toUpperCase(),
            methodType: pmType,
            nameEn: pmNameEn.trim(),
            nameKm: pmNameKm.trim(),
            ledgerAccountCode: pmAccount.trim(),
            affectsCashSession: pmAffectsCash,
            supportsUsd: true,
            supportsKhr: true,
            isActive: true,
          },
        });
        setNotice(locale === 'km' ? 'បានបន្ថែមវិធីសាស្ត្រទូទាត់ថ្មី' : 'Payment method created');
      }
      resetPaymentMethodForm();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const requestToggleMethod = (pm: PaymentMethodRecord) => {
    const nextActive = !pm.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការវិធីសាស្ត្រទូទាត់'
          : 'Activate Payment Method'
        : locale === 'km'
          ? 'បិទដំណើរការវិធីសាស្ត្រទូទាត់'
          : 'Deactivate Payment Method',
      targetLabel: pm.code,
      targetMeta: `${locale === 'km' ? pm.nameKm : pm.nameEn} · ${locale === 'km' ? 'គណនី' : 'Acct'} ${pm.ledgerAccountCode}`,
      description: nextActive
        ? locale === 'km'
          ? 'វិធីសាស្ត្រទូទាត់នេះនឹងបង្ហាញក្នុងប្រព័ន្ធលក់ និងមជ្ឈមណ្ឌលទូទាត់ឡើងវិញ។'
          : 'This payment method will be selectable again in POS and Payment Center.'
        : locale === 'km'
          ? 'ការបិទដំណើរការនឹងមិនឱ្យជ្រើសរើសលើការទូទាត់ថ្មីទេ ប៉ុន្តែរក្សាទិន្នន័យទូទាត់ចាស់ និងសៀវភៅគណនេយ្យទុកដដែល។'
          : 'Deactivating prevents new payments from selecting this method while preserving historical tenders and ledger accounts.',
      showReason: !nextActive,
      confirmLabel: nextActive ? messages.status.active : messages.status.inactive,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        try {
          await apiFetch(`/api/payment-methods/${pm.id}`, {
            method: 'PATCH',
            accessToken,
            locale,
            body: { isActive: nextActive },
          });
          await loadAll();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase6.paymentsTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.phase6.paymentsSubtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{messages.controls.refresh}</span>
        </button>
      </div>

      <Phase6SchemaNotice schemaReady={schemaReady} />

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-800 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Finance KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        {canViewCustomerDebt && (
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {locale === 'km' ? 'បំណុលអតិថិជនសរុប (Receivable)' : 'Customer Receivables'}
                </p>
                {financeSummary.overdue90PlusUsd > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[10px] font-semibold tabular-nums">
                    {locale === 'km' ? 'លើស ៩០ថ្ងៃ៖' : '90+d:'}{' '}
                    {formatMoney(financeSummary.overdue90PlusUsd, 'USD')}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xl font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                {formatMoney(financeSummary.totalCustomerReceivableUsd, 'USD')}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {financeSummary.customerDebtCount}{' '}
                {locale === 'km' ? 'អតិថិជនកំពុងជំពាក់' : 'customers with balance'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setTab('customerDebt')}
                className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {locale === 'km' ? 'មើលបញ្ជីបំណុល' : 'View Aging'}
              </button>
              {canRecordCustomer && (
                <button
                  type="button"
                  onClick={() => {
                    handleScopeChange('CUSTOMER_RECEIPT');
                    setTab('record');
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {locale === 'km' ? 'ទទួលប្រាក់' : 'Collect'}
                </button>
              )}
            </div>
          </div>
        )}

        {canViewSupplierPayables && (
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {locale === 'km' ? 'បំណុលអ្នកផ្គត់ផ្គង់ និងដឹកជញ្ជូន' : 'Supplier & Shipping Payables'}
              </p>
              <p className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatMoney(financeSummary.totalPayablesUsd, 'USD')}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {locale === 'km' ? 'អ្នកផ្គត់ផ្គង់៖' : 'Suppliers:'}{' '}
                {formatMoney(financeSummary.totalSupplierPayableUsd, 'USD')} ·{' '}
                {locale === 'km' ? 'ដឹកជញ្ជូន៖' : 'Shipping:'}{' '}
                {formatMoney(financeSummary.totalShippingPayableUsd, 'USD')}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setTab('supplierPayables')}
                className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {locale === 'km' ? 'មើលបំណុលត្រូវបង់' : 'View Payables'}
              </button>
              {canRecordSupplier && (
                <button
                  type="button"
                  onClick={() => {
                    handleScopeChange('SUPPLIER_PAYABLE');
                    setTab('record');
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {locale === 'km' ? 'បង់ប្រាក់' : 'Pay Supplier'}
                </button>
              )}
            </div>
          </div>
        )}

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-3">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {locale === 'km' ? 'ចំណាយអនុម័តរួច (មិនទាន់បង់)' : 'Unpaid Approved Expenses'}
            </p>
            <p className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
              {formatMoney(financeSummary.unpaidExpensesUsd, 'USD')}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {financeSummary.unpaidExpenseCount}{' '}
              {locale === 'km' ? 'សំណើចំណាយរង់ចាំទូទាត់' : 'approved claims pending payout'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canRecordExpense && financeSummary.unpaidExpenseCount > 0 ? (
              <button
                type="button"
                onClick={() =>
                  startQuickPaymentFlow({
                    nextScope: 'EXPENSE_PAYMENT',
                    obligations: unpaidExpenses.map((e) => ({
                      id: e.id,
                      outstandingUsd: e.outstandingUsd,
                    })),
                  })
                }
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
              >
                {locale === 'km' ? 'ទូទាត់ចំណាយអនុម័តរួចទាំងអស់' : 'Pay Approved Expenses'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setTab('history')}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {locale === 'km' ? 'មើលប្រវត្តិទូទាត់' : 'View Payment History'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        {(
          [
            ...(canRecordAny
              ? [{ id: 'record' as const, label: locale === 'km' ? 'កត់ត្រាការទូទាត់ថ្មី' : 'Record Payment', icon: Wallet }]
              : []),
            ...(canViewCustomerDebt
              ? [{ id: 'customerDebt' as const, label: locale === 'km' ? 'បំណុលអតិថិជន និងអាយុកាលបំណុល' : 'Customer Debt & Aging', icon: CreditCard }]
              : []),
            ...(canViewSupplierPayables
              ? [{ id: 'supplierPayables' as const, label: locale === 'km' ? 'បំណុលអ្នកផ្គត់ផ្គង់ និងដឹកជញ្ជូន' : 'Supplier & Shipping Payables', icon: CreditCard }]
              : []),
            { id: 'history' as const, label: locale === 'km' ? 'ប្រវត្តិទូទាត់ និងការត្រឡប់ប្រាក់' : 'Payment History & Reversal', icon: RotateCcw },
            ...(canManageSettings
              ? [{ id: 'methods' as const, label: locale === 'km' ? 'វិធីសាស្ត្រទូទាត់' : 'Payment Methods', icon: Settings2 }]
              : []),
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                active
                  ? 'bg-teal-700 text-white'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: Unified Payment Builder */}
      {tab === 'record' && canRecordAny && (
        <form
          onSubmit={(e) => void handleSubmitPayment(e)}
          className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-6"
        >
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'ប្រភេទទូទាត់' : 'Payment Scope'}
              </span>
              <select
                value={scope}
                onChange={(e) => handleScopeChange(e.target.value as PaymentScope)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                {canRecordCustomer && (
                  <option value="CUSTOMER_RECEIPT">{locale === 'km' ? 'ទទួលប្រាក់បំណុលអតិថិជន' : 'Customer Debt Receipt'}</option>
                )}
                {canRecordSupplier && (
                  <option value="SUPPLIER_PAYABLE">{locale === 'km' ? 'បង់ប្រាក់អ្នកផ្គត់ផ្គង់ (ប័ណ្ណទទួល)' : 'Supplier Payable Settlement'}</option>
                )}
                {canRecordExpense && (
                  <option value="EXPENSE_PAYMENT">{locale === 'km' ? 'បង់ប្រាក់ចំណាយអនុម័តរួច' : 'Approved Expense Payment'}</option>
                )}
                {canRecordSupplier && (
                  <option value="SHIPPING_PAYMENT">{locale === 'km' ? 'បង់ថ្លៃដឹកជញ្ជូន' : 'Shipping Payable Settlement'}</option>
                )}
              </select>
            </label>

            {(scope === 'CUSTOMER_RECEIPT' || scope === 'SUPPLIER_PAYABLE') && (
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {scope === 'CUSTOMER_RECEIPT'
                    ? locale === 'km'
                      ? 'អតិថិជន'
                      : 'Customer'
                    : locale === 'km'
                      ? 'អ្នកផ្គត់ផ្គង់'
                      : 'Supplier'}
                </span>
                <select
                  value={selectedPartyId}
                  onChange={(e) => {
                    setSelectedPartyId(e.target.value);
                    setAllocationAmounts({});
                  }}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="">-- {locale === 'km' ? 'ជ្រើសរើស' : 'Select'} --</option>
                  {scope === 'CUSTOMER_RECEIPT'
                    ? customerDebt
                        .filter((c) => c.openInvoices.length > 0)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.customerCode} · {locale === 'km' ? c.nameKm : c.nameEn} ({formatMoney(c.outstandingBalanceUsd, 'USD')})
                          </option>
                        ))
                    : supplierPayables
                        .filter((s) => s.openReceipts.length > 0)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.code} · {locale === 'km' ? s.nameKm : s.nameEn} ({formatMoney(s.outstandingBalanceUsd, 'USD')})
                          </option>
                        ))}
                </select>
              </label>
            )}

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'វគ្គសាច់ប្រាក់ (សម្រាប់សាច់ប្រាក់)' : 'Cash Session (if Cash)'}
              </span>
              <select
                value={selectedSessionId}
                onChange={(e) => setSelectedSessionId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                <option value="">{locale === 'km' ? 'គ្មាន / ធនាគារតែប៉ុណ្ណោះ' : 'None / Non-drawer'}</option>
                {openSessions.map((cs) => (
                  <option key={cs.id} value={cs.id}>
                    {cs.sessionNumber} ({cs.registerCode})
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {locale === 'km' ? 'កាលបរិច្ឆេទទូទាត់' : 'Payment Date'}
              </span>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
          </div>

          {/* Obligations / Allocations Table */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {locale === 'km' ? '១. បែងចែកលើវិក្កយបត្រ / បំណុល (ការពារមិនឱ្យបង់លើស)' : '1. Allocate to Open Obligations (Anti-Overpayment Enforced)'}
              </h2>
              <div className="flex flex-wrap items-center gap-2.5">
                {obligationOptions.length > 0 && (
                  <button
                    type="button"
                    onClick={handleFillAllAndMatchTender}
                    className="min-h-[34px] px-3 py-1 rounded-lg bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 text-xs font-semibold hover:bg-teal-100 dark:hover:bg-teal-900/60 cursor-pointer"
                  >
                    {locale === 'km' ? 'បង់ពេញទាំងអស់ + ផ្គូផ្គងប្រាក់' : 'Fill All & Match Tender'}
                  </button>
                )}
                <span className="text-xs font-semibold text-teal-700 dark:text-teal-400 tabular-nums">
                  {locale === 'km' ? 'សរុបបែងចែក៖' : 'Total Allocated:'} {formatMoney(totalAllocatedUsd, 'USD')}
                </span>
              </div>
            </div>

            {obligationOptions.length === 0 ? (
              <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                {locale === 'km'
                  ? 'មិនមានបំណុលមិនទាន់ទូទាត់សម្រាប់ជម្រើសនេះទេ។'
                  : 'No open unpaid obligations for the current selection.'}
              </div>
            ) : (
              <>
                <div className="md:hidden space-y-2.5">
                  {obligationOptions.map((ob) => (
                    <div
                      key={ob.id}
                      className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {ob.label}
                          </p>
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            {ob.date} · {locale === 'km' ? 'សរុប៖' : 'Total:'}{' '}
                            {formatMoney(ob.totalUsd, 'USD')}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-[10px] text-slate-500">
                            {locale === 'km' ? 'នៅសល់' : 'Remaining'}
                          </p>
                          <p className="text-xs font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                            {formatMoney(ob.outstandingUsd, 'USD')}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          max={ob.outstandingUsd}
                          value={allocationAmounts[ob.id] ?? ''}
                          onChange={(e) =>
                            setAllocationAmounts((prev) => ({ ...prev, [ob.id]: e.target.value }))
                          }
                          placeholder="0.00 USD"
                          className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-right tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setAllocationAmounts((prev) => ({
                              ...prev,
                              [ob.id]: ob.outstandingUsd.toFixed(2),
                            }))
                          }
                          className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-xs font-semibold hover:bg-slate-300 dark:hover:bg-slate-700 cursor-pointer"
                        >
                          {locale === 'km' ? 'បង់ពេញ' : 'Full'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="px-4 py-2.5">{locale === 'km' ? 'ឯកសារ' : 'Document'}</th>
                        <th className="px-4 py-2.5">{locale === 'km' ? 'កាលបរិច្ឆេទ' : 'Date'}</th>
                        <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'សរុប' : 'Total'}</th>
                        <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'នៅសល់' : 'Remaining'}</th>
                        <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'បង់លើកនេះ (ដុល្លារ)' : 'Pay Amount (USD)'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {obligationOptions.map((ob) => (
                        <tr key={ob.id}>
                          <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">{ob.label}</td>
                          <td className="px-4 py-2.5 text-slate-500">{ob.date}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{formatMoney(ob.totalUsd, 'USD')}</td>
                          <td className="px-4 py-2.5 text-right font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                            {formatMoney(ob.outstandingUsd, 'USD')}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                max={ob.outstandingUsd}
                                value={allocationAmounts[ob.id] ?? ''}
                                onChange={(e) =>
                                  setAllocationAmounts((prev) => ({ ...prev, [ob.id]: e.target.value }))
                                }
                                placeholder="0.00"
                                className="w-28 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-right tabular-nums"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setAllocationAmounts((prev) => ({
                                    ...prev,
                                    [ob.id]: ob.outstandingUsd.toFixed(2),
                                  }))
                                }
                                className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-medium hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                              >
                                {locale === 'km' ? 'បង់ពេញ' : 'Full'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          {/* Multi-Currency Payment Tenders */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {locale === 'km' ? '២. វិធីសាស្ត្រទូទាត់ និងរូបិយប័ណ្ណ' : '2. Split Payment Tenders (USD / KHR)'}
              </h2>
              <div className="flex items-center gap-3">
                <span className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                  {locale === 'km' ? 'អត្រា៖' : 'FX:'} $1 = {fxRate.toLocaleString()} ៛ · {locale === 'km' ? 'សរុបទូទាត់៖' : 'Total Tender:'}{' '}
                  <strong className="text-slate-900 dark:text-slate-100">{formatMoney(totalTenderUsd, 'USD')}</strong>
                </span>
                <button
                  type="button"
                  onClick={handleAutoFillTender}
                  className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {locale === 'km' ? 'បំពេញស្មើនឹងការបែងចែក' : 'Match Allocated'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setTenders((prev) => [
                      ...prev,
                      {
                        paymentMethodId: paymentMethods[0]?.id ?? '',
                        currencyCode: 'USD',
                        amountOriginal: '',
                        referenceNo: '',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{locale === 'km' ? 'បន្ថែមជួរ' : 'Add Tender'}</span>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {tenders.map((t, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <select
                    value={t.paymentMethodId}
                    onChange={(e) =>
                      setTenders((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, paymentMethodId: e.target.value } : row)),
                      )
                    }
                    className="sm:col-span-4 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    {paymentMethods
                      .filter((pm) => pm.isActive)
                      .map((pm) => (
                        <option key={pm.id} value={pm.id}>
                          {locale === 'km' ? pm.nameKm : pm.nameEn} ({pm.code})
                        </option>
                      ))}
                  </select>
                  <select
                    value={t.currencyCode}
                    onChange={(e) =>
                      setTenders((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, currencyCode: e.target.value as CurrencyType } : row,
                        ),
                      )
                    }
                    className="sm:col-span-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="USD">{locale === 'km' ? 'ដុល្លារ' : 'USD'}</option>
                    <option value="KHR">{locale === 'km' ? 'រៀល' : 'KHR'}</option>
                  </select>
                  <input
                    type="number"
                    step={t.currencyCode === 'KHR' ? '100' : '0.01'}
                    min="0"
                    value={t.amountOriginal}
                    onChange={(e) =>
                      setTenders((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, amountOriginal: e.target.value } : row)),
                      )
                    }
                    placeholder={t.currencyCode === 'KHR' ? '41000' : '0.00'}
                    className="sm:col-span-3 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                  <input
                    type="text"
                    value={t.referenceNo}
                    onChange={(e) =>
                      setTenders((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, referenceNo: e.target.value } : row)),
                      )
                    }
                    placeholder={locale === 'km' ? 'លេខយោងធនាគារ' : 'Reference / Slip #'}
                    className="sm:col-span-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                  {tenders.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setTenders((prev) => prev.filter((_, i) => i !== idx))}
                      className="sm:col-span-1 p-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg cursor-pointer"
                      aria-label="Remove tender"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pt-3 border-t border-slate-200 dark:border-slate-800">
            <input
              type="text"
              value={paymentNotes}
              onChange={(e) => setPaymentNotes(e.target.value)}
              placeholder={locale === 'km' ? 'កំណត់សម្គាល់ការទូទាត់...' : 'Payment notes...'}
              className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
            <button
              type="submit"
              disabled={submitting || totalAllocatedUsd <= 0}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <Wallet className="w-4 h-4" />
              <span>{messages.phase6.newPayment}</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 2: Customer Debt & Aging */}
      {tab === 'customerDebt' && (
        <div className="space-y-5">
          {overallAging && (
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
              {[
                { label: locale === 'km' ? '០–៣០ ថ្ងៃ' : '0–30 Days', val: overallAging.bucket0To30Usd },
                { label: locale === 'km' ? '៣១–៦០ ថ្ងៃ' : '31–60 Days', val: overallAging.bucket31To60Usd },
                { label: locale === 'km' ? '៦១–៩០ ថ្ងៃ' : '61–90 Days', val: overallAging.bucket61To90Usd },
                { label: locale === 'km' ? '៩០+ ថ្ងៃ' : '90+ Days', val: overallAging.bucketOver90Usd },
                { label: locale === 'km' ? 'សរុបបំណុលអតិថិជន' : 'Total Receivable', val: overallAging.totalOutstandingUsd },
              ].map((b) => (
                <div key={b.label} className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <p className="text-xs text-slate-500 dark:text-slate-400">{b.label}</p>
                  <p className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                    {formatMoney(b.val, 'USD')}
                  </p>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <input
              type="search"
              value={debtSearch}
              onChange={(e) => setDebtSearch(e.target.value)}
              placeholder={
                locale === 'km'
                  ? 'ស្វែងរកតាមឈ្មោះអតិថិជន កូដ ឬលេខទូរស័ព្ទ...'
                  : 'Search customer name, code, or phone...'
              }
              className="w-full sm:max-w-sm min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            />
            <span className="text-xs text-slate-500 tabular-nums">
              {filteredCustomerDebt.length} {locale === 'km' ? 'អតិថិជន' : 'customers'}
            </span>
          </div>

          <div className="md:hidden space-y-3">
            {filteredCustomerDebt.map((c) => (
              <div
                key={c.id}
                className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {locale === 'km' ? c.nameKm : c.nameEn}
                    </p>
                    <p className="text-xs text-slate-500">
                      {c.customerCode} · {c.phone ?? '—'} · {c.openInvoices.length}{' '}
                      {locale === 'km' ? 'វិក្កយបត្រជំពាក់' : 'open invoices'}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] text-slate-500">{locale === 'km' ? 'ជំពាក់សរុប' : 'Debt'}</p>
                    <p className="text-base font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                      {formatMoney(c.outstandingBalanceUsd, 'USD')}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 text-[11px] bg-slate-50 dark:bg-slate-950/60 p-2.5 rounded-lg tabular-nums">
                  <div>
                    <span className="text-slate-500 block">{locale === 'km' ? '០–៣០ថ្ងៃ' : '0–30d'}</span>
                    <span className="font-semibold">{formatMoney(c.aging.bucket0To30Usd, 'USD')}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{locale === 'km' ? '៣១–៦០ថ្ងៃ' : '31–60d'}</span>
                    <span className="font-semibold">{formatMoney(c.aging.bucket31To60Usd, 'USD')}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{locale === 'km' ? '៦១+ថ្ងៃ' : '61+d'}</span>
                    <span className="font-semibold text-rose-600 dark:text-rose-400">
                      {formatMoney(c.aging.bucket61To90Usd + c.aging.bucketOver90Usd, 'USD')}
                    </span>
                  </div>
                </div>
                {c.openInvoices.length > 0 && canRecordCustomer && (
                  <button
                    type="button"
                    onClick={() =>
                      startQuickPaymentFlow({
                        nextScope: 'CUSTOMER_RECEIPT',
                        partyId: c.id,
                        obligations: c.openInvoices.map((inv) => ({
                          id: inv.id,
                          outstandingUsd: inv.outstandingUsd,
                        })),
                      })
                    }
                    className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    {locale === 'km' ? 'ទូទាត់បំណុលទាំងអស់ឥឡូវនេះ' : 'Collect Full Balance Now'}
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="hidden md:block rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'អតិថិជន' : 'Customer'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'កម្រិតឥណទាន' : 'Credit Limit'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'ជំពាក់សរុប' : 'Outstanding'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'ឥណទាននៅសល់' : 'Available Credit'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? '០–៣០ ថ្ងៃ' : '0–30d'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? '៣១–៦០ ថ្ងៃ' : '31–60d'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? '៦១+ ថ្ងៃ' : '61+d'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredCustomerDebt.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        {locale === 'km' ? c.nameKm : c.nameEn}
                      </p>
                      <p className="text-[11px] text-slate-500">{c.customerCode} · {c.phone ?? '—'}</p>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatMoney(c.creditLimitUsd, 'USD')}</td>
                    <td className="px-4 py-3 text-right font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                      {formatMoney(c.outstandingBalanceUsd, 'USD')}
                    </td>
                    <td className="px-4 py-3 text-right text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {formatMoney(c.availableCreditUsd, 'USD')}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatMoney(c.aging.bucket0To30Usd, 'USD')}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatMoney(c.aging.bucket31To60Usd, 'USD')}</td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {formatMoney(c.aging.bucket61To90Usd + c.aging.bucketOver90Usd, 'USD')}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {c.openInvoices.length > 0 && canRecordCustomer && (
                        <button
                          type="button"
                          onClick={() =>
                            startQuickPaymentFlow({
                              nextScope: 'CUSTOMER_RECEIPT',
                              partyId: c.id,
                              obligations: c.openInvoices.map((inv) => ({
                                id: inv.id,
                                outstandingUsd: inv.outstandingUsd,
                              })),
                            })
                          }
                          className="px-2.5 py-1 rounded bg-teal-700 text-white text-[11px] font-medium cursor-pointer"
                        >
                          {locale === 'km' ? 'ទូទាត់បំណុល' : 'Collect'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Supplier & Shipping Payables */}
      {tab === 'supplierPayables' && (
        <div className="space-y-6">
          <div className="md:hidden space-y-3">
            {supplierPayables.map((s) => (
              <div
                key={s.id}
                className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {locale === 'km' ? s.nameKm : s.nameEn}
                    </p>
                    <p className="text-xs text-slate-500">
                      {s.code} · {s.openReceipts.length}{' '}
                      {locale === 'km' ? 'ប័ណ្ណទទួលមិនទាន់បង់' : 'open receipts'}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] text-slate-500">{locale === 'km' ? 'នៅសល់ត្រូវបង់' : 'Outstanding'}</p>
                    <p className="text-base font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                      {formatMoney(s.outstandingBalanceUsd, 'USD')}
                    </p>
                  </div>
                </div>
                {s.openReceipts.length > 0 && canRecordSupplier && (
                  <button
                    type="button"
                    onClick={() =>
                      startQuickPaymentFlow({
                        nextScope: 'SUPPLIER_PAYABLE',
                        partyId: s.id,
                        obligations: s.openReceipts.map((rec) => ({
                          id: rec.id,
                          outstandingUsd: rec.outstandingUsd,
                        })),
                      })
                    }
                    className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    {locale === 'km' ? 'បង់ប្រាក់អ្នកផ្គត់ផ្គង់ឥឡូវនេះ' : 'Pay Supplier Now'}
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="hidden md:block rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold">
              {locale === 'km' ? 'បំណុលអ្នកផ្គត់ផ្គង់តាមការទទួលទំនិញ' : 'Supplier Payables by Confirmed Receipts'}
            </div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'អ្នកផ្គត់ផ្គង់' : 'Supplier'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'បំណុលសរុប' : 'Total Payable'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'បានបង់' : 'Paid'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'នៅសល់ត្រូវបង់' : 'Outstanding'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {supplierPayables.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        {locale === 'km' ? s.nameKm : s.nameEn}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {s.code} · {s.openReceipts.length}{' '}
                        {locale === 'km' ? 'ប័ណ្ណទទួលមិនទាន់បង់' : 'open receipts'}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatMoney(s.totalPayableUsd, 'USD')}</td>
                    <td className="px-4 py-3 text-right text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {formatMoney(s.totalPaidUsd, 'USD')}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                      {formatMoney(s.outstandingBalanceUsd, 'USD')}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {s.openReceipts.length > 0 && canRecordSupplier && (
                        <button
                          type="button"
                          onClick={() =>
                            startQuickPaymentFlow({
                              nextScope: 'SUPPLIER_PAYABLE',
                              partyId: s.id,
                              obligations: s.openReceipts.map((rec) => ({
                                id: rec.id,
                                outstandingUsd: rec.outstandingUsd,
                              })),
                            })
                          }
                          className="px-2.5 py-1 rounded bg-teal-700 text-white text-[11px] font-medium cursor-pointer"
                        >
                          {locale === 'km' ? 'បង់ប្រាក់' : 'Pay'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="md:hidden space-y-2.5">
            {shippingPayables.map((shp) => (
              <div
                key={shp.id}
                className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold">{shp.poNumber} · {shp.trackingNumber ?? '—'}</p>
                    <p className="text-[11px] text-slate-500">
                      {locale === 'km' ? shp.providerNameKm : shp.providerNameEn}
                    </p>
                  </div>
                  <span className="text-sm font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                    {formatMoney(shp.outstandingUsd, 'USD')}
                  </span>
                </div>
                {shp.outstandingUsd > 0 && canRecordSupplier && (
                  <button
                    type="button"
                    onClick={() =>
                      startQuickPaymentFlow({
                        nextScope: 'SHIPPING_PAYMENT',
                        obligations: [{ id: shp.id, outstandingUsd: shp.outstandingUsd }],
                      })
                    }
                    className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
                  >
                    {locale === 'km' ? 'បង់ថ្លៃដឹកជញ្ជូន' : 'Pay Shipment'}
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="hidden md:block rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold">
              {locale === 'km' ? 'បំណុលដឹកជញ្ជូនមិនទាន់បង់ (ចំណែកហាង)' : 'Unpaid Carrier Shipping Payables'}
            </div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'បញ្ជាទិញ / លេខតាមដាន' : 'PO / Tracking'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ក្រុមហ៊ុនដឹក' : 'Carrier'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'ចំណែកហាង' : 'Shop Share'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'បានបង់' : 'Paid'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'នៅសល់ត្រូវបង់' : 'Outstanding'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {shippingPayables.map((shp) => (
                  <tr key={shp.id}>
                    <td className="px-4 py-3 font-medium">{shp.poNumber} · {shp.trackingNumber ?? '—'}</td>
                    <td className="px-4 py-3">{locale === 'km' ? shp.providerNameKm : shp.providerNameEn}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatMoney(shp.shopShareUsd, 'USD')}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatMoney(shp.paidUsd, 'USD')}</td>
                    <td className="px-4 py-3 text-right font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                      {formatMoney(shp.outstandingUsd, 'USD')}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {shp.outstandingUsd > 0 && canRecordSupplier && (
                        <button
                          type="button"
                          onClick={() =>
                            startQuickPaymentFlow({
                              nextScope: 'SHIPPING_PAYMENT',
                              obligations: [{ id: shp.id, outstandingUsd: shp.outstandingUsd }],
                            })
                          }
                          className="px-2.5 py-1 rounded bg-teal-700 text-white text-[11px] font-medium cursor-pointer"
                        >
                          {locale === 'km' ? 'បង់ប្រាក់' : 'Pay'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {shippingPayables.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      {locale === 'km' ? 'មិនមានបំណុលដឹកជញ្ជូននៅសល់ទេ។' : 'No unpaid shipping payables.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: Payment History & Reversal */}
      {tab === 'history' && (
        <>
          <div className="md:hidden space-y-3">
            {payments.map((p) => (
              <div
                key={p.id}
                className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {p.payment_number}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {p.payment_date} · {p.payment_scope}
                    </p>
                    {p.customers && (
                      <p className="text-xs font-medium mt-0.5">
                        {locale === 'km' ? p.customers.name_km : p.customers.name_en}
                      </p>
                    )}
                    {p.suppliers && (
                      <p className="text-xs font-medium mt-0.5">
                        {locale === 'km' ? p.suppliers.name_km : p.suppliers.name_en}
                      </p>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold tabular-nums">
                      {formatMoney(Number(p.total_amount_usd), 'USD')}
                    </p>
                    <span
                      className={`text-[11px] font-semibold ${
                        p.status === 'POSTED'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {p.status}
                    </span>
                  </div>
                </div>
                {p.status === 'POSTED' && canReverse && (
                  <button
                    type="button"
                    onClick={() => requestReversePayment(p)}
                    className="w-full min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs font-medium cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{locale === 'km' ? 'ត្រឡប់ប្រតិបត្តិការទូទាត់' : 'Reverse Payment'}</span>
                  </button>
                )}
              </div>
            ))}
            {payments.length === 0 && (
              <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
                {locale === 'km' ? 'មិនទាន់មានប្រវត្តិទូទាត់នៅឡើយទេ។' : 'No unified payments recorded yet.'}
              </div>
            )}
          </div>

          <div className="hidden md:block rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'លេខទូទាត់' : 'Payment #'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ប្រភេទ' : 'Scope'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ភាគី / ការបែងចែក' : 'Party & Allocations'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'វិធីទូទាត់' : 'Tenders'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'សរុប (ដុល្លារ)' : 'Total USD'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{p.payment_number}<br /><span className="text-[11px] font-normal text-slate-500">{p.payment_date}</span></td>
                    <td className="px-4 py-3">{p.payment_scope}</td>
                    <td className="px-4 py-3">
                      {p.customers && (
                        <p className="font-medium">{locale === 'km' ? p.customers.name_km : p.customers.name_en}</p>
                      )}
                      {p.suppliers && (
                        <p className="font-medium">{locale === 'km' ? p.suppliers.name_km : p.suppliers.name_en}</p>
                      )}
                      <div className="text-[11px] text-slate-500 space-y-0.5">
                        {(p.payment_allocations ?? []).map((a) => (
                          <div key={a.id}>
                            {a.sales?.invoice_number ??
                              a.purchase_receipts?.receipt_number ??
                              a.expenses?.expense_number ??
                              a.purchase_shipments?.tracking_number ??
                              (locale === 'km' ? 'បែងចែក' : 'Allocation')}{' '}
                            : {formatMoney(Number(a.allocated_usd), 'USD')}
                          </div>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {(p.payment_tenders ?? []).map((t) => (
                        <div key={t.id} className="text-[11px] tabular-nums">
                          {t.payment_method_code}: {formatMoney(Number(t.amount_original), t.currency_code)}
                        </div>
                      ))}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums">
                      {formatMoney(Number(p.total_amount_usd), 'USD')}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`text-[11px] font-semibold ${
                          p.status === 'POSTED'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {p.status}
                      </span>
                      {p.reversal_reason && (
                        <p className="text-[11px] text-slate-500">{p.reversal_reason}</p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {p.status === 'POSTED' && canReverse && (
                        <button
                          type="button"
                          onClick={() => requestReversePayment(p)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-[11px] font-medium hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{locale === 'km' ? 'ត្រឡប់វិញ' : 'Reverse'}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {payments.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      {locale === 'km' ? 'មិនទាន់មានប្រវត្តិទូទាត់នៅឡើយទេ។' : 'No unified payments recorded yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* TAB 5: Payment Methods Admin Configuration */}
      {tab === 'methods' && canManageSettings && (
        <div className="space-y-6">
          <form
            onSubmit={(e) => void handleSavePaymentMethod(e)}
            className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-6 gap-3 items-end"
          >
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'កូដ' : 'Code'}</span>
              <input
                value={pmCode}
                onChange={(e) => setPmCode(e.target.value)}
                required
                disabled={Boolean(editingPmId)}
                placeholder="WING_KHQR"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs disabled:opacity-60"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</span>
              <select
                value={pmType}
                onChange={(e) => setPmType(e.target.value as PaymentMethodType)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="CASH">{locale === 'km' ? 'សាច់ប្រាក់' : 'CASH'}</option>
                <option value="BANK_TRANSFER">{locale === 'km' ? 'ផ្ទេរប្រាក់តាមធនាគារ' : 'BANK_TRANSFER'}</option>
                <option value="MOBILE_BANKING">{locale === 'km' ? 'ធនាគារចល័ត' : 'MOBILE_BANKING'}</option>
                <option value="CARD">{locale === 'km' ? 'កាត' : 'CARD'}</option>
                <option value="OTHER">{locale === 'km' ? 'ផ្សេងៗ' : 'OTHER'}</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'ឈ្មោះ (ភាសាអង់គ្លេស)' : 'Name (EN)'}</span>
              <input
                value={pmNameEn}
                onChange={(e) => setPmNameEn(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'ឈ្មោះ (ភាសាខ្មែរ)' : 'Name (KM)'}</span>
              <input
                value={pmNameKm}
                onChange={(e) => setPmNameKm(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'កូដគណនី' : 'Ledger Acct'}</span>
              <input
                value={pmAccount}
                onChange={(e) => setPmAccount(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
              />
            </label>
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={pmAffectsCash}
                  onChange={(e) => setPmAffectsCash(e.target.checked)}
                />
                <span>{locale === 'km' ? 'ថតប្រាក់' : 'Drawer'}</span>
              </label>
              <div className="flex gap-1.5">
                {editingPmId && (
                  <button
                    type="button"
                    onClick={resetPaymentMethodForm}
                    className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                  >
                    {messages.controls.cancel}
                  </button>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-3.5 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
                >
                  {editingPmId ? messages.controls.save : messages.controls.create}
                </button>
              </div>
            </div>
          </form>

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'កូដ' : 'Code'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ឈ្មោះ' : 'Name'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'គណនី' : 'Account'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ថតប្រាក់សាច់ប្រាក់' : 'Cash Drawer'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                  <th className="px-4 py-3 text-right">{messages.controls.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {paymentMethods.map((pm) => (
                  <tr key={pm.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{pm.code}</td>
                    <td className="px-4 py-3">{locale === 'km' ? pm.nameKm : pm.nameEn}</td>
                    <td className="px-4 py-3">{pm.methodType}</td>
                    <td className="px-4 py-3 font-mono">{pm.ledgerAccountCode}</td>
                    <td className="px-4 py-3">
                      {pm.affectsCashSession
                        ? locale === 'km'
                          ? 'បាទ/ចាស'
                          : 'Yes'
                        : locale === 'km'
                          ? 'ទេ'
                          : 'No'}
                    </td>
                    <td className="px-4 py-3 font-medium">
                      <span
                        className={
                          pm.isActive
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500'
                        }
                      >
                        {pm.isActive ? messages.status.active : messages.status.inactive}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditPaymentMethod(pm)}
                          className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>{messages.controls.edit}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => requestToggleMethod(pm)}
                          className={`hover:underline cursor-pointer ${
                            pm.isActive
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {pm.isActive ? messages.controls.deactivate : messages.controls.activate}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
