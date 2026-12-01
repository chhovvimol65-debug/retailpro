import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Barcode,
  CheckCircle2,
  CreditCard,
  Grid,
  List,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import { Phase5SchemaNotice, usePhase5SchemaReady } from '@/src/components/common/Phase5SchemaNotice';
import { ThermalReceiptContent } from '@/src/components/common/ThermalReceiptContent';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney, roundKhr, roundUsd } from '@/src/lib/utils/currency';
import { computePosTotals, validateRoleDiscountCap } from '@/src/lib/utils/sales';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  CashRegisterRecord,
  CashSessionRecord,
  CurrencyCode,
  CustomerRecord,
  PosDiscountType,
  PosPriceType,
  PosUserPreferenceRecord,
  ProductRecord,
  ProductVariantRecord,
  RoleDiscountLimitRecord,
  SystemSettingsRecord,
} from '@/src/types/domain';

interface CartLineItem {
  variantId: string;
  sku: string;
  productNameEn: string;
  productNameKm: string;
  variantLabel: string;
  retailPriceUsd: number;
  retailPriceKhr: number;
  wholesalePriceUsd: number;
  wholesalePriceKhr: number;
  quantityPcs: number;
  availablePcs: number;
}

interface CartPaymentLine {
  id: string;
  paymentMethod: 'CASH' | 'BANK_TRANSFER' | 'ABA' | 'CARD';
  currencyCode: CurrencyCode;
  amountOriginal: string;
  referenceNo: string;
}

interface PosCartTab {
  localId: string;
  label: string;
  idempotencyKey: string;
  customerId: string;
  priceType: PosPriceType;
  currencyCode: CurrencyCode;
  discountType: PosDiscountType;
  discountValue: string;
  notes: string;
  items: CartLineItem[];
  payments: CartPaymentLine[];
}

interface HeldCartRow {
  id: string;
  cart_label: string;
  customer_id: string | null;
  price_type: PosPriceType;
  currency_code: CurrencyCode;
  discount_type: PosDiscountType;
  discount_value: number;
  notes: string | null;
  items: Array<{ variantId: string; quantityPcs: number; locationId?: string }>;
  created_at: string;
  customers?: { customer_code?: string; name_en?: string; name_km?: string } | null;
}

interface SaleInvoiceRecord {
  id: string;
  invoice_number: string;
  status: string;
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
    sku_snapshot: string;
    product_name_en_snapshot: string;
    product_name_km_snapshot: string;
    quantity_pcs: number;
    unit_price_usd_snapshot: number;
    unit_price_khr_snapshot: number;
    line_total_usd: number;
    line_total_khr: number;
  }>;
  sale_payments?: Array<{
    id: string;
    payment_number: string;
    payment_method: string;
    currency_code: CurrencyCode;
    amount_original: number;
    amount_usd: number;
    reference_no: string | null;
  }>;
}

const DEFAULT_FX = 4100;

function createEmptyCart(index: number, defaultPriceType: PosPriceType): PosCartTab {
  return {
    localId: crypto.randomUUID(),
    label: `Cart #${index}`,
    idempotencyKey: crypto.randomUUID(),
    customerId: '',
    priceType: defaultPriceType,
    currencyCode: 'USD',
    discountType: 'NONE',
    discountValue: '0',
    notes: '',
    items: [],
    payments: [
      {
        id: crypto.randomUUID(),
        paymentMethod: 'CASH',
        currencyCode: 'USD',
        amountOriginal: '',
        referenceNo: '',
      },
    ],
  };
}

