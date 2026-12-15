import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Grid,
  History,
  List,
  PlayCircle,
  Printer,
  RefreshCw,
  ScanBarcode,
  ShoppingCart,
  Wallet,
  X,
} from 'lucide-react';
import { Phase5SchemaNotice } from '@/src/components/common/Phase5SchemaNotice';
import { ThermalReceiptContent } from '@/src/components/common/ThermalReceiptContent';
import { useI18n } from '@/src/i18n';
import { apiFetch, subscribeNetworkRetryStatus } from '@/src/lib/api/client';
import { isValidAwbForProviderPattern, normalizeAwbNumber } from '@/src/lib/utils/courierShipments';
import { formatMoney, roundKhr, roundUsd } from '@/src/lib/utils/currency';
import {
  derivePosCategories,
  hasNoWaybillYetBadge,
  normalizePosCheckoutPayments,
  type CartLineItem,
  type HeldCartRow,
  type PosCartTab,
  type SaleInvoiceRecord,
} from '@/src/lib/utils/posTerminal';
import { computePosTotals, validateRoleDiscountCap } from '@/src/lib/utils/sales';
import { useAuth } from '@/src/modules/auth/AuthContext';
import { PosCartPane } from '@/src/modules/sales/PosCartPane';
import { PosCatalogPane } from '@/src/modules/sales/PosCatalogPane';
import { PosPaymentModal } from '@/src/modules/sales/PosPaymentModal';
import {
  WaybillAttachModal,
  type WaybillSaleSummary,
} from '@/src/modules/sales/WaybillAttachModal';
import type {
  CashRegisterRecord,
  CashSessionRecord,
  CourierFeeRuleRecord,
  CourierShipmentRecord,
  CustomerRecord,
  PosPriceType,
  PosUserPreferenceRecord,
  ProductRecord,
  ProductVariantRecord,
  RoleDiscountLimitRecord,
  ShippingProviderRecord,
  SystemSettingsRecord,
} from '@/src/types/domain';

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
    paymentMode: 'STANDARD',
    shippingProviderId: '',
    courierName: '',
    recipientName: '',
    recipientPhone: '',
    recipientAddress: '',
    recipientFbName: '',
    inlineWaybillEnabled: false,
    waybillShippingProviderId: '',
    waybillAwbNumber: '',
    waybillCodAmountKhr: '',
    waybillDeliveryFeeKhr: '0',
    waybillShipDate: new Date().toISOString().slice(0, 10),
    waybillNotes: '',
    waybillSource: 'MANUAL',
    waybillExtractionId: '',
    waybillImageFileId: '',
    waybillBarcodeTopAwb: '',
    waybillBarcodeBottomAwb: '',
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

interface PosTerminalPanelProps {
  onOpenSalesHistory?: () => void;
}