export function PosTerminalPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const schemaReady = usePhase5SchemaReady();

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [registers, setRegisters] = useState<CashRegisterRecord[]>([]);
  const [sessions, setSessions] = useState<CashSessionRecord[]>([]);
  const [heldCarts, setHeldCarts] = useState<HeldCartRow[]>([]);
  const [discountLimits, setDiscountLimits] = useState<RoleDiscountLimitRecord[]>([]);
  const [prefs, setPrefs] = useState<PosUserPreferenceRecord>({
    userId: '',
    layoutMode: 'GRID',
    cartPosition: 'RIGHT',
    defaultPriceType: 'RETAIL',
    quickActions: ['HOLD_CART', 'RETAIL_WHOLESALE', 'OPEN_SESSION'],
  });

  const [selectedCashSessionId, setSelectedCashSessionId] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState('');
  const [scanInput, setScanInput] = useState('');
  const scanInputRef = useRef<HTMLInputElement | null>(null);

  const [carts, setCarts] = useState<PosCartTab[]>(() => [createEmptyCart(1, 'RETAIL')]);
  const [activeCartId, setActiveCartId] = useState<string>(() => carts[0]?.localId ?? '');

  // Modals
  const [pickerProduct, setPickerProduct] = useState<ProductRecord | null>(null);
  const [showHeldModal, setShowHeldModal] = useState(false);
  const [showOpenSessionModal, setShowOpenSessionModal] = useState(false);
  const [openRegId, setOpenRegId] = useState('');
  const [openUsd, setOpenUsd] = useState('100');
  const [openKhr, setOpenKhr] = useState('400000');
  const [invoiceModal, setInvoiceModal] = useState<SaleInvoiceRecord | null>(null);
  const [sysSettings, setSysSettings] = useState<SystemSettingsRecord | null>(null);
  const [receiptWidthMm, setReceiptWidthMm] = useState<58 | 80>(80);

  const canDiscount = hasPermission('pos.discount');

  const loadData = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [prodRes, custRes, regRes, sessRes, heldRes, limRes, prefRes, sysRes] = await Promise.all([
        apiFetch<{ ok: true; products: ProductRecord[] }>('/api/products?isActive=true&pageSize=100', {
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
        apiFetch<{ ok: true; heldCarts: HeldCartRow[] }>('/api/pos/held-carts', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; limits: RoleDiscountLimitRecord[] }>('/api/pos/discount-limits', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; preference: PosUserPreferenceRecord }>('/api/pos/preferences', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; settings: SystemSettingsRecord }>('/api/settings/system', {
          accessToken,
          locale,
        }).catch(() => null),
      ]);

      setProducts(prodRes.products);
      setCustomers(custRes.customers.filter((c) => c.isActive));
      setRegisters(regRes.registers.filter((r) => r.isActive));
      setSessions(sessRes.sessions);
      setHeldCarts(heldRes.heldCarts);
      setDiscountLimits(limRes.limits);
      setPrefs(prefRes.preference);
      if (sysRes?.settings) {
        setSysSettings(sysRes.settings);
        setReceiptWidthMm(sysRes.settings.receiptPaperWidthMm === 58 ? 58 : 80);
      }

      const openSessions = sessRes.sessions.filter(
        (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
      );
      if (openSessions.length > 0) {
        setSelectedCashSessionId((prev) =>
          openSessions.some((s) => s.id === prev) ? prev : (openSessions[0]?.id ?? ''),
        );
      } else {
        setSelectedCashSessionId('');
      }
      if (regRes.registers.length > 0 && !openRegId) {
        setOpenRegId(regRes.registers[0]?.id ?? '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR, openRegId, profile?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeCart = useMemo(
    () => carts.find((c) => c.localId === activeCartId) ?? carts[0]!,
    [activeCartId, carts],
  );

  const updateActiveCart = useCallback(
    (updater: (cart: PosCartTab) => PosCartTab) => {
      setCarts((prev) =>
        prev.map((c) => (c.localId === activeCart.localId ? updater(c) : c)),
      );
    },
    [activeCart.localId],
  );

  const myRoleLimit = useMemo(() => {
    return discountLimits.find((l) => l.roleId === profile?.roleId) ?? {
      roleId: profile?.roleId ?? '',
      roleKey: profile?.roleKey,
      maxDiscountPct: profile?.roleKey === 'admin' ? 100 : 0,
      maxDiscountUsd: profile?.roleKey === 'admin' ? 100000 : 0,
      allowWholesalePrice: ['admin', 'manager'].includes(profile?.roleKey ?? ''),
      allowCreditSale: ['admin', 'manager'].includes(profile?.roleKey ?? ''),
    };
  }, [discountLimits, profile]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === activeCart.customerId) ?? null,
    [activeCart.customerId, customers],
  );

  const cartTotals = useMemo(() => {
    return computePosTotals({
      items: activeCart.items.map((it) => ({
        variantId: it.variantId,
        quantityPcs: it.quantityPcs,
        retailPriceUsd: it.retailPriceUsd,
        retailPriceKhr: it.retailPriceKhr,
        wholesalePriceUsd: it.wholesalePriceUsd,
        wholesalePriceKhr: it.wholesalePriceKhr,
      })),
      priceType: activeCart.priceType,
      currencyCode: activeCart.currencyCode,
      discountType: activeCart.discountType,
      discountValue: Number(activeCart.discountValue) || 0,
      fxRateUsdToKhr: DEFAULT_FX,
    });
  }, [activeCart]);

  const discountCapCheck = useMemo(() => {
    return validateRoleDiscountCap({
      subtotalUsd: cartTotals.subtotalUsd,
      discountUsd: cartTotals.discountUsd,
      maxDiscountPct: myRoleLimit.maxDiscountPct,
      maxDiscountUsd: myRoleLimit.maxDiscountUsd,
    });
  }, [cartTotals.discountUsd, cartTotals.subtotalUsd, myRoleLimit]);

  const totalPaidUsd = useMemo(() => {
    return roundUsd(
      activeCart.payments.reduce((sum, p) => {
        const amt = Number(p.amountOriginal) || 0;
        if (amt <= 0) return sum;
        return sum + (p.currencyCode === 'KHR' ? amt / DEFAULT_FX : amt);
      }, 0),
    );
  }, [activeCart.payments]);

  const remainingDueUsd = Math.max(0, roundUsd(cartTotals.totalUsd - totalPaidUsd));

  const savePreferences = async (next: Partial<PosUserPreferenceRecord>) => {
    const merged: PosUserPreferenceRecord = { ...prefs, ...next };
    setPrefs(merged);
    if (!accessToken) return;
    try {
      await apiFetch('/api/pos/preferences', {
        method: 'PUT',
        accessToken,
        locale,
        body: {
          layoutMode: merged.layoutMode,
          cartPosition: merged.cartPosition,
          defaultPriceType: merged.defaultPriceType,
          quickActions: merged.quickActions,
        },
      });
    } catch {
      // Non-blocking UI preference sync
    }
  };

  const addVariantToCart = (product: ProductRecord, variant: ProductVariantRecord) => {
    if (!variant.isActive) return;
    setError(null);
    const variantLabel = [
      locale === 'km' ? variant.colorNameKm ?? variant.colorNameEn : variant.colorNameEn,
      variant.sizeCode,
    ]
      .filter(Boolean)
      .join(' / ');

    updateActiveCart((cart) => {
      const existing = cart.items.find((it) => it.variantId === variant.id);
      if (existing) {
        return {
          ...cart,
          items: cart.items.map((it) =>
            it.variantId === variant.id ? { ...it, quantityPcs: it.quantityPcs + 1 } : it,
          ),
        };
      }
      return {
        ...cart,
        items: [
          ...cart.items,
          {
            variantId: variant.id,
            sku: variant.sku,
            productNameEn: product.nameEn,
            productNameKm: product.nameKm,
            variantLabel: variantLabel || variant.sku,
            retailPriceUsd: product.retailPriceUsd,
            retailPriceKhr: product.retailPriceKhr,
            wholesalePriceUsd: product.wholesalePriceUsd,
            wholesalePriceKhr: product.wholesalePriceKhr,
            quantityPcs: 1,
            availablePcs: variant.totalAvailablePcs ?? 0,
          },
        ],
      };
    });
  };

  const handleScanSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const code = scanInput.trim().toLowerCase();
    if (!code) return;

    // 1. Exact variant SKU match
    for (const prod of products) {
      for (const v of prod.variants ?? []) {
        if (v.isActive && v.sku.toLowerCase() === code) {
          addVariantToCart(prod, v);
          setScanInput('');
          return;
        }
      }
    }

    // 2. Product barcode or product SKU match
    const prodMatch = products.find(
      (p) =>
        (p.barcode && p.barcode.toLowerCase() === code) ||
        p.sku.toLowerCase() === code,
    );
    if (prodMatch) {
      const activeVars = (prodMatch.variants ?? []).filter((v) => v.isActive);
      if (activeVars.length === 1 && activeVars[0]) {
        addVariantToCart(prodMatch, activeVars[0]);
        setScanInput('');
        return;
      }
      if (activeVars.length > 1) {
        setPickerProduct(prodMatch);
        setScanInput('');
        return;
      }
    }

    setError(
      locale === 'km'
        ? `រកមិនឃើញផលិតផល ឬ Barcode "${scanInput.trim()}" ទេ`
        : `No active product or variant matched "${scanInput.trim()}"`,
    );
  };

  const handleOpenCashSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !openRegId) return;
    setError(null);
    try {
      const res = await apiFetch<{ ok: true; sessionId: string; sessionNumber: string }>(
        '/api/cash-sessions/open',
        {
          method: 'POST',
          accessToken,
          locale,
          body: {
            registerId: openRegId,
            openingUsd: Number(openUsd) || 0,
            openingKhr: Number(openKhr) || 0,
          },
        },
      );
      setShowOpenSessionModal(false);
      setNotice(
        locale === 'km'
          ? `បានបើកវគ្គសាច់ប្រាក់ ${res.sessionNumber}`
          : `Opened cash session ${res.sessionNumber}`,
      );
      await loadData();
      setSelectedCashSessionId(res.sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleHoldCart = async () => {
    if (!accessToken || activeCart.items.length === 0) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/pos/held-carts', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          cartLabel: activeCart.label,
          customerId: activeCart.customerId || null,
          priceType: activeCart.priceType,
          currencyCode: activeCart.currencyCode,
          discountType: activeCart.discountType,
          discountValue: Number(activeCart.discountValue) || 0,
          notes: activeCart.notes,
          items: activeCart.items.map((it) => ({
            variantId: it.variantId,
            quantityPcs: it.quantityPcs,
          })),
        },
      });
      setNotice(
        locale === 'km'
          ? 'បានពន្យារកន្ត្រកដោយជោគជ័យ (មិនទាន់កាត់ស្តុកទេ)'
          : 'Cart placed on hold (no stock deducted)',
      );
      updateActiveCart(() => createEmptyCart(carts.length, prefs.defaultPriceType));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleResumeHeldCart = async (held: HeldCartRow) => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch(`/api/pos/held-carts/${held.id}/resume`, {
        method: 'POST',
        accessToken,
        locale,
        body: {},
      });

      const resolvedItems: CartLineItem[] = [];
      for (const raw of held.items ?? []) {
        for (const prod of products) {
          const v = (prod.variants ?? []).find((vr) => vr.id === raw.variantId);
          if (v) {
            const label = [
              locale === 'km' ? v.colorNameKm ?? v.colorNameEn : v.colorNameEn,
              v.sizeCode,
            ]
              .filter(Boolean)
              .join(' / ');
            resolvedItems.push({
              variantId: v.id,
              sku: v.sku,
              productNameEn: prod.nameEn,
              productNameKm: prod.nameKm,
              variantLabel: label || v.sku,
              retailPriceUsd: prod.retailPriceUsd,
              retailPriceKhr: prod.retailPriceKhr,
              wholesalePriceUsd: prod.wholesalePriceUsd,
              wholesalePriceKhr: prod.wholesalePriceKhr,
              quantityPcs: raw.quantityPcs,
              availablePcs: v.totalAvailablePcs ?? 0,
            });
            break;
          }
        }
      }

      const resumedCart: PosCartTab = {
        localId: crypto.randomUUID(),
        label: held.cart_label,
        idempotencyKey: crypto.randomUUID(),
        customerId: held.customer_id ?? '',
        priceType: held.price_type,
        currencyCode: held.currency_code,
        discountType: held.discount_type,
        discountValue: String(held.discount_value ?? 0),
        notes: held.notes ?? '',
        items: resolvedItems,
        payments: [
          {
            id: crypto.randomUUID(),
            paymentMethod: 'CASH',
            currencyCode: held.currency_code,
            amountOriginal: '',
            referenceNo: '',
          },
        ],
      };

      setCarts((prev) => [...prev, resumedCart]);
      setActiveCartId(resumedCart.localId);
      setShowHeldModal(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleDiscardHeldCart = async (id: string) => {
    if (!accessToken) return;
    try {
      await apiFetch(`/api/pos/held-carts/${id}`, {
        method: 'DELETE',
        accessToken,
        locale,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCheckout = async () => {
    if (!accessToken || activeCart.items.length === 0 || submitting) return;
    setError(null);
    setNotice(null);

    if (!activeCart.customerId && remainingDueUsd > 0.01) {
      setError(messages.errors.WALK_IN_CREDIT_FORBIDDEN);
      return;
    }

    if (cartTotals.discountUsd > 0 && (!canDiscount || !discountCapCheck.allowed)) {
      setError(messages.errors.DISCOUNT_LIMIT_EXCEEDED);
      return;
    }

    const validPayments = activeCart.payments
      .filter((p) => (Number(p.amountOriginal) || 0) > 0)
      .map((p) => ({
        paymentMethod: p.paymentMethod,
        currencyCode: p.currencyCode,
        amountOriginal: Number(p.amountOriginal),
        referenceNo: p.referenceNo.trim(),
      }));

    if (validPayments.some((p) => p.paymentMethod === 'CASH') && !selectedCashSessionId) {
      setError(
        locale === 'km'
          ? 'សូមបើក និងជ្រើសរើសវគ្គសាច់ប្រាក់របស់អ្នកមុននឹងទទួលប្រាក់សុទ្ធ (CASH)។'
          : 'Select or open your own cash session before taking a CASH payment.',
      );
      return;
    }

    setSubmitting(true);
    try {

      const res = await apiFetch<{ ok: true; sale: SaleInvoiceRecord }>('/api/sales/checkout', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          idempotencyKey: activeCart.idempotencyKey,
          cashSessionId: selectedCashSessionId || null,
          customerId: activeCart.customerId || null,
          priceType: activeCart.priceType,
          currencyCode: activeCart.currencyCode,
          discountType: activeCart.discountType,
          discountValue: Number(activeCart.discountValue) || 0,
          notes: activeCart.notes.trim(),
          items: activeCart.items.map((it) => ({
            variantId: it.variantId,
            quantityPcs: it.quantityPcs,
          })),
          payments: validPayments,
        },
      });

      setInvoiceModal(res.sale);
      setNotice(
        locale === 'km'
          ? `បានបញ្ចប់ការលក់ ${res.sale.invoice_number} ដោយជោគជ័យ`
          : `Sale ${res.sale.invoice_number} completed`,
      );

      // Replace checked-out cart with fresh clean cart & new idempotency key
      const currentIdx = carts.findIndex((c) => c.localId === activeCart.localId);
      const fresh = createEmptyCart(currentIdx + 1, prefs.defaultPriceType);
      setCarts((prev) => prev.map((c) => (c.localId === activeCart.localId ? fresh : c)));
      setActiveCartId(fresh.localId);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const filteredProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.sku.toLowerCase().includes(q) ||
        (p.barcode ?? '').toLowerCase().includes(q) ||
        p.nameEn.toLowerCase().includes(q) ||
        p.nameKm.toLowerCase().includes(q) ||
        (p.variants ?? []).some((v) => v.sku.toLowerCase().includes(q)),
    );
  }, [products, searchTerm]);

  const openSessions = sessions.filter(
    (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
  );

  return (
    <div className="space-y-5">
      <div className={invoiceModal ? 'space-y-5 no-print' : 'space-y-5'}>
      <Phase5SchemaNotice schemaReady={schemaReady} />

      {/* Header & Customization Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
        <div className="space-y-0.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase5.posTitle}
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {messages.phase5.posSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Active Cash Session Selector */}
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs">
            <Wallet className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
            <select
              value={selectedCashSessionId}
              onChange={(e) => setSelectedCashSessionId(e.target.value)}
              className="bg-transparent focus:outline-none text-xs font-medium text-slate-800 dark:text-slate-200"
            >
              <option value="">
                {openSessions.length === 0
                  ? locale === 'km'
                    ? 'គ្មានវគ្គសាច់ប្រាក់បើកទេ'
                    : 'No Open Cash Session'
                  : locale === 'km'
                    ? '-- មិនភ្ជាប់វគ្គ --'
                    : '-- Unassigned --'}
              </option>
              {openSessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.registerCode} · {s.sessionNumber}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowOpenSessionModal(true)}
              className="px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 font-semibold hover:bg-teal-100 dark:hover:bg-teal-900/50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {locale === 'km' ? 'បើកវគ្គ' : 'Open'}
            </button>
          </div>

          {/* Held Carts Button */}
          <button
            type="button"
            onClick={() => setShowHeldModal(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <PlayCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              {locale === 'km' ? 'កន្ត្រកផ្អាក' : 'Held'} ({heldCarts.length})
            </span>
          </button>

          {/* Layout & Cart Position Toggles */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700/70">
            <button
              type="button"
              onClick={() => void savePreferences({ layoutMode: 'GRID' })}
              title="Grid View"
              aria-label="Grid View"
              className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                prefs.layoutMode === 'GRID'
                  ? 'bg-white dark:bg-slate-900 shadow-xs text-teal-700 dark:text-teal-400'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Grid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void savePreferences({ layoutMode: 'LIST' })}
              title="List View"
              aria-label="List View"
              className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                prefs.layoutMode === 'LIST'
                  ? 'bg-white dark:bg-slate-900 shadow-xs text-teal-700 dark:text-teal-400'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              void savePreferences({
                cartPosition: prefs.cartPosition === 'RIGHT' ? 'LEFT' : 'RIGHT',
              })
            }
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {locale === 'km'
              ? prefs.cartPosition === 'RIGHT'
                ? 'កន្ត្រក៖ ស្តាំ'
                : 'កន្ត្រក៖ ឆ្វេង'
              : `Cart: ${prefs.cartPosition}`}
          </button>

          <button
            type="button"
            onClick={() => void loadData()}
            aria-label={messages.controls.refresh}
            title={messages.controls.refresh}
            className="inline-flex items-center justify-center p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Split Workspace: Catalog vs Multi-Cart Billing */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Catalog Pane */}
        <section
          className={`lg:col-span-7 space-y-4 ${
            prefs.cartPosition === 'LEFT' ? 'lg:order-2' : 'lg:order-1'
          }`}
        >
          {/* Barcode Scanner & Search Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <form
              onSubmit={handleScanSubmit}
              className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-teal-600/40 dark:border-teal-500/40 focus-within:border-teal-700 focus-within:ring-2 focus-within:ring-teal-700/15 transition-colors"
            >
              <Barcode className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
              <input
                ref={scanInputRef}
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder={
                  locale === 'km'
                    ? 'ស្កេន Barcode ឬ SKU រួចចុច Enter...'
                    : 'Scan Barcode / SKU & press Enter...'
                }
                className="w-full bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </form>

            <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus-within:border-teal-700 focus-within:ring-2 focus-within:ring-teal-700/15 transition-colors">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder={
                  locale === 'km'
                    ? 'ស្វែងរកឈ្មោះផលិតផល ឬ SKU...'
                    : 'Filter products by name or SKU...'
                }
                className="w-full bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Product Grid or List */}
          <div
            className={
              prefs.layoutMode === 'GRID'
                ? 'grid grid-cols-1 sm:grid-cols-2 gap-3'
                : 'space-y-2.5'
            }
          >
            {filteredProducts.map((product) => {
              const activeVars = (product.variants ?? []).filter((v) => v.isActive);
              const displayUsd =
                activeCart.priceType === 'WHOLESALE'
                  ? product.wholesalePriceUsd
                  : product.retailPriceUsd;
              const displayKhr =
                activeCart.priceType === 'WHOLESALE'
                  ? product.wholesalePriceKhr
                  : product.retailPriceKhr;

              return (
                <div
                  key={product.id}
                  className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition-colors space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {locale === 'km' ? product.nameKm : product.nameEn}
                      </p>
                      <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                        {product.sku} {product.barcode ? `· ${product.barcode}` : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-xs font-bold text-teal-700 dark:text-teal-400 tabular-nums">
                        {formatMoney(displayUsd, 'USD')}
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {formatMoney(displayKhr || roundKhr(displayUsd * DEFAULT_FX), 'KHR')}
                      </p>
                    </div>
                  </div>

                  {/* Clickable Variants */}
                  <div className="flex flex-wrap gap-1.5">
                    {activeVars.map((variant) => {
                      const stock = variant.totalAvailablePcs ?? 0;
                      const out = stock <= 0;
                      return (
                        <button
                          key={variant.id}
                          type="button"
                          onClick={() => addVariantToCart(product, variant)}
                          className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                            out
                              ? 'border-slate-200 dark:border-slate-800 text-slate-400 bg-slate-50 dark:bg-slate-950'
                              : 'border-slate-200 dark:border-slate-700 hover:border-teal-600 hover:bg-teal-50/60 dark:hover:bg-teal-950/40 text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          {variant.colorHex && (
                            <span
                              className="w-2.5 h-2.5 rounded-full border border-slate-300"
                              style={{ backgroundColor: variant.colorHex }}
                            />
                          )}
                          <span>
                            {variant.colorCode ?? variant.sku}/{variant.sizeCode ?? ''}
                          </span>
                          <span
                            className={`tabular-nums ${
                              out ? 'text-red-500' : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            ({stock})
                          </span>
                        </button>
                      );
                    })}
                    {activeVars.length === 0 && (
                      <span className="text-[11px] text-slate-400">
                        {locale === 'km' ? 'មិនទាន់មាន Variant សកម្ម' : 'No active variants'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
            {filteredProducts.length === 0 && (
              <div className="col-span-full p-8 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
                {loading
                  ? messages.controls.checking
                  : locale === 'km'
                    ? 'រកមិនឃើញផលិតផលទេ'
                    : 'No matching products found'}
              </div>
            )}
          </div>
        </section>

        {/* Cart & Checkout Pane */}
        <section
          className={`lg:col-span-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4 lg:sticky lg:top-20 ${
            prefs.cartPosition === 'LEFT' ? 'lg:order-1' : 'lg:order-2'
          }`}
        >
          {/* Multi-Cart Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-2 border-b border-slate-200 dark:border-slate-800">
            {carts.map((c) => {
              const isActive = c.localId === activeCart.localId;
              return (
                <div
                  key={c.localId}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium shrink-0 whitespace-nowrap transition-colors ${
                    isActive
                      ? 'bg-teal-700 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700/70'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActiveCartId(c.localId)}
                    className="cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <ShoppingCart className="w-3 h-3 shrink-0" />
                    <span>{c.label}</span>
                    {c.items.length > 0 && (
                      <span className="px-1.5 py-0.2 rounded bg-black/15 text-[10px] font-semibold tabular-nums">
                        {c.items.reduce((s, it) => s + it.quantityPcs, 0)}
                      </span>
                    )}
                  </button>
                  {carts.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = carts.filter((x) => x.localId !== c.localId);
                        setCarts(next);
                        if (isActive && next[0]) setActiveCartId(next[0].localId);
                      }}
                      aria-label={`Close ${c.label}`}
                      className="opacity-75 hover:opacity-100 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => {
                const newCart = createEmptyCart(carts.length + 1, prefs.defaultPriceType);
                setCarts((prev) => [...prev, newCart]);
                setActiveCartId(newCart.localId);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>{locale === 'km' ? 'កន្ត្រកថ្មី' : 'New Cart'}</span>
            </button>
          </div>

          {/* Customer & Price Type Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                <UserCheck className="w-3 h-3" />
                {locale === 'km' ? 'អតិថិជន' : 'Customer'}
              </span>
              <select
                value={activeCart.customerId}
                onChange={(e) => {
                  const cid = e.target.value;
                  const cust = customers.find((x) => x.id === cid);
                  updateActiveCart((cart) => ({
                    ...cart,
                    customerId: cid,
                    priceType:
                      cust && cust.customerType === 'WHOLESALE' && myRoleLimit.allowWholesalePrice
                        ? 'WHOLESALE'
                        : cart.priceType,
                  }));
                }}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">
                  {locale === 'km' ? 'អតិថិជនទូទៅ (Walk-in · គ្មានជំពាក់)' : 'Walk-in (Full Payment Required)'}
                </option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} · {locale === 'km' ? c.nameKm : c.nameEn} ({c.customerType})
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-500">
                  {locale === 'km' ? 'ប្រភេទតម្លៃ' : 'Price Type'}
                </span>
                <select
                  value={activeCart.priceType}
                  onChange={(e) =>
                    updateActiveCart((cart) => ({
                      ...cart,
                      priceType: e.target.value as PosPriceType,
                    }))
                  }
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="RETAIL">{locale === 'km' ? 'លក់រាយ' : 'RETAIL'}</option>
                  {myRoleLimit.allowWholesalePrice && (
                    <option value="WHOLESALE">{locale === 'km' ? 'លក់ដុំ' : 'WHOLESALE'}</option>
                  )}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-500">
                  {locale === 'km' ? 'រូបិយប័ណ្ណ' : 'Currency'}
                </span>
                <select
                  value={activeCart.currencyCode}
                  onChange={(e) =>
                    updateActiveCart((cart) => ({
                      ...cart,
                      currencyCode: e.target.value as CurrencyCode,
                    }))
                  }
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="USD">USD ($)</option>
                  <option value="KHR">KHR (៛)</option>
                </select>
              </label>
            </div>
          </div>

          {selectedCustomer && (
            <div className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/50 text-[11px] flex flex-wrap justify-between gap-2 tabular-nums">
              <span>
                {locale === 'km' ? 'ជំពាក់បច្ចុប្បន្ន៖ ' : 'Balance: '}
                <strong className="text-amber-700 dark:text-amber-400">
                  {formatMoney(selectedCustomer.outstandingBalanceUsd, 'USD')}
                </strong>
              </span>
              <span>
                {locale === 'km' ? 'ឥណទាននៅសល់៖ ' : 'Avail. Credit: '}
                <strong className="text-emerald-700 dark:text-emerald-400">
                  {formatMoney(selectedCustomer.availableCreditUsd, 'USD')}
                </strong>
              </span>
            </div>
          )}

          {/* Cart Items */}
          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
            {activeCart.items.map((item, idx) => {
              const computed = cartTotals.lines[idx];
              return (
                <div
                  key={item.variantId}
                  className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium truncate">
                      {locale === 'km' ? item.productNameKm : item.productNameEn}
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">
                      {item.sku} · {item.variantLabel} ·{' '}
                      {formatMoney(computed?.unitPriceUsd ?? 0, 'USD')}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={item.quantityPcs}
                      onChange={(e) => {
                        const qty = Math.max(1, Number(e.target.value) || 1);
                        updateActiveCart((cart) => ({
                          ...cart,
                          items: cart.items.map((x) =>
                            x.variantId === item.variantId ? { ...x, quantityPcs: qty } : x,
                          ),
                        }));
                      }}
                      className="w-14 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-center tabular-nums"
                    />
                    <span className="w-16 text-right text-xs font-semibold tabular-nums">
                      {formatMoney(computed?.lineTotalUsd ?? 0, 'USD')}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateActiveCart((cart) => ({
                          ...cart,
                          items: cart.items.filter((x) => x.variantId !== item.variantId),
                        }))
                      }
                      className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
            {activeCart.items.length === 0 && (
              <div className="py-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
                {locale === 'km'
                  ? 'កន្ត្រកទទេ — ចុចជ្រើសរើស Variant ឬស្កេន Barcode'
                  : 'Cart is empty — click a variant or scan barcode'}
              </div>
            )}
          </div>

          {/* Discount Controls (Role-Capped) */}
          <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/40 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>{locale === 'km' ? 'ការបញ្ចុះតម្លៃ' : 'Discount'}</span>
              <span className="tabular-nums">
                {canDiscount
                  ? `Max ${myRoleLimit.maxDiscountPct}% / ${formatMoney(myRoleLimit.maxDiscountUsd, 'USD')}`
                  : locale === 'km'
                    ? 'គ្មានសិទ្ធិបញ្ចុះតម្លៃ'
                    : 'Not permitted'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                disabled={!canDiscount}
                value={activeCart.discountType}
                onChange={(e) =>
                  updateActiveCart((cart) => ({
                    ...cart,
                    discountType: e.target.value as PosDiscountType,
                    discountValue: e.target.value === 'NONE' ? '0' : cart.discountValue,
                  }))
                }
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs disabled:opacity-50"
              >
                <option value="NONE">{locale === 'km' ? 'គ្មាន' : 'None'}</option>
                <option value="PERCENTAGE">{locale === 'km' ? 'ភាគរយ (%)' : 'Percentage (%)'}</option>
                <option value="FIXED_AMOUNT">
                  {locale === 'km' ? `ចំនួនថេរ (${activeCart.currencyCode})` : `Fixed (${activeCart.currencyCode})`}
                </option>
              </select>
              <input
                type="number"
                min={0}
                step="0.01"
                disabled={!canDiscount || activeCart.discountType === 'NONE'}
                value={activeCart.discountValue}
                onChange={(e) =>
                  updateActiveCart((cart) => ({ ...cart, discountValue: e.target.value }))
                }
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums disabled:opacity-50"
              />
            </div>
            {!discountCapCheck.allowed && (
              <p className="text-[11px] text-red-600 dark:text-red-400">
                {messages.errors.DISCOUNT_LIMIT_EXCEEDED}
              </p>
            )}
          </div>

          {/* Totals Summary */}
          <div className="space-y-1.5 text-xs border-t border-slate-200 dark:border-slate-800 pt-3 tabular-nums">
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{locale === 'km' ? 'សរុបរង' : 'Subtotal'}</span>
              <span className="font-medium text-slate-800 dark:text-slate-200">
                {formatMoney(cartTotals.subtotalUsd, 'USD')}
              </span>
            </div>
            {cartTotals.discountUsd > 0 && (
              <div className="flex justify-between text-amber-700 dark:text-amber-400">
                <span>{locale === 'km' ? 'បញ្ចុះតម្លៃ' : 'Discount'}</span>
                <span className="font-medium">-{formatMoney(cartTotals.discountUsd, 'USD')}</span>
              </div>
            )}
            <div className="flex justify-between items-baseline pt-1 text-base font-bold text-slate-900 dark:text-slate-100">
              <span>{locale === 'km' ? 'សរុបត្រូវបង់' : 'Total'}</span>
              <div className="text-right">
                <p className="text-lg font-bold text-teal-700 dark:text-teal-400">
                  {formatMoney(cartTotals.totalUsd, 'USD')}
                </p>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {formatMoney(cartTotals.totalKhr, 'KHR')}
                </p>
              </div>
            </div>
          </div>

          {/* Split USD / KHR Payment Tenders */}
          <div className="space-y-2 border-t border-slate-200 dark:border-slate-800 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold flex items-center gap-1">
                <CreditCard className="w-3.5 h-3.5" />
                {locale === 'km' ? 'ការទូទាត់ (USD / KHR)' : 'Payments (USD / KHR)'}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    updateActiveCart((cart) => ({
                      ...cart,
                      payments: [
                        {
                          id: crypto.randomUUID(),
                          paymentMethod: 'CASH',
                          currencyCode: cart.currencyCode,
                          amountOriginal:
                            cart.currencyCode === 'KHR'
                              ? String(cartTotals.totalKhr)
                              : String(roundUsd(cartTotals.totalUsd)),
                          referenceNo: '',
                        },
                      ],
                    }))
                  }
                  className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                >
                  {locale === 'km' ? 'បង់ពេញ' : 'Exact Total'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updateActiveCart((cart) => ({
                      ...cart,
                      payments: [
                        ...cart.payments,
                        {
                          id: crypto.randomUUID(),
                          paymentMethod: 'ABA',
                          currencyCode: 'USD',
                          amountOriginal: '',
                          referenceNo: '',
                        },
                      ],
                    }))
                  }
                  className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                >
                  + Split
                </button>
              </div>
            </div>

            {activeCart.payments.map((p) => (
              <div key={p.id} className="grid grid-cols-12 gap-1.5 items-center">
                <select
                  value={p.paymentMethod}
                  onChange={(e) =>
                    updateActiveCart((cart) => ({
                      ...cart,
                      payments: cart.payments.map((x) =>
                        x.id === p.id
                          ? { ...x, paymentMethod: e.target.value as CartPaymentLine['paymentMethod'] }
                          : x,
                      ),
                    }))
                  }
                  className="col-span-4 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="CASH">CASH</option>
                  <option value="ABA">ABA</option>
                  <option value="BANK_TRANSFER">BANK</option>
                  <option value="CARD">CARD</option>
                </select>
                <select
                  value={p.currencyCode}
                  onChange={(e) =>
                    updateActiveCart((cart) => ({
                      ...cart,
                      payments: cart.payments.map((x) =>
                        x.id === p.id ? { ...x, currencyCode: e.target.value as CurrencyCode } : x,
                      ),
                    }))
                  }
                  className="col-span-3 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="USD">USD</option>
                  <option value="KHR">KHR</option>
                </select>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  placeholder="0.00"
                  value={p.amountOriginal}
                  onChange={(e) =>
                    updateActiveCart((cart) => ({
                      ...cart,
                      payments: cart.payments.map((x) =>
                        x.id === p.id ? { ...x, amountOriginal: e.target.value } : x,
                      ),
                    }))
                  }
                  className="col-span-4 px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
                {activeCart.payments.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveCart((cart) => ({
                        ...cart,
                        payments: cart.payments.filter((x) => x.id !== p.id),
                      }))
                    }
                    className="col-span-1 text-slate-400 hover:text-red-600 flex justify-center cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}

            <div className="flex justify-between text-[11px] tabular-nums pt-1">
              <span className="text-slate-500">
                {locale === 'km' ? 'បានបង់៖ ' : 'Paid: '}
                <strong>{formatMoney(totalPaidUsd, 'USD')}</strong>
              </span>
              <span
                className={
                  remainingDueUsd > 0.01
                    ? 'text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-emerald-700 dark:text-emerald-400 font-semibold'
                }
              >
                {locale === 'km' ? 'នៅខ្វះ / ជំពាក់៖ ' : 'Remaining Due: '}
                {formatMoney(remainingDueUsd, 'USD')}
              </span>
            </div>
          </div>

          <input
            value={activeCart.notes}
            onChange={(e) => updateActiveCart((cart) => ({ ...cart, notes: e.target.value }))}
            placeholder={locale === 'km' ? 'កំណត់សម្គាល់វិក្កយបត្រ...' : 'Invoice notes (optional)...'}
            className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          />

          {/* Action Buttons */}
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={activeCart.items.length === 0}
              onClick={() => void handleHoldCart()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <PauseCircle className="w-4 h-4 text-amber-600" />
              <span>{messages.phase5.holdCart}</span>
            </button>
            <button
              type="button"
              disabled={activeCart.items.length === 0 || submitting}
              onClick={() => void handleCheckout()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{submitting ? messages.controls.checking : messages.phase5.checkoutBtn}</span>
            </button>
          </div>
        </section>
      </div>

      {/* Variant Picker Modal (when scanning shared product barcode) */}
      {pickerProduct && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {locale === 'km' ? pickerProduct.nameKm : pickerProduct.nameEn}
              </h3>
              <button type="button" onClick={() => setPickerProduct(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2">
              {(pickerProduct.variants ?? [])
                .filter((v) => v.isActive)
                .map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => {
                      addVariantToCart(pickerProduct, v);
                      setPickerProduct(null);
                    }}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-600 text-xs cursor-pointer"
                  >
                    <span className="font-mono font-semibold">{v.sku}</span>
                    <span>
                      {v.colorCode}/{v.sizeCode} · Avail: {v.totalAvailablePcs ?? 0}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {/* Held Carts Modal */}
      {showHeldModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {locale === 'km' ? 'កន្ត្រកដែលបានពន្យារ (Held Carts)' : 'Held Carts'}
              </h3>
              <button type="button" onClick={() => setShowHeldModal(false)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {heldCarts.map((h) => (
                <div
                  key={h.id}
                  className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3"
                >
                  <div className="text-xs">
                    <p className="font-semibold">{h.cart_label}</p>
                    <p className="text-slate-500">
                      {h.customers
                        ? locale === 'km'
                          ? h.customers.name_km
                          : h.customers.name_en
                        : 'Walk-in'}{' '}
                      · {(h.items ?? []).length} lines · {h.price_type}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleResumeHeldCart(h)}
                      className="px-2.5 py-1 rounded bg-teal-700 text-white text-xs font-medium cursor-pointer"
                    >
                      {locale === 'km' ? 'ទាញយកវិញ' : 'Resume'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDiscardHeldCart(h.id)}
                      className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                    >
                      {locale === 'km' ? 'លុប' : 'Discard'}
                    </button>
                  </div>
                </div>
              ))}
              {heldCarts.length === 0 && (
                <p className="py-6 text-center text-xs text-slate-500">
                  {locale === 'km' ? 'មិនមានកន្ត្រកផ្អាកទេ' : 'No held carts'}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Open Cash Session Modal */}
      {showOpenSessionModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleOpenCashSession(e)}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{messages.phase5.newCashSession}</h3>
              <button
                type="button"
                onClick={() => setShowOpenSessionModal(false)}
                className="cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'បញ្ជរគិតលុយ' : 'Register'}</span>
              <select
                required
                value={openRegId}
                onChange={(e) => setOpenRegId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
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
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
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
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowOpenSessionModal(false)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
              >
                {messages.phase5.newCashSession}
              </button>
            </div>
          </form>
        </div>
      )}
      </div>

      {/* Bilingual Printable Thermal Sales Invoice Modal (58mm / 80mm) */}
      {invoiceModal && (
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
              <button type="button" onClick={() => setInvoiceModal(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <ThermalReceiptContent
              paperWidthMm={receiptWidthMm}
              locale={locale}
              settings={sysSettings}
              sale={{
                invoiceNumber: invoiceModal.invoice_number,
                createdAt: invoiceModal.created_at,
                status: invoiceModal.status,
                customerName: invoiceModal.customer_name_snapshot,
                customerPhone: invoiceModal.customer_phone_snapshot,
                sellerName: invoiceModal.seller_name_snapshot,
                priceType: invoiceModal.price_type,
                fxRateSnapshot: Number(invoiceModal.fx_rate_snapshot),
                subtotalUsd: Number(invoiceModal.subtotal_usd),
                discountUsd: Number(invoiceModal.discount_usd),
                totalUsd: Number(invoiceModal.total_usd),
                totalKhr: Number(invoiceModal.total_khr),
                paidUsd: Number(invoiceModal.paid_usd),
                outstandingUsd: Number(invoiceModal.outstanding_usd),
                items: (invoiceModal.sale_items ?? []).map((it) => ({
                  id: it.id,
                  skuSnapshot: it.sku_snapshot,
                  productNameEn: it.product_name_en_snapshot,
                  productNameKm: it.product_name_km_snapshot,
                  quantityPcs: it.quantity_pcs,
                  unitPriceUsd: Number(it.unit_price_usd_snapshot),
                  lineTotalUsd: Number(it.line_total_usd),
                })),
                payments: (invoiceModal.sale_payments ?? []).map((p) => ({
                  id: p.id,
                  paymentMethod: p.payment_method,
                  currencyCode: p.currency_code,
                  amountOriginal: Number(p.amount_original),
                })),
                notes: invoiceModal.notes,
              }}
            />

            <div className="flex justify-end gap-2 pt-2 no-print">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{messages.phase5.printInvoice}</span>
              </button>
              <button
                type="button"
                onClick={() => setInvoiceModal(null)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