export function PosTerminalPanel({ onOpenSalesHistory }: PosTerminalPanelProps = {}) {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const [schemaReady, setSchemaReady] = useState<boolean | null>(null);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [bootstrapProducts, setBootstrapProducts] = useState<ProductRecord[]>([]);
  const [productTotal, setProductTotal] = useState<number>(0);
  const [catalogCategories, setCatalogCategories] = useState<
    Array<{ id: string; nameEn: string; nameKm: string }>
  >([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [bootstrapCustomers, setBootstrapCustomers] = useState<CustomerRecord[]>([]);
  const [couriers, setCouriers] = useState<ShippingProviderRecord[]>([]);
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
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [customerSearchTerm, setCustomerSearchTerm] = useState('');
  const [scanInput, setScanInput] = useState('');
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const bootstrapLoadedRef = useRef(false);

  const [carts, setCarts] = useState<PosCartTab[]>(() => [createEmptyCart(1, 'RETAIL')]);
  const [activeCartId, setActiveCartId] = useState<string>(() => carts[0]?.localId ?? '');
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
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

  // Modals
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [pickerProduct, setPickerProduct] = useState<ProductRecord | null>(null);
  const [showHeldModal, setShowHeldModal] = useState(false);
  const [showOpenSessionModal, setShowOpenSessionModal] = useState(false);
  const [openRegId, setOpenRegId] = useState('');
  const [openUsd, setOpenUsd] = useState('100');
  const [openKhr, setOpenKhr] = useState('400000');
  const [sessionModalError, setSessionModalError] = useState<string | null>(null);
  const [openingSession, setOpeningSession] = useState(false);
  const [creatingRegister, setCreatingRegister] = useState(false);
  const [invoiceModal, setInvoiceModal] = useState<SaleInvoiceRecord | null>(null);
  const [waybillAttachWarning, setWaybillAttachWarning] = useState<string | null>(null);
  const [feeRules, setFeeRules] = useState<CourierFeeRuleRecord[]>([]);
  const [waybillTargetSale, setWaybillTargetSale] = useState<WaybillSaleSummary | null>(null);
  const [sysSettings, setSysSettings] = useState<SystemSettingsRecord | null>(null);
  const [receiptWidthMm, setReceiptWidthMm] = useState<58 | 80>(80);

  const canDiscount = hasPermission('pos.discount');
  const canManageWaybills = hasPermission('cod.waybill.manage');
  const canApproveVariance =
    hasPermission('cod.variance.approve') || hasPermission('settings.manage');
  const activeFx =
    sysSettings?.exchangeRateUsdToKhr && sysSettings.exchangeRateUsdToKhr > 0
      ? sysSettings.exchangeRateUsdToKhr
      : DEFAULT_FX;

  const activeWarehouseId = useMemo(() => {
    const selectedSession = sessions.find((s) => s.id === selectedCashSessionId);
    if (selectedSession) {
      const matchedReg = registers.find((r) => r.id === selectedSession.registerId);
      if (matchedReg?.warehouseId) return matchedReg.warehouseId;
    }
    return registers[0]?.warehouseId ?? '';
  }, [registers, selectedCashSessionId, sessions]);

  const loadData = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!accessToken) return;
      if (!options?.silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const [res, feeRuleRes] = await Promise.all([
          apiFetch<{
            ok: true;
            phase5SchemaReady?: boolean;
            products: ProductRecord[];
            productTotal?: number;
            categories?: Array<{ id: string; nameEn: string; nameKm: string }>;
            customers: CustomerRecord[];
            couriers: ShippingProviderRecord[];
            registers: CashRegisterRecord[];
            sessions: CashSessionRecord[];
            heldCarts: HeldCartRow[];
            limits: RoleDiscountLimitRecord[];
            preference: PosUserPreferenceRecord;
            settings: SystemSettingsRecord | null;
          }>('/api/pos/bootstrap', {
            accessToken,
            locale,
          }),
          apiFetch<{ ok: true; feeRules: CourierFeeRuleRecord[] }>('/api/shipments/fee-rules', {
            accessToken,
            locale,
          }).catch(() => null),
        ]);

        if (typeof res.phase5SchemaReady === 'boolean') {
          setSchemaReady(res.phase5SchemaReady);
        }
        bootstrapLoadedRef.current = true;
        setBootstrapProducts(res.products);
        setProducts(res.products);
        setProductTotal(typeof res.productTotal === 'number' ? res.productTotal : res.products.length);
        setCatalogCategories(res.categories ?? []);
        setBootstrapCustomers(res.customers);
        setCustomers(res.customers);
        setCouriers(res.couriers);
        if (feeRuleRes?.feeRules) {
          setFeeRules(feeRuleRes.feeRules);
        }
        setRegisters(res.registers);
        setSessions(res.sessions);
        setHeldCarts(res.heldCarts);
        setDiscountLimits(res.limits);
        setPrefs(res.preference);
        if (res.settings) {
          setSysSettings(res.settings);
          setReceiptWidthMm(res.settings.receiptPaperWidthMm === 58 ? 58 : 80);
        }

        const openSessions = res.sessions.filter(
          (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
        );
        if (openSessions.length > 0) {
          setSelectedCashSessionId((prev) =>
            openSessions.some((s) => s.id === prev) ? prev : (openSessions[0]?.id ?? ''),
          );
        } else {
          setSelectedCashSessionId('');
        }
        setOpenRegId((prev) =>
          prev && res.registers.some((r) => r.id === prev) ? prev : (res.registers[0]?.id ?? ''),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
      } finally {
        if (!options?.silent) {
          setLoading(false);
        }
      }
    },
    [accessToken, locale, messages.errors.INTERNAL_ERROR, profile?.id],
  );

  const refreshHeldCarts = useCallback(async () => {
    if (!accessToken) return;
    const res = await apiFetch<{ ok: true; heldCarts: HeldCartRow[] }>('/api/pos/held-carts', {
      accessToken,
      locale,
    });
    setHeldCarts(res.heldCarts ?? []);
  }, [accessToken, locale]);

  const refreshOpenSessions = useCallback(async () => {
    if (!accessToken) return;
    const res = await apiFetch<{ ok: true; sessions: CashSessionRecord[] }>(
      '/api/cash-sessions?status=OPEN',
      {
        accessToken,
        locale,
      },
    );
    const owned = (res.sessions ?? []).filter(
      (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
    );
    setSessions(owned);
  }, [accessToken, locale, profile?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Debounced server-side POS product search & category lookup (250ms)
  useEffect(() => {
    if (!accessToken || !bootstrapLoadedRef.current) return;
    const trimmed = searchTerm.trim();
    if (!trimmed && selectedCategoryId === 'ALL') {
      setProducts(bootstrapProducts);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({ page: '1', pageSize: '60' });
      if (trimmed) qs.set('search', trimmed);
      if (selectedCategoryId !== 'ALL') qs.set('categoryId', selectedCategoryId);
      if (activeWarehouseId) qs.set('warehouseId', activeWarehouseId);

      void apiFetch<{ ok: true; products: ProductRecord[] }>(`/api/pos/products?${qs.toString()}`, {
        accessToken,
        locale,
        signal: controller.signal,
      })
        .then((res) => {
          setProducts(res.products);
        })
        .catch(() => {
          // Ignore aborted/transient search errors; local filter remains responsive
        });
    }, 250);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [accessToken, activeWarehouseId, bootstrapProducts, locale, searchTerm, selectedCategoryId]);

  // Debounced server-side customer lookup when Find is used in POS Cart
  useEffect(() => {
    if (!accessToken || !bootstrapLoadedRef.current) return;
    const trimmed = customerSearchTerm.trim();
    if (!trimmed) {
      setCustomers(bootstrapCustomers);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({
        page: '1',
        pageSize: '30',
        isActive: 'true',
        search: trimmed,
      });
      void apiFetch<{ ok: true; customers: CustomerRecord[] }>(`/api/customers?${qs.toString()}`, {
        accessToken,
        locale,
        signal: controller.signal,
      })
        .then((res) => {
          setCustomers((prev) => {
            const activeCustId = carts.find((c) => c.localId === activeCartId)?.customerId;
            const selectedExisting = activeCustId
              ? prev.find((c) => c.id === activeCustId) ??
                bootstrapCustomers.find((c) => c.id === activeCustId)
              : undefined;
            const nextList = res.customers ?? [];
            if (selectedExisting && !nextList.some((c) => c.id === selectedExisting.id)) {
              return [selectedExisting, ...nextList];
            }
            return nextList;
          });
        })
        .catch(() => {
          // Ignore aborted customer lookup
        });
    }, 250);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [accessToken, activeCartId, bootstrapCustomers, carts, customerSearchTerm, locale]);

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
    return (
      discountLimits.find((l) => l.roleId === profile?.roleId) ?? {
        roleId: profile?.roleId ?? '',
        roleKey: profile?.roleKey,
        maxDiscountPct: profile?.roleKey === 'admin' ? 100 : 0,
        maxDiscountUsd: profile?.roleKey === 'admin' ? 100000 : 0,
        allowWholesalePrice: ['admin', 'manager'].includes(profile?.roleKey ?? ''),
        allowCreditSale: ['admin', 'manager'].includes(profile?.roleKey ?? ''),
      }
    );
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
      fxRateUsdToKhr: activeFx,
    });
  }, [activeCart, activeFx]);

  const discountCapCheck = useMemo(() => {
    return validateRoleDiscountCap({
      subtotalUsd: cartTotals.subtotalUsd,
      discountUsd: cartTotals.discountUsd,
      maxDiscountPct: myRoleLimit.maxDiscountPct,
      maxDiscountUsd: myRoleLimit.maxDiscountUsd,
    });
  }, [cartTotals.discountUsd, cartTotals.subtotalUsd, myRoleLimit]);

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

  const findScanMatch = (catalog: ProductRecord[], code: string): boolean => {
    for (const prod of catalog) {
      for (const v of prod.variants ?? []) {
        if (v.isActive && v.sku.toLowerCase() === code) {
          addVariantToCart(prod, v);
          setScanInput('');
          return true;
        }
      }
    }

    const prodMatch = catalog.find(
      (p) =>
        (p.barcode && p.barcode.toLowerCase() === code) ||
        p.sku.toLowerCase() === code,
    );
    if (prodMatch) {
      const activeVars = (prodMatch.variants ?? []).filter((v) => v.isActive);
      if (activeVars.length === 1 && activeVars[0]) {
        addVariantToCart(prodMatch, activeVars[0]);
        setScanInput('');
        return true;
      }
      if (activeVars.length > 1) {
        setPickerProduct(prodMatch);
        setScanInput('');
        return true;
      }
    }
    return false;
  };

  const handleScanSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawCode = scanInput.trim();
    const code = rawCode.toLowerCase();
    if (!code) return;

    if (findScanMatch(products, code) || findScanMatch(bootstrapProducts, code)) {
      return;
    }

    if (accessToken) {
      try {
        const qs = new URLSearchParams({ page: '1', pageSize: '10', search: rawCode });
        if (activeWarehouseId) qs.set('warehouseId', activeWarehouseId);
        const res = await apiFetch<{ ok: true; products: ProductRecord[] }>(
          `/api/pos/products?${qs.toString()}`,
          { accessToken, locale },
        );
        if (findScanMatch(res.products ?? [], code)) {
          return;
        }
      } catch {
        // Fall through to not-found message
      }
    }

    setError(
      locale === 'km'
        ? `រកមិនឃើញផលិតផល ឬ Barcode "${rawCode}" ទេ`
        : `No active product or variant matched "${rawCode}"`,
    );
  };

  const handleCreateDefaultRegister = async () => {
    if (!accessToken || creatingRegister) return;
    setCreatingRegister(true);
    setSessionModalError(null);
    try {
      const res = await apiFetch<{ ok: true; register: { id: string } }>('/api/cash-registers', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          code: 'REG-01',
          nameEn: 'Main Counter Register',
          nameKm: 'បញ្ជរគិតលុយកណ្តាល',
        },
      });
      await loadData();
      if (res.register?.id) {
        setOpenRegId(res.register.id);
      }
    } catch (err) {
      setSessionModalError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setCreatingRegister(false);
    }
  };

  const handleOpenCashSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || openingSession) return;
    if (!openRegId) {
      setSessionModalError(
        locale === 'km'
          ? 'មិនទាន់មានបញ្ជរគិតលុយ (Cash Register) សកម្មនៅឡើយទេ។ សូមបង្កើតបញ្ជរគិតលុយជាមុនសិន។'
          : 'No active cash register is configured yet. Create a register first.',
      );
      return;
    }
    setOpeningSession(true);
    setSessionModalError(null);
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
      setSessionModalError(null);
      setNotice(
        locale === 'km'
          ? `បានបើកវគ្គសាច់ប្រាក់ ${res.sessionNumber}`
          : `Opened cash session ${res.sessionNumber}`,
      );
      await refreshOpenSessions();
      setSelectedCashSessionId(res.sessionId);
    } catch (err) {
      setSessionModalError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setOpeningSession(false);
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
      await refreshHeldCarts();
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

      const localCatalog = [...products, ...bootstrapProducts];
      const missingVariantIds = (held.items ?? [])
        .map((raw) => raw.variantId)
        .filter(
          (vid) =>
            !localCatalog.some((prod) => (prod.variants ?? []).some((vr) => vr.id === vid)),
        );

      let extraCatalog: ProductRecord[] = [];
      if (missingVariantIds.length > 0) {
        const qs = new URLSearchParams({
          page: '1',
          pageSize: '60',
          variantIds: Array.from(new Set(missingVariantIds)).slice(0, 50).join(','),
        });
        if (activeWarehouseId) qs.set('warehouseId', activeWarehouseId);
        const fetched = await apiFetch<{ ok: true; products: ProductRecord[] }>(
          `/api/pos/products?${qs.toString()}`,
          { accessToken, locale },
        );
        extraCatalog = fetched.products ?? [];
      }

      const fullLookupCatalog = [...localCatalog, ...extraCatalog];
      const resolvedItems: CartLineItem[] = [];
      for (const raw of held.items ?? []) {
        for (const prod of fullLookupCatalog) {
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
        paymentMode: 'STANDARD',
        shippingProviderId: '',
        courierName: '',
        recipientName: '',
        recipientPhone: '',
        recipientAddress: '',
        recipientFbName: '',
        inlineWaybillEnabled: false,
        waybillShippingProviderId: '',
        waybillAwbNumber: '',
        waybillCodAmountKhr: '',
        waybillDeliveryFeeKhr: '0',
        waybillShipDate: new Date().toISOString().slice(0, 10),
        waybillNotes: '',
        waybillSource: 'MANUAL',
        waybillExtractionId: '',
        waybillImageFileId: '',
        waybillBarcodeTopAwb: '',
        waybillBarcodeBottomAwb: '',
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
      setHeldCarts((prev) => prev.filter((item) => item.id !== held.id));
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
      setHeldCarts((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleOpenPaymentModal = () => {
    if (activeCart.items.length === 0) return;
    setError(null);
    setNotice(null);

    if (cartTotals.discountUsd > 0 && (!canDiscount || !discountCapCheck.allowed)) {
      setError(messages.errors.DISCOUNT_LIMIT_EXCEEDED);
      return;
    }

    // Pre-fill the first tender line with total due when no amount has been entered yet
    const hasEnteredAmount = activeCart.payments.some((p) => (Number(p.amountOriginal) || 0) > 0);
    if (!hasEnteredAmount && activeCart.payments[0]) {
      const first = activeCart.payments[0];
      const prefillValue =
        first.currencyCode === 'KHR'
          ? String(roundKhr(cartTotals.totalKhr))
          : String(roundUsd(cartTotals.totalUsd));
      updateActiveCart((cart) => ({
        ...cart,
        payments: cart.payments.map((p, idx) =>
          idx === 0 ? { ...p, amountOriginal: prefillValue } : p,
        ),
      }));
    }

    setShowPaymentModal(true);
  };

  const handleCheckout = async () => {
    if (!accessToken || activeCart.items.length === 0 || submitting) return;
    setError(null);
    setNotice(null);

    if (cartTotals.discountUsd > 0 && (!canDiscount || !discountCapCheck.allowed)) {
      setError(messages.errors.DISCOUNT_LIMIT_EXCEEDED);
      return;
    }

    const isCod = activeCart.paymentMode === 'COD';
    const pickedCourier = couriers.find((c) => c.id === activeCart.shippingProviderId);
    const resolvedCourierName =
      activeCart.courierName.trim() || pickedCourier?.nameEn || '';
    const resolvedRecipientName =
      activeCart.recipientName.trim() || selectedCustomer?.nameEn || '';
    const resolvedRecipientPhone =
      activeCart.recipientPhone.trim() || selectedCustomer?.phone || '';
    const resolvedRecipientAddress =
      activeCart.recipientAddress.trim() || selectedCustomer?.addressEn || '';
    const resolvedRecipientFbName =
      activeCart.recipientFbName.trim() || selectedCustomer?.facebookName || '';

    let checkoutPayments: ReturnType<typeof normalizePosCheckoutPayments>['appliedPayments'] = [];
    let inlineWaybillPayload: Record<string, unknown> | undefined;

    if (isCod) {
      if (!resolvedCourierName || !resolvedRecipientPhone || (!activeCart.customerId && !resolvedRecipientName)) {
        setError(
          locale === 'km'
            ? 'សូមបំពេញឈ្មោះអ្នកដឹកជញ្ជូន ឈ្មោះអ្នកទទួល និងលេខទូរស័ព្ទសម្រាប់ COD។'
            : 'Courier name, recipient name, and recipient phone are required for COD orders.',
        );
        return;
      }
      if (activeCart.inlineWaybillEnabled) {
        const wbProviderId =
          activeCart.waybillShippingProviderId || activeCart.shippingProviderId;
        const wbProvider = couriers.find((c) => c.id === wbProviderId) ?? null;
        const wbAwb = normalizeAwbNumber(activeCart.waybillAwbNumber);
        const wbPattern =
          wbProvider?.awbPattern ??
          (wbProvider?.code.toUpperCase() === 'JTE' ? '^J[0-9]{10,15}$' : null);
        if (!wbProviderId || wbAwb.length < 4 || !isValidAwbForProviderPattern(wbAwb, wbPattern)) {
          setError(
            locale === 'km'
              ? 'សូមជ្រើសក្រុមហ៊ុនដឹកជញ្ជូន និងបញ្ចូលលេខប័ណ្ណដឹក AWB ឱ្យបានត្រឹមត្រូវ។'
              : 'Please select a shipping provider and enter a valid AWB number.',
          );
          return;
        }
        inlineWaybillPayload = {
          shippingProviderId: wbProviderId,
          awbNumber: wbAwb,
          ...(activeCart.waybillBarcodeTopAwb
            ? { barcodeTopAwb: activeCart.waybillBarcodeTopAwb }
            : {}),
          ...(activeCart.waybillBarcodeBottomAwb
            ? { barcodeBottomAwb: activeCart.waybillBarcodeBottomAwb }
            : {}),
          shipDate: activeCart.waybillShipDate || new Date().toISOString().slice(0, 10),
          codAmountKhr: Math.max(
            0,
            Math.round(Number(activeCart.waybillCodAmountKhr) || roundKhr(cartTotals.totalKhr)),
          ),
          deliveryFeeKhr: Math.max(
            0,
            Math.round(Number(activeCart.waybillDeliveryFeeKhr) || 0),
          ),
          source: activeCart.waybillSource || 'MANUAL',
          ...(activeCart.waybillExtractionId
            ? { extractionId: activeCart.waybillExtractionId }
            : {}),
          ...(activeCart.waybillImageFileId
            ? { waybillImageFileId: activeCart.waybillImageFileId }
            : {}),
          ...(activeCart.waybillNotes.trim()
            ? { notes: activeCart.waybillNotes.trim() }
            : {}),
        };
      }
    } else {
      const normalized = normalizePosCheckoutPayments({
        payments: activeCart.payments,
        totalDueUsd: cartTotals.totalUsd,
        fxRateUsdToKhr: activeFx,
      });

      if (!normalized.ok) {
        setError(
          locale === 'km'
            ? 'ការទូទាត់តាម ABA / ធនាគារ / កាត មិនអាចលើសពីចំនួនសរុបត្រូវបង់ទេ។'
            : 'Non-cash payments cannot exceed invoice total.',
        );
        return;
      }

      const remainingDueUsd = Math.max(0, roundUsd(cartTotals.totalUsd - normalized.appliedPaidUsd));
      if (!activeCart.customerId && remainingDueUsd > 0.01) {
        setError(messages.errors.WALK_IN_CREDIT_FORBIDDEN);
        return;
      }

      if (
        normalized.appliedPayments.some((p) => p.paymentMethod === 'CASH') &&
        !selectedCashSessionId
      ) {
        setError(
          locale === 'km'
            ? 'សូមបើក និងជ្រើសរើសវគ្គសាច់ប្រាក់របស់អ្នកមុននឹងទទួលប្រាក់សុទ្ធ (CASH)។'
            : 'Select or open your own cash session before taking a CASH payment.',
        );
        return;
      }

      checkoutPayments = normalized.appliedPayments;
    }

    setSubmitting(true);
    setWaybillAttachWarning(null);
    try {
      const res = await apiFetch<{
        ok: true;
        sale: SaleInvoiceRecord;
        waybillAttachError?: string | null;
      }>('/api/sales/checkout', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          idempotencyKey: activeCart.idempotencyKey,
          cashSessionId: isCod ? null : selectedCashSessionId || null,
          customerId: activeCart.customerId || null,
          priceType: activeCart.priceType,
          currencyCode: activeCart.currencyCode,
          discountType: activeCart.discountType,
          discountValue: Number(activeCart.discountValue) || 0,
          notes: activeCart.notes.trim(),
          paymentMode: activeCart.paymentMode,
          ...(isCod
            ? {
                shippingProviderId: activeCart.shippingProviderId || null,
                courierName: resolvedCourierName,
                recipientName: resolvedRecipientName,
                recipientPhone: resolvedRecipientPhone,
                recipientAddress: resolvedRecipientAddress,
                recipientFbName: resolvedRecipientFbName,
                ...(inlineWaybillPayload ? { waybill: inlineWaybillPayload } : {}),
              }
            : {}),
          items: activeCart.items.map((it) => ({
            variantId: it.variantId,
            quantityPcs: it.quantityPcs,
          })),
          payments: checkoutPayments,
        },
      });

      setShowPaymentModal(false);
      if (res.sale) {
        setInvoiceModal(res.sale);
      }
      if (res.waybillAttachError) {
        setWaybillAttachWarning(res.waybillAttachError);
      }
      const invoiceNo = res.sale?.invoice_number ?? '';
      setNotice(
        res.waybillAttachError
          ? messages.phase5.codPartialWaybillWarning
          : isCod
            ? locale === 'km'
              ? `បានបង្កើតវិក្កយបត្រ COD ${invoiceNo} ដោយជោគជ័យ`
              : `COD order ${invoiceNo} created`
            : locale === 'km'
              ? `បានបញ្ចប់ការលក់ ${invoiceNo} ដោយជោគជ័យ`
              : `Sale ${invoiceNo} completed`,
      );

      const soldQtyByVariant = new Map<string, number>();
      for (const line of activeCart.items) {
        soldQtyByVariant.set(
          line.variantId,
          (soldQtyByVariant.get(line.variantId) ?? 0) + line.quantityPcs,
        );
      }

      const applySoldDeduction = (prev: ProductRecord[]) =>
        prev.map((prod) => {
          const nextVariants = (prod.variants ?? []).map((v) => {
            const soldQty = soldQtyByVariant.get(v.id);
            if (!soldQty) return v;
            return {
              ...v,
              totalAvailablePcs: Math.max(0, (v.totalAvailablePcs ?? 0) - soldQty),
            };
          });
          const nextTotal = nextVariants.reduce(
            (acc, v) => acc + (v.totalAvailablePcs ?? 0),
            0,
          );
          return {
            ...prod,
            variants: nextVariants,
            totalAvailablePcs: nextTotal,
          };
        });

      setProducts(applySoldDeduction);
      setBootstrapProducts(applySoldDeduction);

      const addedDebtUsd = Number(res.sale?.outstanding_usd ?? 0);
      if (activeCart.customerId && (addedDebtUsd > 0 || (isCod && resolvedRecipientFbName))) {
        const applyCustomerUpdate = (prev: CustomerRecord[]) =>
          prev.map((cust) => {
            if (cust.id !== activeCart.customerId) return cust;
            const nextOutstanding =
              addedDebtUsd > 0
                ? roundUsd(cust.outstandingBalanceUsd + addedDebtUsd)
                : cust.outstandingBalanceUsd;
            return {
              ...cust,
              outstandingBalanceUsd: nextOutstanding,
              availableCreditUsd: Math.max(0, roundUsd(cust.creditLimitUsd - nextOutstanding)),
              facebookName:
                isCod && resolvedRecipientFbName ? resolvedRecipientFbName : cust.facebookName,
            };
          });
        setCustomers(applyCustomerUpdate);
        setBootstrapCustomers(applyCustomerUpdate);
      }

      const currentIdx = carts.findIndex((c) => c.localId === activeCart.localId);
      const fresh = createEmptyCart(currentIdx + 1, prefs.defaultPriceType);
      setCarts((prev) => prev.map((c) => (c.localId === activeCart.localId ? fresh : c)));
      setActiveCartId(fresh.localId);
    } catch (err) {
      // Keep activeCart.idempotencyKey unchanged across failed checkout attempts so manual retries deduplicate cleanly
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const categories = useMemo(() => {
    const derived = derivePosCategories(bootstrapProducts, locale);
    if (catalogCategories.length === 0) return derived;
    const byId = new Map(derived.map((c) => [c.id, c]));
    for (const cat of catalogCategories) {
      if (!byId.has(cat.id)) {
        byId.set(cat.id, {
          id: cat.id,
          name: (locale === 'km' ? cat.nameKm || cat.nameEn : cat.nameEn || cat.nameKm) || 'Other',
          count: 0,
        });
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [bootstrapProducts, catalogCategories, locale]);

  const filteredProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategoryId !== 'ALL' && p.categoryId !== selectedCategoryId) {
        return false;
      }
      if (!q) return true;
      return (
        p.sku.toLowerCase().includes(q) ||
        (p.barcode ?? '').toLowerCase().includes(q) ||
        p.nameEn.toLowerCase().includes(q) ||
        p.nameKm.toLowerCase().includes(q) ||
        (p.variants ?? []).some((v) => v.sku.toLowerCase().includes(q))
      );
    });
  }, [products, searchTerm, selectedCategoryId]);

  const openSessions = sessions.filter(
    (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
  );
  const activeItemCount = activeCart.items.reduce((sum, it) => sum + it.quantityPcs, 0);
  const showMobileStickyBar =
    activeItemCount > 0 && !showPaymentModal && !invoiceModal && !pickerProduct && !mobileCartOpen;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        scanInputRef.current?.focus();
        scanInputRef.current?.select();
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditable =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        scanInputRef.current?.focus();
        scanInputRef.current?.select();
        return;
      }

      if (e.key === 'Escape') {
        if (pickerProduct) {
          setPickerProduct(null);
        } else if (showHeldModal) {
          setShowHeldModal(false);
        } else if (showOpenSessionModal && !openingSession) {
          setShowOpenSessionModal(false);
          setSessionModalError(null);
        } else if (mobileCartOpen) {
          setMobileCartOpen(false);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileCartOpen, openingSession, pickerProduct, showHeldModal, showOpenSessionModal]);

  return (
    <div className={showMobileStickyBar ? 'space-y-4 pb-20 lg:pb-0' : 'space-y-4'}>
      <div className={invoiceModal ? 'space-y-5 no-print' : 'space-y-5'}>
        <Phase5SchemaNotice schemaReady={schemaReady} />

        {/* Compact POS Top Header */}
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-[#E5E9ED] dark:border-slate-800 px-4 py-3 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-[#172B35] dark:text-slate-100">
              {messages.phase5.posTitle}
            </h1>
            <p className="text-xs text-[#64748B] dark:text-slate-400 truncate">
              {messages.phase5.posSubtitle}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Active Cash Session Selector */}
            <div className="min-h-[38px] inline-flex items-center gap-2 px-3 py-1 rounded-lg bg-[#F7F9FA] dark:bg-slate-950 border border-[#E5E9ED] dark:border-slate-800 text-xs">
              <Wallet className="w-4 h-4 text-[#087F75] dark:text-teal-400 shrink-0" />
              <select
                aria-label={locale === 'km' ? 'វគ្គសាច់ប្រាក់' : 'Cash session'}
                value={selectedCashSessionId}
                onChange={(e) => setSelectedCashSessionId(e.target.value)}
                className="bg-transparent focus:outline-none text-xs font-medium text-[#172B35] dark:text-slate-200 max-w-[190px]"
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
                onClick={() => {
                  setSessionModalError(null);
                  setShowOpenSessionModal(true);
                }}
                className="px-2.5 py-1 rounded-md bg-[#087F75]/10 dark:bg-teal-950/60 text-[#087F75] dark:text-teal-300 font-semibold hover:bg-[#087F75]/15 dark:hover:bg-teal-900/50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {locale === 'km' ? 'បើកវគ្គ' : 'Open'}
              </button>
            </div>

            {/* Held Carts Indicator & Trigger */}
            <button
              type="button"
              onClick={() => setShowHeldModal(true)}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-[#172B35] dark:text-slate-200 hover:bg-[#F7F9FA] dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <PlayCircle className="w-4 h-4 text-[#F59E0B] shrink-0" />
              <span className="tabular-nums">
                {locale === 'km' ? 'កន្ត្រកផ្អាក' : 'Held'} ({heldCarts.length})
              </span>
            </button>

            {/* Grid / List Display Toggle */}
            <div className="min-h-[38px] inline-flex items-center p-0.5 rounded-lg bg-[#F7F9FA] dark:bg-slate-800 border border-[#E5E9ED] dark:border-slate-700/70">
              <button
                type="button"
                onClick={() => void savePreferences({ layoutMode: 'GRID' })}
                title="Grid View"
                aria-label="Grid View"
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  prefs.layoutMode === 'GRID'
                    ? 'bg-white dark:bg-slate-900 shadow-xs text-[#087F75] dark:text-teal-400'
                    : 'text-[#64748B] hover:text-[#172B35] dark:hover:text-slate-200'
                }`}
              >
                <Grid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void savePreferences({ layoutMode: 'LIST' })}
                title="List View"
                aria-label="List View"
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  prefs.layoutMode === 'LIST'
                    ? 'bg-white dark:bg-slate-900 shadow-xs text-[#087F75] dark:text-teal-400'
                    : 'text-[#64748B] hover:text-[#172B35] dark:hover:text-slate-200'
                }`}
              >
                <List className="w-4 h-4" />
              </button>
            </div>

            {/* Mobile/Tablet Quick Cart Drawer Trigger */}
            <button
              type="button"
              onClick={() => setMobileCartOpen(true)}
              className="lg:hidden min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#087F75]/35 bg-[#087F75]/10 text-xs font-semibold text-[#087F75] dark:text-teal-300 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShoppingCart className="w-4 h-4 shrink-0" />
              <span className="tabular-nums">
                {messages.phase5.viewCart} ({activeItemCount})
              </span>
            </button>

            {/* Sales History Navigation Shortcut */}
            {onOpenSalesHistory && (
              <button
                type="button"
                onClick={onOpenSalesHistory}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-[#172B35] dark:text-slate-200 hover:bg-[#F7F9FA] dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <History className="w-4 h-4 text-[#64748B] shrink-0" />
                <span>{messages.phase5.posHistoryBtn}</span>
              </button>
            )}

            {/* Refresh Catalog & Sessions */}
            <button
              type="button"
              onClick={() => void loadData()}
              aria-label={messages.controls.refresh}
              title={messages.controls.refresh}
              className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center p-2 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#64748B] dark:text-slate-300 hover:text-[#172B35] hover:bg-[#F7F9FA] dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {(networkRetrying || browserOffline) && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex items-center gap-2 text-xs text-amber-800 dark:text-amber-300">
            <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
            <span>{messages.phase5.networkLostRetrying}</span>
          </div>
        )}
        {error && !showPaymentModal && (
          <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-[#DC2626] dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-[#16A34A] dark:text-emerald-300">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {/* Two-Column POS Workspace: Flexible Left Catalog + Fixed Viewport-Locked Right Cart */}
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_390px] xl:grid-cols-[minmax(0,1fr)_410px] gap-5 items-start">
          <section className="min-w-0">
            <PosCatalogPane
              locale={locale}
              loading={loading}
              layoutMode={prefs.layoutMode}
              priceType={activeCart.priceType}
              fxRate={activeFx}
              totalProductCount={Math.max(productTotal, bootstrapProducts.length)}
              categories={categories}
              selectedCategoryId={selectedCategoryId}
              onSelectCategory={setSelectedCategoryId}
              searchTerm={searchTerm}
              onSearchChange={setSearchTerm}
              scanInput={scanInput}
              onScanInputChange={setScanInput}
              onScanSubmit={(e) => void handleScanSubmit(e)}
              scanInputRef={scanInputRef}
              filteredProducts={filteredProducts}
              onAddVariant={addVariantToCart}
              onOpenVariantPicker={setPickerProduct}
              onClearFilters={() => {
                setSelectedCategoryId('ALL');
                setSearchTerm('');
              }}
              addToCartLabel={messages.phase5.addToCart}
              selectOptionLabel={messages.phase5.selectOption}
            />
          </section>

          <aside className="hidden lg:flex lg:flex-col lg:sticky lg:top-20 lg:h-[calc(100vh-6.25rem)] min-w-0">
            <PosCartPane
              className="h-full"
              locale={locale}
              carts={carts}
              activeCart={activeCart}
              customers={customers}
              selectedCustomer={selectedCustomer}
              allowWholesalePrice={myRoleLimit.allowWholesalePrice}
              canDiscount={canDiscount}
              maxDiscountPct={myRoleLimit.maxDiscountPct}
              maxDiscountUsd={myRoleLimit.maxDiscountUsd}
              discountCapAllowed={discountCapCheck.allowed}
              discountCapErrorText={messages.errors.DISCOUNT_LIMIT_EXCEEDED}
              cartTotals={cartTotals}
              holdCartLabel={messages.phase5.holdCart}
              payButtonLabel={locale === 'km' ? 'ទូទាត់ប្រាក់' : 'Pay'}
              onSelectCart={setActiveCartId}
              onCloseCart={(localId) => {
                const next = carts.filter((x) => x.localId !== localId);
                setCarts(next);
                if (activeCart.localId === localId && next[0]) {
                  setActiveCartId(next[0].localId);
                }
              }}
              onNewCart={() => {
                const newCart = createEmptyCart(carts.length + 1, prefs.defaultPriceType);
                setCarts((prev) => [...prev, newCart]);
                setActiveCartId(newCart.localId);
              }}
              onUpdateCart={updateActiveCart}
              onHoldCart={() => void handleHoldCart()}
              onOpenPaymentModal={handleOpenPaymentModal}
              onSearchCustomers={setCustomerSearchTerm}
            />
          </aside>
        </div>

        {/* Mobile / Tablet Slide-Over Cart Drawer */}
        {mobileCartOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={messages.phase5.viewCart}
            className="fixed inset-0 z-50 lg:hidden flex justify-end"
          >
            <div
              className="fixed inset-0 bg-slate-950/55 backdrop-blur-[1px]"
              onClick={() => setMobileCartOpen(false)}
              aria-hidden="true"
            />
            <div className="relative z-10 w-full max-w-md h-full p-2 sm:p-3 flex flex-col">
              <PosCartPane
                className="h-full shadow-2xl"
                locale={locale}
                carts={carts}
                activeCart={activeCart}
                customers={customers}
                selectedCustomer={selectedCustomer}
                allowWholesalePrice={myRoleLimit.allowWholesalePrice}
                canDiscount={canDiscount}
                maxDiscountPct={myRoleLimit.maxDiscountPct}
                maxDiscountUsd={myRoleLimit.maxDiscountUsd}
                discountCapAllowed={discountCapCheck.allowed}
                discountCapErrorText={messages.errors.DISCOUNT_LIMIT_EXCEEDED}
                cartTotals={cartTotals}
                holdCartLabel={messages.phase5.holdCart}
                payButtonLabel={locale === 'km' ? 'ទូទាត់ប្រាក់' : 'Pay'}
                onSelectCart={setActiveCartId}
                onCloseCart={(localId) => {
                  const next = carts.filter((x) => x.localId !== localId);
                  setCarts(next);
                  if (activeCart.localId === localId && next[0]) {
                    setActiveCartId(next[0].localId);
                  }
                }}
                onNewCart={() => {
                  const newCart = createEmptyCart(carts.length + 1, prefs.defaultPriceType);
                  setCarts((prev) => [...prev, newCart]);
                  setActiveCartId(newCart.localId);
                }}
                onUpdateCart={updateActiveCart}
                onHoldCart={() => void handleHoldCart()}
                onOpenPaymentModal={() => {
                  setMobileCartOpen(false);
                  handleOpenPaymentModal();
                }}
                onSearchCustomers={setCustomerSearchTerm}
                onCloseDrawer={() => setMobileCartOpen(false)}
              />
            </div>
          </div>
        )}

        {/* Mobile / Tablet Sticky Checkout Bar (Compact <= 64px height) */}
        {showMobileStickyBar && (
          <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-t border-[#E5E9ED] dark:border-slate-800 px-4 flex items-center">
            <div className="max-w-3xl mx-auto w-full flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setMobileCartOpen(true)}
                className="flex items-center gap-2.5 text-left min-w-0 cursor-pointer"
              >
                <span className="w-9 h-9 rounded-lg bg-[#F7F9FA] dark:bg-slate-800 border border-[#E5E9ED] dark:border-slate-700 inline-flex items-center justify-center text-[#087F75] dark:text-teal-400 shrink-0">
                  <ShoppingCart className="w-4 h-4" />
                </span>
                <div className="min-w-0 tabular-nums">
                  <p className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">
                    {activeItemCount} {locale === 'km' ? 'មុខទំនិញ' : 'items'} · {messages.phase5.viewCart}
                  </p>
                  <p className="text-sm font-bold text-[#172B35] dark:text-slate-100 truncate">
                    {formatMoney(cartTotals.totalUsd, 'USD')} · {formatMoney(cartTotals.totalKhr, 'KHR')}
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={handleOpenPaymentModal}
                className="min-h-[42px] px-5 py-2 rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-sm font-semibold inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer transition-colors"
              >
                <CreditCard className="w-4 h-4" />
                <span>{locale === 'km' ? 'ទូទាត់ប្រាក់' : 'Pay'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Dedicated Payment Checkout Modal */}
        <PosPaymentModal
          open={showPaymentModal}
          locale={locale}
          messages={messages}
          accessToken={accessToken}
          canManageWaybills={canManageWaybills}
          activeCart={activeCart}
          selectedCustomer={selectedCustomer}
          couriers={couriers}
          cartTotals={cartTotals}
          fxRate={activeFx}
          selectedCashSessionId={selectedCashSessionId}
          submitting={submitting}
          error={error}
          confirmLabel={messages.phase5.checkoutBtn}
          checkingLabel={messages.controls.checking}
          cancelLabel={messages.controls.cancel}
          onClose={() => {
            setShowPaymentModal(false);
            setError(null);
          }}
          onUpdateCart={updateActiveCart}
          onOpenCashSessionModal={() => {
            setSessionModalError(null);
            setShowOpenSessionModal(true);
          }}
          onConfirmCheckout={() => void handleCheckout()}
        />

        {/* Variant Picker Modal */}
        {pickerProduct && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4"
          >
            <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-[#E5E9ED] dark:border-slate-800 p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-mono text-[#64748B] dark:text-slate-400">
                    {pickerProduct.sku}
                  </p>
                  <h3 className="text-base font-semibold text-[#172B35] dark:text-slate-100">
                    {locale === 'km' ? pickerProduct.nameKm : pickerProduct.nameEn}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setPickerProduct(null)}
                  aria-label="Close variant picker"
                  className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#172B35] hover:bg-[#F7F9FA] dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                {(pickerProduct.variants ?? [])
                  .filter((v) => v.isActive)
                  .map((v) => {
                    const stock = v.totalAvailablePcs ?? 0;
                    const out = stock <= 0;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => {
                          addVariantToCart(pickerProduct, v);
                          setPickerProduct(null);
                        }}
                        className="w-full min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-xl border border-[#E5E9ED] dark:border-slate-700 hover:border-[#087F75] hover:bg-[#087F75]/5 dark:hover:bg-teal-950/30 text-xs cursor-pointer transition-colors"
                      >
                        <span className="inline-flex items-center gap-2 font-medium text-[#172B35] dark:text-slate-100">
                          {v.colorHex && (
                            <span
                              className="w-3 h-3 rounded-full border border-[#E5E9ED]"
                              style={{ backgroundColor: v.colorHex }}
                            />
                          )}
                          <span className="font-mono font-semibold">{v.sku}</span>
                          <span className="text-[#64748B] dark:text-slate-400">
                            · {v.colorCode ?? ''}/{v.sizeCode ?? ''}
                          </span>
                        </span>
                        <span
                          className={`font-semibold tabular-nums ${
                            out ? 'text-[#DC2626]' : 'text-[#16A34A] dark:text-emerald-400'
                          }`}
                        >
                          {out
                            ? locale === 'km'
                              ? 'អស់ស្តុក · 0'
                              : 'Out · 0'
                            : locale === 'km'
                              ? `ស្តុក · ${stock}`
                              : `Avail · ${stock}`}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          </div>
        )}

        {/* Held Carts Modal */}
        {showHeldModal && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4"
          >
            <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-[#E5E9ED] dark:border-slate-800 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-[#172B35] dark:text-slate-100">
                  {locale === 'km' ? 'កន្ត្រកដែលបានពន្យារ (Held Carts)' : 'Held Carts'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowHeldModal(false)}
                  aria-label="Close held carts"
                  className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#172B35] hover:bg-[#F7F9FA] dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {heldCarts.map((h) => (
                  <div
                    key={h.id}
                    className="p-3.5 rounded-xl border border-[#E5E9ED] dark:border-slate-800 flex items-center justify-between gap-3"
                  >
                    <div className="text-xs space-y-0.5">
                      <p className="font-semibold text-[#172B35] dark:text-slate-100">
                        {h.cart_label}
                      </p>
                      <p className="text-[#64748B] dark:text-slate-400">
                        {h.customers
                          ? locale === 'km'
                            ? h.customers.name_km
                            : h.customers.name_en
                          : 'Walk-in'}{' '}
                        · {(h.items ?? []).length} lines · {h.price_type}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleResumeHeldCart(h)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#087F75] hover:bg-[#06685F] text-white text-xs font-semibold cursor-pointer"
                      >
                        {locale === 'km' ? 'ទាញយកវិញ' : 'Resume'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDiscardHeldCart(h.id)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 text-xs font-medium text-[#172B35] dark:text-slate-200 cursor-pointer"
                      >
                        {locale === 'km' ? 'លុប' : 'Discard'}
                      </button>
                    </div>
                  </div>
                ))}
                {heldCarts.length === 0 && (
                  <p className="py-8 text-center text-xs text-[#64748B]">
                    {locale === 'km' ? 'មិនមានកន្ត្រកផ្អាកទេ' : 'No held carts'}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Open Cash Session Modal */}
        {showOpenSessionModal && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-60 bg-slate-950/55 flex items-center justify-center p-4"
          >
            <form
              onSubmit={(e) => void handleOpenCashSession(e)}
              className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-[#E5E9ED] dark:border-slate-800 p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-[#172B35] dark:text-slate-100">
                  {messages.phase5.newCashSession}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setShowOpenSessionModal(false);
                    setSessionModalError(null);
                  }}
                  aria-label="Close session modal"
                  className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#172B35] hover:bg-[#F7F9FA] dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {sessionModalError && (
                <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-[#DC2626] dark:text-red-300">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{sessionModalError}</span>
                </div>
              )}
              {registers.length === 0 ? (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 space-y-2 text-xs text-amber-800 dark:text-amber-200">
                  <p>
                    {locale === 'km'
                      ? 'មិនទាន់មានបញ្ជរគិតលុយ (Cash Register) នៅក្នុងមូលដ្ឋានទិន្នន័យទេ ដូច្នេះមិនអាចបើកវគ្គសាច់ប្រាក់សម្រាប់ការបង់ CASH បានទេ។'
                      : 'No active cash registers found. A cash register is required before opening a CASH session.'}
                  </p>
                  {hasPermission('settings.manage') ? (
                    <button
                      type="button"
                      disabled={creatingRegister}
                      onClick={() => void handleCreateDefaultRegister()}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#F59E0B] hover:bg-amber-600 disabled:opacity-60 text-white font-semibold cursor-pointer"
                    >
                      {creatingRegister
                        ? messages.controls.checking
                        : locale === 'km'
                          ? 'បង្កើតបញ្ជរគិតលុយដើម (REG-01)'
                          : 'Create Default Register (REG-01)'}
                    </button>
                  ) : (
                    <p className="text-[11px] opacity-90">
                      {locale === 'km'
                        ? 'សូមស្នើសុំអ្នកគ្រប់គ្រងប្រព័ន្ធ (Admin) បង្កើតបញ្ជរគិតលុយ ឬដំណើរការ seed_phase5.sql។'
                        : 'Ask an Admin to create a cash register or run seed_phase5.sql.'}
                    </p>
                  )}
                </div>
              ) : (
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[#172B35] dark:text-slate-200">
                    {locale === 'km' ? 'បញ្ជរគិតលុយ' : 'Register'}
                  </span>
                  <select
                    required
                    value={openRegId}
                    onChange={(e) => setOpenRegId(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-[#172B35] dark:text-slate-100"
                  >
                    {registers.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.code} · {locale === 'km' ? r.nameKm : r.nameEn}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[#172B35] dark:text-slate-200">
                    Opening USD
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={openUsd}
                    onChange={(e) => setOpenUsd(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[#172B35] dark:text-slate-200">
                    Opening KHR
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="100"
                    value={openKhr}
                    onChange={(e) => setOpenKhr(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                  />
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setShowOpenSessionModal(false);
                    setSessionModalError(null);
                  }}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-[#E5E9ED] dark:border-slate-700 text-xs font-medium text-[#172B35] dark:text-slate-200 cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  disabled={openingSession || !openRegId}
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-[#087F75] hover:bg-[#06685F] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                >
                  {openingSession ? messages.controls.checking : messages.phase5.newCashSession}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* Bilingual Printable Thermal Sales Invoice Modal (58mm / 80mm) */}
      {invoiceModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4 print-modal-backdrop">
          <div
            className={`w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-[#E5E9ED] dark:border-slate-800 p-5 space-y-4 max-h-[90vh] overflow-y-auto print-modal-sheet ${
              receiptWidthMm === 58 ? 'print-thermal-58' : 'print-thermal-80'
            }`}
          >
            <div className="flex items-center justify-between border-b border-[#E5E9ED] dark:border-slate-800 pb-2.5 no-print">
              <div className="inline-flex items-center gap-1 rounded-lg bg-[#F7F9FA] dark:bg-slate-800 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setReceiptWidthMm(58)}
                  className={`px-2.5 py-1 rounded-md cursor-pointer ${
                    receiptWidthMm === 58
                      ? 'bg-white dark:bg-slate-900 font-semibold text-[#087F75]'
                      : 'text-[#64748B]'
                  }`}
                >
                  58mm
                </button>
                <button
                  type="button"
                  onClick={() => setReceiptWidthMm(80)}
                  className={`px-2.5 py-1 rounded-md cursor-pointer ${
                    receiptWidthMm === 80
                      ? 'bg-white dark:bg-slate-900 font-semibold text-[#087F75]'
                      : 'text-[#64748B]'
                  }`}
                >
                  80mm
                </button>
              </div>
              <button
                type="button"
                onClick={() => setInvoiceModal(null)}
                aria-label="Close receipt"
                className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#172B35] hover:bg-[#F7F9FA] dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {invoiceModal.status === 'COD' && (
              <div className="no-print space-y-2">
                {waybillAttachWarning && (
                  <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-800 dark:text-rose-200 space-y-0.5">
                    <p className="font-semibold">{messages.phase5.codPartialWaybillWarning}</p>
                    <p className="text-[11px] opacity-90">{waybillAttachWarning}</p>
                  </div>
                )}
                {hasNoWaybillYetBadge(invoiceModal) ? (
                  <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{messages.phase5.noWaybillYetBadge}</span>
                    </span>
                    {canManageWaybills && (
                      <button
                        type="button"
                        onClick={() => setWaybillTargetSale(invoiceModal)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white font-semibold whitespace-nowrap cursor-pointer"
                      >
                        <ScanBarcode className="w-3.5 h-3.5" />
                        <span>{messages.phase5.uploadWaybillActionBtn}</span>
                      </button>
                    )}
                  </div>
                ) : (
                  Boolean(invoiceModal.active_waybill) && (
                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-medium text-emerald-800 dark:text-emerald-300 font-mono">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          AWB:{' '}
                          {(invoiceModal.active_waybill as CourierShipmentRecord).awbNumber ?? '—'}
                        </span>
                      </span>
                      {canManageWaybills && (
                        <button
                          type="button"
                          onClick={() => setWaybillTargetSale(invoiceModal)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 font-medium hover:bg-emerald-100 dark:hover:bg-emerald-900/40 cursor-pointer"
                        >
                          <ScanBarcode className="w-3.5 h-3.5" />
                          <span>{messages.phase5.viewEditWaybillBtn}</span>
                        </button>
                      )}
                    </div>
                  )
                )}
              </div>
            )}

            <ThermalReceiptContent
              paperWidthMm={receiptWidthMm}
              locale={locale}
              settings={sysSettings}
              sale={{
                invoiceNumber: invoiceModal.invoice_number,
                createdAt: invoiceModal.created_at,
                status: invoiceModal.status,
                deliveryStatus: invoiceModal.delivery_status,
                courierName: invoiceModal.courier_name,
                amountCollectedAt: invoiceModal.amount_collected_at,
                customerName: invoiceModal.customer_name_snapshot,
                customerPhone: invoiceModal.customer_phone_snapshot,
                customerAddress: invoiceModal.customer_address_snapshot,
                recipientFbName: invoiceModal.recipient_fb_name_snapshot,
                awbNumber:
                  (invoiceModal.active_waybill as CourierShipmentRecord | null)?.awbNumber ?? null,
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
                className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#087F75] hover:bg-[#06685F] text-white text-xs font-semibold cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{messages.phase5.printInvoice}</span>
              </button>
              <button
                type="button"
                onClick={() => setInvoiceModal(null)}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-[#E5E9ED] dark:border-slate-700 text-xs font-medium text-[#172B35] dark:text-slate-200 cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
            </div>
          </div>
        </div>
      )}

      <WaybillAttachModal
        isOpen={Boolean(waybillTargetSale)}
        sale={waybillTargetSale}
        couriers={couriers}
        feeRules={feeRules}
        initialShipment={
          invoiceModal?.active_waybill
            ? (invoiceModal.active_waybill as CourierShipmentRecord)
            : null
        }
        accessToken={accessToken}
        locale={locale}
        messages={messages}
        isAdmin={profile?.roleKey === 'admin'}
        canApproveVariance={canApproveVariance}
        onClose={() => setWaybillTargetSale(null)}
        onSaved={(shipment) => {
          setWaybillTargetSale(null);
          setInvoiceModal((prev) =>
            prev
              ? {
                  ...prev,
                  active_waybill: shipment,
                  no_waybill_yet: false,
                  delivery_status: shipment.saleDeliveryStatus ?? prev.delivery_status,
                }
              : prev,
          );
          setNotice(
            locale === 'km'
              ? `បានភ្ជាប់ប័ណ្ណដឹក ${shipment.awbNumber} រួចរាល់`
              : `Waybill ${shipment.awbNumber} saved`,
          );
        }}
      />
    </div>
  );
}
