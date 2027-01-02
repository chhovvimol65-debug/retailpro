import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Grid,
  History,
  List,
  Monitor,
  Moon,
  Package,
  PlayCircle,
  Printer,
  RefreshCw,
  ScanBarcode,
  ShoppingBag,
  ShoppingCart,
  SlidersHorizontal,
  Sun,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react';
import { Phase5SchemaNotice } from '@/src/components/common/Phase5SchemaNotice';
import { ThermalReceiptContent } from '@/src/components/common/ThermalReceiptContent';
import { useI18n } from '@/src/i18n';
import { apiFetch, subscribeNetworkRetryStatus } from '@/src/lib/api/client';
import { playPosScanSound, unlockPosAudio } from '@/src/lib/utils/posAudio';
import { isValidAwbForProviderPattern, normalizeAwbNumber } from '@/src/lib/utils/courierShipments';
import { formatMoney, roundKhr, roundUsd } from '@/src/lib/utils/currency';
import {
  derivePosCategories,
  extractScannableCodeFromQrPayload,
  getPrimaryProductImage,
  getProductStockSummary,
  hasNoWaybillYetBadge,
  hasProductStockAnomaly,
  looksLikeBarcodeInput,
  normalizePosCheckoutPayments,
  resolvePosScanMatch,
  type CartLineItem,
  type CartPaymentLine,
  type HeldCartRow,
  type PosCartTab,
  type PosScanMatchResult,
  type PosStockFilterMode,
  type SaleInvoiceRecord,
} from '@/src/lib/utils/posTerminal';
import { computePosTotals, validateRoleDiscountCap } from '@/src/lib/utils/sales';
import { useAuth } from '@/src/modules/auth/AuthContext';
import {
  PosCameraScannerModal,
  type PosCameraScanOutcome,
} from '@/src/modules/sales/PosCameraScannerModal';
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
  ThemeMode,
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
  standalone?: boolean;
  theme?: ThemeMode;
  onChangeTheme?: (theme: ThemeMode) => void;
  onExitStandalone?: () => void;
  onOpenSalesHistory?: () => void;
}

export function PosTerminalPanel({
  standalone = false,
  theme = 'system',
  onChangeTheme,
  onExitStandalone,
  onOpenSalesHistory,
}: PosTerminalPanelProps = {}) {
  const { locale, setLocale, messages } = useI18n();
  const { accessToken, profile, hasPermission, updatePreferences } = useAuth();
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
  const [stockFilter, setStockFilter] = useState<PosStockFilterMode>('ALL');
  const [recentSoldProductIds, setRecentSoldProductIds] = useState<string[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const raw = window.localStorage.getItem('retailpro:pos_quick_sell_product_ids');
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === 'string')
        : [];
    } catch {
      return [];
    }
  });
  const [searchTerm, setSearchTerm] = useState('');
  const [categorySearchTerm, setCategorySearchTerm] = useState('');
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogPageSize, setCatalogPageSize] = useState<number>(() => {
    if (typeof window === 'undefined') return 12;
    return 12;
  });
  const [customerSearchTerm, setCustomerSearchTerm] = useState('');
  const [scanInput, setScanInput] = useState('');
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const catalogScanInputRef = useRef<HTMLInputElement | null>(null);
  const scanInputLatestRef = useRef('');
  const recentAutoScanRef = useRef<{ code: string; handledAtMs: number } | null>(null);
  const [scanAlert, setScanAlert] = useState<{
    code: string;
    source: 'CATALOG' | 'CART' | 'CAMERA';
  } | null>(null);
  const [scanToast, setScanToast] = useState<{ name: string; sku: string; qty: number } | null>(null);
  const [cameraScannerOpen, setCameraScannerOpen] = useState(false);
  const bootstrapLoadedRef = useRef(false);
  const pendingAutoPrintRef = useRef(false);
  const lastAutoPrintedSaleIdRef = useRef<string | null>(null);

  const [carts, setCarts] = useState<PosCartTab[]>(() => [createEmptyCart(1, 'RETAIL')]);
  const [activeCartId, setActiveCartId] = useState<string>(() => carts[0]?.localId ?? '');
  const [mobileView, setMobileView] = useState<'CATALOG' | 'CART'>('CATALOG');
  const [networkRetrying, setNetworkRetrying] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false,
  );

  useEffect(() => {
    const updatePageSize = () => {
      // 12 fits 3-col mobile (4 rows), 4-col tablet/desktop (3 rows) cleanly without orphan gaps
      setCatalogPageSize(12);
    };
    window.addEventListener('resize', updatePageSize);
    return () => window.removeEventListener('resize', updatePageSize);
  }, []);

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
  const [failedPickerImages, setFailedPickerImages] = useState<Record<string, boolean>>({});
  const [showHeldModal, setShowHeldModal] = useState(false);
  const [showOpenSessionModal, setShowOpenSessionModal] = useState(false);
  const [showQuickCustomerModal, setShowQuickCustomerModal] = useState(false);
  const [quickCustCode, setQuickCustCode] = useState('');
  const [quickCustName, setQuickCustName] = useState('');
  const [quickCustPhone, setQuickCustPhone] = useState('');
  const [quickCustFbName, setQuickCustFbName] = useState('');
  const [quickCustAddress, setQuickCustAddress] = useState('');
  const [quickCustType, setQuickCustType] = useState<'RETAIL' | 'WHOLESALE'>('RETAIL');
  const [quickCustSaving, setQuickCustSaving] = useState(false);
  const [quickCustError, setQuickCustError] = useState<string | null>(null);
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
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const settingsMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showSettingsMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (settingsMenuRef.current && !settingsMenuRef.current.contains(e.target as Node)) {
        setShowSettingsMenu(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [showSettingsMenu]);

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
        discountType: it.discountType ?? 'NONE',
        discountValue: Number(it.discountValue) || 0,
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

    const resolvedImage =
      (typeof variant.imageUrl === 'string' && variant.imageUrl.trim()) ||
      getPrimaryProductImage(product) ||
      null;
    const resolvedCategory =
      (locale === 'km'
        ? product.categoryNameKm ?? product.categoryNameEn
        : product.categoryNameEn) ?? null;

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
            imageUrl: resolvedImage,
            barcode: product.barcode ?? variant.sku,
            categoryLabel: resolvedCategory,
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

  const dismissScanAlert = useCallback(() => {
    setScanAlert((prev) => {
      if (!prev) return null;
      setScanInput('');
      scanInputLatestRef.current = '';
      if (prev.source === 'CATALOG') {
        setSearchTerm('');
      }
      if (prev.source !== 'CAMERA' && typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          const targetInput =
            prev.source === 'CART' ? scanInputRef.current : catalogScanInputRef.current;
          targetInput?.focus();
          targetInput?.select();
        });
      }
      return null;
    });
  }, []);

  const applyScanMatchResult = (
    match: PosScanMatchResult,
    rawCode: string,
    options: { clearSearchOnMatch?: boolean; playSound?: boolean } = {},
  ): boolean => {
    const normalized = rawCode.trim().toLowerCase();
    if (match.kind === 'VARIANT_MATCH') {
      const existingItem = activeCart.items.find((it) => it.variantId === match.variant.id);
      const nextQty = (existingItem?.quantityPcs ?? 0) + 1;
      addVariantToCart(match.product, match.variant);
      if (options.playSound !== false) {
        playPosScanSound('SUCCESS', true);
      }
      recentAutoScanRef.current = { code: normalized, handledAtMs: Date.now() };
      setScanInput('');
      scanInputLatestRef.current = '';
      if (options.clearSearchOnMatch) {
        setSearchTerm('');
      }
      setScanAlert(null);
      setScanToast({
        name: locale === 'km' ? match.product.nameKm : match.product.nameEn,
        sku: match.variant.sku,
        qty: nextQty,
      });
      return true;
    }

    if (match.kind === 'PICK_VARIANT') {
      if (options.playSound !== false) {
        playPosScanSound('SUCCESS', true);
      }
      recentAutoScanRef.current = { code: normalized, handledAtMs: Date.now() };
      setScanInput('');
      scanInputLatestRef.current = '';
      if (options.clearSearchOnMatch) {
        setSearchTerm('');
      }
      setScanAlert(null);
      setPickerProduct(match.product);
      return true;
    }

    return false;
  };

  const tryImmediateLocalScan = (rawVal: string, clearSearchOnMatch: boolean): boolean => {
    const trimmed = rawVal.trim();
    if (!trimmed) return false;

    const primaryMatch = resolvePosScanMatch(products, trimmed);
    if (primaryMatch.kind !== 'NO_MATCH') {
      return applyScanMatchResult(primaryMatch, trimmed, { clearSearchOnMatch });
    }

    const bootstrapMatch = resolvePosScanMatch(bootstrapProducts, trimmed);
    if (bootstrapMatch.kind !== 'NO_MATCH') {
      return applyScanMatchResult(bootstrapMatch, trimmed, { clearSearchOnMatch });
    }

    return false;
  };

  const handleCartScanInputChange = (val: string) => {
    setScanInput(val);
    scanInputLatestRef.current = val;
    if (scanAlert) setScanAlert(null);
    tryImmediateLocalScan(val, false);
  };

  const handleCatalogScanInputChange = (val: string) => {
    setScanInput(val);
    scanInputLatestRef.current = val;
    if (scanAlert) setScanAlert(null);
    tryImmediateLocalScan(val, true);
  };

  const runScanMatch = async (
    rawInput: string,
    options: {
      clearSearchOnMatch?: boolean;
      skipErrorIfCatalogMatches?: boolean;
      source?: 'CATALOG' | 'CART';
    } = {},
  ) => {
    const rawCode = rawInput.trim();
    const code = rawCode.toLowerCase();
    if (!code) return;

    // Prevent hardware scanners that fire onChange + trailing Enter from adding twice
    if (
      recentAutoScanRef.current &&
      recentAutoScanRef.current.code === code &&
      Date.now() - recentAutoScanRef.current.handledAtMs < 500
    ) {
      return;
    }

    const clearSearch = Boolean(options.clearSearchOnMatch);

    if (tryImmediateLocalScan(rawCode, clearSearch)) {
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
        const remoteMatch = resolvePosScanMatch(res.products ?? [], rawCode);
        if (applyScanMatchResult(remoteMatch, rawCode, { clearSearchOnMatch: clearSearch })) {
          return;
        }
      } catch {
        // Fall through to centered not-found alert
      }
    }

    if (options.skipErrorIfCatalogMatches) {
      return;
    }

    playPosScanSound('WARN', true);
    setScanAlert({
      code: rawCode,
      source: options.source ?? 'CATALOG',
    });
  };

  const handleScanSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    unlockPosAudio();
    if (scanAlert) {
      dismissScanAlert();
      return;
    }
    await runScanMatch(scanInput, { clearSearchOnMatch: false, source: 'CART' });
  };

  const handleUnifiedCatalogScan = (query: string, trigger: 'SUBMIT' | 'BUTTON' = 'SUBMIT') => {
    unlockPosAudio();
    if (scanAlert) {
      dismissScanAlert();
      return;
    }
    const treatAsExplicitBarcode = trigger === 'BUTTON' || looksLikeBarcodeInput(query);
    void runScanMatch(query, {
      clearSearchOnMatch: true,
      skipErrorIfCatalogMatches: !treatAsExplicitBarcode && filteredProducts.length > 0,
      source: 'CATALOG',
    });
  };

  const handleCameraScanCode = async (rawDecodedText: string): Promise<PosCameraScanOutcome> => {
    const rawCode = extractScannableCodeFromQrPayload(rawDecodedText);
    if (!rawCode) return { status: 'IGNORED' };

    const handleMatch = (match: PosScanMatchResult): PosCameraScanOutcome | null => {
      if (match.kind === 'VARIANT_MATCH') {
        const existingItem = activeCart.items.find((it) => it.variantId === match.variant.id);
        const nextQty = (existingItem?.quantityPcs ?? 0) + 1;
        applyScanMatchResult(match, rawCode, { clearSearchOnMatch: false, playSound: false });
        return {
          status: 'ADDED',
          productName: locale === 'km' ? match.product.nameKm : match.product.nameEn,
          sku: match.variant.sku,
          qty: nextQty,
        };
      }
      if (match.kind === 'PICK_VARIANT') {
        applyScanMatchResult(match, rawCode, { clearSearchOnMatch: false, playSound: false });
        return {
          status: 'PICK_VARIANT',
          productName: locale === 'km' ? match.product.nameKm : match.product.nameEn,
        };
      }
      return null;
    };

    const primaryMatch = resolvePosScanMatch(products, rawCode);
    const primaryOutcome = handleMatch(primaryMatch);
    if (primaryOutcome) return primaryOutcome;

    const bootstrapMatch = resolvePosScanMatch(bootstrapProducts, rawCode);
    const bootstrapOutcome = handleMatch(bootstrapMatch);
    if (bootstrapOutcome) return bootstrapOutcome;

    if (accessToken) {
      try {
        const qs = new URLSearchParams({ page: '1', pageSize: '10', search: rawCode });
        if (activeWarehouseId) qs.set('warehouseId', activeWarehouseId);
        const res = await apiFetch<{ ok: true; products: ProductRecord[] }>(
          `/api/pos/products?${qs.toString()}`,
          { accessToken, locale },
        );
        const remoteMatch = resolvePosScanMatch(res.products ?? [], rawCode);
        const remoteOutcome = handleMatch(remoteMatch);
        if (remoteOutcome) return remoteOutcome;
      } catch {
        // Fall through to centered Khmer not-found alert
      }
    }

    return { status: 'NOT_FOUND', code: rawCode };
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
          ? 'មិនទាន់មានបញ្ជរគិតលុយសកម្មនៅឡើយទេ។ សូមបង្កើតបញ្ជរគិតលុយជាមុនសិន។'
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
            discountType: it.discountType ?? 'NONE',
            discountValue: Number(it.discountValue) || 0,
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
              discountType: raw.discountType ?? 'NONE',
              discountValue:
                raw.discountValue && Number(raw.discountValue) > 0
                  ? String(raw.discountValue)
                  : '',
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

  const handleCancelCart = () => {
    if (activeCart.items.length === 0) return;
    setError(null);
    const currentIdx = carts.findIndex((c) => c.localId === activeCart.localId);
    const fresh = createEmptyCart(Math.max(1, currentIdx + 1), prefs.defaultPriceType);
    setCarts((prev) => prev.map((c) => (c.localId === activeCart.localId ? fresh : c)));
    setActiveCartId(fresh.localId);
    setNotice(locale === 'km' ? 'បានបោះបង់ និងសម្អាតកន្ត្រក' : 'Cart cleared');
  };

  const handleOpenQuickCustomerModal = () => {
    setQuickCustCode(`CUS-${Date.now().toString().slice(-6)}`);
    setQuickCustName('');
    setQuickCustPhone('');
    setQuickCustFbName('');
    setQuickCustAddress('');
    setQuickCustType('RETAIL');
    setQuickCustError(null);
    setShowQuickCustomerModal(true);
  };

  const handleSaveQuickCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || quickCustSaving) return;
    const trimmedName = quickCustName.trim();
    const trimmedCode = quickCustCode.trim();
    if (!trimmedName || trimmedCode.length < 2) {
      setQuickCustError(
        locale === 'km'
          ? 'សូមបញ្ចូលកូដ និងឈ្មោះអតិថិជន។'
          : 'Please enter a customer code and name.',
      );
      return;
    }

    setQuickCustSaving(true);
    setQuickCustError(null);
    try {
      const res = await apiFetch<{
        ok: true;
        customer: {
          id: string;
          customer_code: string;
          customer_type: 'RETAIL' | 'WHOLESALE';
          name_en: string;
          name_km: string;
          phone: string | null;
          facebook_name?: string | null;
          email?: string | null;
          address_en?: string | null;
          address_km?: string | null;
          credit_limit_usd?: number | null;
          outstanding_balance_usd?: number | null;
          notes?: string | null;
          is_active?: boolean;
          created_at: string;
        };
      }>('/api/customers', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          customerCode: trimmedCode,
          customerType: quickCustType,
          nameEn: trimmedName,
          nameKm: trimmedName,
          phone: quickCustPhone.trim(),
          facebookName: quickCustFbName.trim(),
          addressEn: quickCustAddress.trim(),
          addressKm: quickCustAddress.trim(),
          creditLimitUsd: 0,
          isActive: true,
        },
      });

      const raw = res.customer;
      const creditLimit = Number(raw.credit_limit_usd ?? 0);
      const outstanding = Number(raw.outstanding_balance_usd ?? 0);
      const created: CustomerRecord = {
        id: raw.id,
        customerCode: raw.customer_code,
        customerType: raw.customer_type,
        nameEn: raw.name_en,
        nameKm: raw.name_km,
        phone: raw.phone ?? null,
        facebookName: raw.facebook_name ?? null,
        email: raw.email ?? null,
        addressEn: raw.address_en ?? null,
        addressKm: raw.address_km ?? null,
        creditLimitUsd: creditLimit,
        outstandingBalanceUsd: outstanding,
        availableCreditUsd: Math.max(0, roundUsd(creditLimit - outstanding)),
        notes: raw.notes ?? null,
        isActive: raw.is_active ?? true,
        createdAt: raw.created_at,
      };

      setCustomers((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
      setBootstrapCustomers((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
      updateActiveCart((cart) => ({
        ...cart,
        customerId: created.id,
        priceType:
          created.customerType === 'WHOLESALE' && myRoleLimit.allowWholesalePrice
            ? 'WHOLESALE'
            : cart.priceType,
        recipientName: locale === 'km' ? created.nameKm || created.nameEn : created.nameEn,
        recipientPhone: created.phone ?? '',
        recipientAddress:
          locale === 'km'
            ? created.addressKm || created.addressEn || ''
            : created.addressEn || '',
        recipientFbName: created.facebookName ?? '',
      }));
      setShowQuickCustomerModal(false);
      setNotice(
        locale === 'km'
          ? `បានបន្ថែមអតិថិជន ${created.nameKm} និងជ្រើសរើសរួចរាល់`
          : `Customer ${created.nameEn} added and selected`,
      );
    } catch (err) {
      setQuickCustError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setQuickCustSaving(false);
    }
  };

  const handleOpenPaymentModal = (armAutoPrint = false) => {
    if (activeCart.items.length === 0) return;
    setError(null);
    setNotice(null);

    if (cartTotals.discountUsd > 0 && (!canDiscount || !discountCapCheck.allowed)) {
      setError(messages.errors.DISCOUNT_LIMIT_EXCEEDED);
      return;
    }

    pendingAutoPrintRef.current = armAutoPrint;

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

  const handleCheckout = async (overridePayments?: CartPaymentLine[]) => {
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
            ? 'សូមបំពេញឈ្មោះអ្នកដឹកជញ្ជូន ឈ្មោះអ្នកទទួល និងលេខទូរស័ព្ទសម្រាប់ការទូទាត់ពេលដឹកដល់។'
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
              ? 'សូមជ្រើសក្រុមហ៊ុនដឹកជញ្ជូន និងបញ្ចូលលេខប័ណ្ណដឹកជញ្ជូនឱ្យបានត្រឹមត្រូវ។'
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
        payments: overridePayments ?? activeCart.payments,
        totalDueUsd: cartTotals.totalUsd,
        fxRateUsdToKhr: activeFx,
      });

      if (!normalized.ok) {
        setError(
          locale === 'km'
            ? 'ការទូទាត់តាមធនាគារ ឬកាត មិនអាចលើសពីចំនួនសរុបត្រូវបង់ទេ។'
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
            ? 'សូមបើក និងជ្រើសរើសវគ្គសាច់ប្រាក់របស់អ្នកមុននឹងទទួលប្រាក់សុទ្ធ។'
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
            discountType: it.discountType ?? 'NONE',
            discountValue: Number(it.discountValue) || 0,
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
                ? `បានបង្កើតវិក្កយបត្រទូទាត់ពេលដឹកដល់ ${invoiceNo} ដោយជោគជ័យ`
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

      const soldProductIds = Array.from(
        new Set(
          activeCart.items
            .map((line) => variantToProductId.get(line.variantId))
            .filter((pid): pid is string => Boolean(pid)),
        ),
      );
      if (soldProductIds.length > 0) {
        setRecentSoldProductIds((prev) => {
          const merged = [...soldProductIds, ...prev.filter((id) => !soldProductIds.includes(id))].slice(0, 8);
          try {
            window.localStorage.setItem(
              'retailpro:pos_quick_sell_product_ids',
              JSON.stringify(merged),
            );
          } catch {
            // Non-fatal storage error
          }
          return merged;
        });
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
          name:
            (locale === 'km' ? cat.nameKm || cat.nameEn : cat.nameEn || cat.nameKm) ||
            (locale === 'km' ? 'ផ្សេងៗ' : 'Other'),
          count: 0,
        });
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [bootstrapProducts, catalogCategories, locale]);

  const baseFilteredProducts = useMemo(() => {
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

  const stockCounts = useMemo(() => {
    let inStock = 0;
    let lowStock = 0;
    let outOrAnomaly = 0;
    for (const p of baseFilteredProducts) {
      const anomaly = hasProductStockAnomaly(p);
      const summary = getProductStockSummary(p);
      if (anomaly || summary.status === 'OUT_OF_STOCK') {
        outOrAnomaly += 1;
      } else if (summary.status === 'LOW_STOCK') {
        lowStock += 1;
      } else {
        inStock += 1;
      }
    }
    return {
      all: baseFilteredProducts.length,
      inStock,
      lowStock,
      outOrAnomaly,
    };
  }, [baseFilteredProducts]);

  const filteredProducts = useMemo(() => {
    if (stockFilter === 'ALL') return baseFilteredProducts;
    return baseFilteredProducts.filter((p) => {
      const anomaly = hasProductStockAnomaly(p);
      const summary = getProductStockSummary(p);
      if (stockFilter === 'OUT_OR_ANOMALY') {
        return anomaly || summary.status === 'OUT_OF_STOCK';
      }
      if (stockFilter === 'LOW_STOCK') {
        return !anomaly && summary.status === 'LOW_STOCK';
      }
      return !anomaly && summary.status === 'IN_STOCK';
    });
  }, [baseFilteredProducts, stockFilter]);

  useEffect(() => {
    setCatalogPage(1);
  }, [selectedCategoryId, searchTerm, categorySearchTerm, stockFilter]);

  const effectivePageSize = prefs.layoutMode === 'LIST' ? Math.max(catalogPageSize, 10) : catalogPageSize;
  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / effectivePageSize));
  const safeCatalogPage = Math.min(catalogPage, totalPages);
  const pagedProducts = useMemo(() => {
    const start = (safeCatalogPage - 1) * effectivePageSize;
    return filteredProducts.slice(start, start + effectivePageSize);
  }, [effectivePageSize, filteredProducts, safeCatalogPage]);

  const variantToProductId = useMemo(() => {
    const map = new Map<string, string>();
    for (const prod of bootstrapProducts) {
      for (const variant of prod.variants ?? []) {
        map.set(variant.id, prod.id);
      }
    }
    for (const prod of products) {
      for (const variant of prod.variants ?? []) {
        map.set(variant.id, prod.id);
      }
    }
    return map;
  }, [bootstrapProducts, products]);

  const cartQtyByProductId = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of activeCart.items) {
      const productId = variantToProductId.get(item.variantId);
      if (!productId) continue;
      map.set(productId, (map.get(productId) ?? 0) + item.quantityPcs);
    }
    return map;
  }, [activeCart.items, variantToProductId]);

  const quickSellProducts = useMemo(() => {
    const pool = bootstrapProducts.length > 0 ? bootstrapProducts : products;
    if (pool.length === 0) return [];
    const byId = new Map(pool.map((p) => [p.id, p]));
    const picked: ProductRecord[] = [];
    for (const pid of recentSoldProductIds) {
      const found = byId.get(pid);
      if (found && (found.variants ?? []).some((v) => v.isActive)) {
        picked.push(found);
      }
    }
    if (picked.length < 6) {
      const pickedSet = new Set(picked.map((p) => p.id));
      for (const p of pool) {
        if (picked.length >= 6) break;
        if (pickedSet.has(p.id)) continue;
        if (!(p.variants ?? []).some((v) => v.isActive)) continue;
        if (getProductStockSummary(p).totalAvailablePcs > 0) {
          picked.push(p);
          pickedSet.add(p.id);
        }
      }
    }
    return picked.slice(0, 6);
  }, [bootstrapProducts, products, recentSoldProductIds]);

  const handleDecrementProductInCart = useCallback(
    (productId: string) => {
      updateActiveCart((cart) => {
        let targetIdx = -1;
        for (let i = cart.items.length - 1; i >= 0; i -= 1) {
          const item = cart.items[i];
          if (item && variantToProductId.get(item.variantId) === productId) {
            targetIdx = i;
            break;
          }
        }
        if (targetIdx < 0) return cart;
        const targetItem = cart.items[targetIdx]!;
        if (targetItem.quantityPcs <= 1) {
          return {
            ...cart,
            items: cart.items.filter((_, idx) => idx !== targetIdx),
          };
        }
        return {
          ...cart,
          items: cart.items.map((it, idx) =>
            idx === targetIdx ? { ...it, quantityPcs: it.quantityPcs - 1 } : it,
          ),
        };
      });
    },
    [updateActiveCart, variantToProductId],
  );

  const openSessions = sessions.filter(
    (s) => s.status === 'OPEN' && (!profile?.id || s.openedBy === profile.id),
  );
  const activeCashSession =
    openSessions.find((s) => s.id === selectedCashSessionId) ?? null;
  const hasActiveCashSession = Boolean(activeCashSession);
  const activeItemCount = activeCart.items.reduce((sum, it) => sum + it.quantityPcs, 0);
  const [cartPulseSeq, setCartPulseSeq] = useState(0);
  const prevCartPulseRef = useRef<{
    cartId: string;
    itemCount: number;
    subtotalUsd: number;
    totalUsd: number;
  } | null>(null);

  useEffect(() => {
    const prev = prevCartPulseRef.current;
    if (!prev || prev.cartId !== activeCart.localId) {
      prevCartPulseRef.current = {
        cartId: activeCart.localId,
        itemCount: activeItemCount,
        subtotalUsd: cartTotals.subtotalUsd,
        totalUsd: cartTotals.totalUsd,
      };
      return;
    }
    if (
      prev.itemCount !== activeItemCount ||
      prev.subtotalUsd !== cartTotals.subtotalUsd ||
      prev.totalUsd !== cartTotals.totalUsd
    ) {
      prevCartPulseRef.current = {
        cartId: activeCart.localId,
        itemCount: activeItemCount,
        subtotalUsd: cartTotals.subtotalUsd,
        totalUsd: cartTotals.totalUsd,
      };
      setCartPulseSeq((seq) => seq + 1);
    }
  }, [activeCart.localId, activeItemCount, cartTotals.subtotalUsd, cartTotals.totalUsd]);

  const showMobileStickyBar =
    hasActiveCashSession &&
    mobileView === 'CATALOG' &&
    activeItemCount > 0 &&
    !showPaymentModal &&
    !invoiceModal &&
    !pickerProduct &&
    !showQuickCustomerModal &&
    !cameraScannerOpen;

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!invoiceModal || !pendingAutoPrintRef.current) return;
    if (lastAutoPrintedSaleIdRef.current === invoiceModal.id) return;
    lastAutoPrintedSaleIdRef.current = invoiceModal.id;
    pendingAutoPrintRef.current = false;
    const timer = window.setTimeout(() => {
      if (typeof window.print === 'function') {
        window.print();
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [invoiceModal]);

  useEffect(() => {
    if (!scanAlert) return;
    const timer = window.setTimeout(() => {
      dismissScanAlert();
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [dismissScanAlert, scanAlert]);

  useEffect(() => {
    if (!scanToast) return;
    const timer = window.setTimeout(() => {
      setScanToast(null);
    }, 3200);
    return () => window.clearTimeout(timer);
  }, [scanToast]);

  useEffect(() => {
    const trimmed = scanInput.trim();
    if (!trimmed || !accessToken || scanAlert || pickerProduct) return;
    if (!looksLikeBarcodeInput(trimmed)) return;
    if (searchTerm.trim() === trimmed && filteredProducts.length > 0) return;

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const qs = new URLSearchParams({ page: '1', pageSize: '10', search: trimmed });
          if (activeWarehouseId) qs.set('warehouseId', activeWarehouseId);
          const res = await apiFetch<{ ok: true; products: ProductRecord[] }>(
            `/api/pos/products?${qs.toString()}`,
            { accessToken, locale },
          );
          if (scanInputLatestRef.current.trim() !== trimmed) return;
          const remoteMatch = resolvePosScanMatch(res.products ?? [], trimmed);
          if (remoteMatch.kind !== 'NO_MATCH') {
            applyScanMatchResult(remoteMatch, trimmed, {
              clearSearchOnMatch: searchTerm.trim() === trimmed,
            });
          }
        } catch {
          // Silent during background typing; explicit Enter/Scan handles errors
        }
      })();
    }, 220);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanInput, searchTerm, accessToken, activeWarehouseId, filteredProducts.length, scanAlert, pickerProduct]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && scanAlert) {
        e.preventDefault();
        dismissScanAlert();
        return;
      }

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

      if (e.key === 'F8') {
        if (
          activeCart.items.length > 0 &&
          !showPaymentModal &&
          !invoiceModal &&
          !cameraScannerOpen &&
          !pickerProduct &&
          !scanAlert
        ) {
          e.preventDefault();
          handleOpenPaymentModal(false);
        }
        return;
      }

      if (e.key === 'Escape') {
        if (scanAlert) {
          dismissScanAlert();
        } else if (showSettingsMenu) {
          setShowSettingsMenu(false);
        } else if (pickerProduct) {
          setPickerProduct(null);
        } else if (cameraScannerOpen) {
          setCameraScannerOpen(false);
        } else if (showHeldModal) {
          setShowHeldModal(false);
        } else if (showQuickCustomerModal && !quickCustSaving) {
          setShowQuickCustomerModal(false);
        } else if (showOpenSessionModal && !openingSession) {
          setShowOpenSessionModal(false);
          setSessionModalError(null);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeCart.items.length,
    cameraScannerOpen,
    dismissScanAlert,
    invoiceModal,
    openingSession,
    pickerProduct,
    quickCustSaving,
    scanAlert,
    showHeldModal,
    showOpenSessionModal,
    showPaymentModal,
    showQuickCustomerModal,
    showSettingsMenu,
  ]);

  const handleSelectLocale = (nextLocale: 'km' | 'en') => {
    setLocale(nextLocale);
    if (profile) {
      void updatePreferences({ preferredLocale: nextLocale }).catch(() => undefined);
    }
  };

  const handleSelectTheme = (nextTheme: ThemeMode) => {
    onChangeTheme?.(nextTheme);
    if (profile) {
      void updatePreferences({ preferredTheme: nextTheme }).catch(() => undefined);
    }
  };

  const cashSessionControl = (
    <div className="hidden md:inline-flex items-center gap-1.5 pl-3 ml-1 border-l border-slate-200 dark:border-slate-800">
      <Wallet className="w-3.5 h-3.5 text-[#087F75] dark:text-teal-400 shrink-0" />
      <select
        value={selectedCashSessionId}
        onChange={(e) => setSelectedCashSessionId(e.target.value)}
        aria-label={locale === 'km' ? 'វគ្គសាច់ប្រាក់' : 'Cash Session'}
        className="h-9 max-w-[175px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#087F75]"
      >
        <option value="">
          {openSessions.length > 0
            ? locale === 'km'
              ? 'ជ្រើសវគ្គសាច់ប្រាក់...'
              : 'Select cash session...'
            : locale === 'km'
              ? 'គ្មានវគ្គសាច់ប្រាក់បើក'
              : 'No open session'}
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
        className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-[#087F75] dark:text-teal-400 hover:bg-teal-50/70 dark:hover:bg-teal-950/30 transition-colors cursor-pointer whitespace-nowrap"
      >
        {locale === 'km' ? 'បើកវគ្គ' : 'Open'}
      </button>
    </div>
  );

  const actionControls = (
    <div className="flex items-center gap-1.5 shrink-0">
      {/* Held Carts */}
      <button
        type="button"
        onClick={() => setShowHeldModal(true)}
        className="min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        <PlayCircle className="w-4 h-4 text-amber-500 shrink-0" />
        <span className="tabular-nums">
          {locale === 'km' ? 'ផ្អាក' : 'Held'} ({heldCarts.length})
        </span>
      </button>

      {/* Sales History */}
      {onOpenSalesHistory && (
        <button
          type="button"
          onClick={onOpenSalesHistory}
          className="min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <History className="w-4 h-4 text-slate-500 shrink-0" />
          <span className="hidden sm:inline">{messages.phase5.posHistoryBtn}</span>
        </button>
      )}

      {/* Refresh */}
      <button
        type="button"
        onClick={() => void loadData()}
        aria-label={messages.controls.refresh}
        title={messages.controls.refresh}
        className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-300 hover:text-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
      >
        <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
      </button>

      {/* Consolidated Display / Language / Theme Settings Popover */}
      <div className="relative" ref={settingsMenuRef}>
        <button
          type="button"
          onClick={() => setShowSettingsMenu((prev) => !prev)}
          aria-expanded={showSettingsMenu}
          aria-haspopup="true"
          aria-label={locale === 'km' ? 'ការកំណត់បង្ហាញ' : 'Display settings'}
          title={locale === 'km' ? 'ការកំណត់បង្ហាញ' : 'Display settings'}
          className={`min-h-[36px] min-w-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer shrink-0 ${
            showSettingsMenu
              ? 'border-[#087F75] bg-teal-50/70 dark:bg-teal-950/40 text-[#087F75] dark:text-teal-300'
              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4 shrink-0" />
          <span className="hidden md:inline">
            {locale === 'km' ? 'កំណត់' : 'Display'}
          </span>
        </button>

        {showSettingsMenu && (
          <div
            role="menu"
            className="absolute right-0 mt-2 w-60 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-lg p-3 space-y-3 z-50"
          >
            {/* View Layout */}
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                {locale === 'km' ? 'ទម្រង់បង្ហាញទំនិញ' : 'Product Layout'}
              </p>
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => void savePreferences({ layoutMode: 'GRID' })}
                  className={`min-h-[32px] inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    prefs.layoutMode === 'GRID'
                      ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                  }`}
                >
                  <Grid className="w-3.5 h-3.5" />
                  <span>{locale === 'km' ? 'ក្រឡា' : 'Grid'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void savePreferences({ layoutMode: 'LIST' })}
                  className={`min-h-[32px] inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    prefs.layoutMode === 'LIST'
                      ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  <span>{locale === 'km' ? 'បញ្ជី' : 'List'}</span>
                </button>
              </div>
            </div>

            {standalone && (
              <>
                {/* Language Switch */}
                <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {messages.controls.language}
                  </p>
                  <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => handleSelectLocale('km')}
                      className={`min-h-[32px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        locale === 'km'
                          ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                      }`}
                    >
                      ខ្មែរ
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelectLocale('en')}
                      className={`min-h-[32px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        locale === 'en'
                          ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                      }`}
                    >
                      English
                    </button>
                  </div>
                </div>

                {/* Theme Switch */}
                {onChangeTheme && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      {messages.controls.theme}
                    </p>
                    <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-slate-800">
                      <button
                        type="button"
                        onClick={() => handleSelectTheme('light')}
                        className={`min-h-[32px] inline-flex items-center justify-center gap-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                          theme === 'light'
                            ? 'bg-white dark:bg-slate-900 text-[#087F75] shadow-xs'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        <Sun className="w-3.5 h-3.5" />
                        <span>{messages.controls.light}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectTheme('dark')}
                        className={`min-h-[32px] inline-flex items-center justify-center gap-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                          theme === 'dark'
                            ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        <Moon className="w-3.5 h-3.5" />
                        <span>{messages.controls.dark}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectTheme('system')}
                        className={`min-h-[32px] inline-flex items-center justify-center gap-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                          theme === 'system'
                            ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        <Monitor className="w-3.5 h-3.5" />
                        <span>{messages.controls.system}</span>
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Back to Main App */}
      {standalone && onExitStandalone && (
        <button
          type="button"
          onClick={onExitStandalone}
          className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0F2936] hover:bg-[#163B4D] dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">
            {locale === 'km' ? 'ត្រឡប់ក្រោយ' : 'Back'}
          </span>
        </button>
      )}
    </div>
  );

  return (
    <div
      className={
        standalone
          ? `flex-1 min-h-0 flex flex-col ${showMobileStickyBar ? 'pb-16 lg:pb-0' : ''}`
          : showMobileStickyBar
            ? 'space-y-2.5 pb-20 lg:pb-0'
            : 'space-y-2.5'
      }
    >
      <div
        className={
          standalone
            ? `flex-1 min-h-0 flex flex-col ${invoiceModal ? 'no-print' : ''}`
            : invoiceModal
              ? 'space-y-2.5 no-print'
              : 'space-y-2.5'
        }
      >
        {standalone ? (
          /* Slim 56px Standalone POS Top Bar */
          <header className="shrink-0 min-h-[56px] lg:h-14 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 px-3 sm:px-5 py-2 lg:py-0 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-[#087F75] text-white inline-flex items-center justify-center shadow-xs shrink-0">
                <ShoppingBag className="w-4 h-4" />
              </div>
              <div className="flex items-baseline gap-2 min-w-0">
                <span className="text-sm sm:text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  {messages.app.name}
                </span>
                <span className="hidden sm:inline text-slate-300 dark:text-slate-700">/</span>
                <h1 className="text-xs sm:text-sm font-semibold text-[#087F75] dark:text-teal-400 truncate">
                  {messages.phase5.posTitle}
                </h1>
              </div>
              {cashSessionControl}
            </div>

            {actionControls}
          </header>
        ) : (
          /* Embedded POS Toolbar (Slim strip on mobile, single bar on desktop) */
          <div className="pb-2 border-b border-slate-200/80 dark:border-slate-800/80 lg:rounded-2xl lg:bg-white lg:dark:bg-slate-900 lg:border lg:border-slate-200/90 lg:dark:border-slate-800 lg:shadow-xs lg:px-4 lg:py-2 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="hidden lg:block text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
                {messages.phase5.posTitle}
              </h1>
              <span className="hidden xl:inline-block text-xs text-slate-500 dark:text-slate-400 truncate">
                · {messages.phase5.posSubtitle}
              </span>
              {activeCashSession && (
                <button
                  type="button"
                  onClick={() => {
                    setSessionModalError(null);
                    setShowOpenSessionModal(true);
                  }}
                  className="md:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-teal-50/80 dark:bg-teal-950/50 border border-teal-200/80 dark:border-teal-800 text-xs font-semibold text-[#087F75] dark:text-teal-300 cursor-pointer truncate max-w-[140px]"
                >
                  <Wallet className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate font-mono">{activeCashSession.registerCode}</span>
                </button>
              )}
              {cashSessionControl}
            </div>

            {actionControls}
          </div>
        )}

        <div
          className={
            standalone
              ? 'flex-1 min-h-0 w-full max-w-[1920px] mx-auto px-3 sm:px-5 py-3 flex flex-col gap-3 lg:overflow-hidden'
              : 'space-y-2.5'
          }
        >
          <Phase5SchemaNotice schemaReady={schemaReady} />

          {/* Mobile Segmented View Switcher: Products (ទំនិញ) vs Cart (កន្ត្រក) */}
          {hasActiveCashSession && (
            <div
              role="tablist"
              aria-label={locale === 'km' ? 'ប្តូរផ្ទាំងទំនិញ និងកន្ត្រក' : 'Mobile POS View Switcher'}
              className="lg:hidden grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-200/75 dark:bg-slate-800 shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mobileView === 'CATALOG'}
                onClick={() => setMobileView('CATALOG')}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  mobileView === 'CATALOG'
                    ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <Package className="w-4 h-4 shrink-0" />
                <span>{locale === 'km' ? 'ទំនិញ' : 'Products'}</span>
                <span className="tabular-nums opacity-75">· {filteredProducts.length}</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mobileView === 'CART'}
                onClick={() => setMobileView('CART')}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  mobileView === 'CART'
                    ? 'bg-[#087F75] text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <ShoppingCart className="w-4 h-4 shrink-0" />
                <span>{locale === 'km' ? 'កន្ត្រក' : 'Cart'}</span>
                <span
                  key={cartPulseSeq > 0 ? `mob-tab-badge-${cartPulseSeq}` : 'mob-tab-badge'}
                  className={`inline-block tabular-nums font-bold ${
                    mobileView === 'CART'
                      ? 'text-teal-100'
                      : activeItemCount > 0
                        ? 'text-[#087F75] dark:text-teal-300'
                        : 'opacity-70'
                  } ${cartPulseSeq > 0 ? 'animate-pos-badge-pulse' : ''}`}
                >
                  · {activeItemCount}
                </span>
              </button>
            </div>
          )}

          {(networkRetrying || browserOffline) && (
            <div className="shrink-0 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex items-center gap-2 text-xs text-amber-800 dark:text-amber-300">
              <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
              <span>{messages.phase5.networkLostRetrying}</span>
            </div>
          )}
          {error && !showPaymentModal && (
            <div className="shrink-0 px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 flex items-center justify-between gap-2 text-xs text-rose-600 dark:text-rose-300">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="truncate">{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                aria-label={locale === 'km' ? 'បិទសារកំហុស' : 'Dismiss error'}
                className="p-1 rounded-md hover:bg-rose-100 dark:hover:bg-rose-900/40 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {notice && (
            <div className="shrink-0 px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between gap-2 text-xs text-emerald-700 dark:text-emerald-300">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="truncate">{notice}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label={locale === 'km' ? 'បិទសារជូនដំណឹង' : 'Dismiss notice'}
                className="p-1 rounded-md hover:bg-emerald-100 dark:hover:bg-emerald-900/40 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {!bootstrapLoadedRef.current && loading ? (
            /* Initial POS Bootstrap Loading Skeleton */
            <div className="flex-1 min-h-[360px] flex items-center justify-center p-6">
              <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 p-6 space-y-4 animate-pulse">
                <div className="h-5 w-44 rounded-lg bg-slate-200 dark:bg-slate-800 mx-auto" />
                <div className="h-3.5 w-64 rounded bg-slate-100 dark:bg-slate-800 mx-auto" />
                <div className="h-11 rounded-xl bg-slate-100 dark:bg-slate-800" />
                <div className="grid grid-cols-2 gap-3">
                  <div className="h-11 rounded-xl bg-slate-100 dark:bg-slate-800" />
                  <div className="h-11 rounded-xl bg-slate-100 dark:bg-slate-800" />
                </div>
                <div className="h-11 rounded-xl bg-slate-200 dark:bg-slate-700" />
              </div>
            </div>
          ) : !hasActiveCashSession ? (
            /* Cash Session Start Gate: Open/Resume a Cash Session Before Selling */
            <div className="flex-1 min-h-[420px] flex items-center justify-center py-6 px-2">
              <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-xs p-6 sm:p-7 space-y-5">
                <div className="flex items-start gap-3.5">
                  <div className="w-11 h-11 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200/80 dark:border-teal-800 text-[#087F75] dark:text-teal-400 flex items-center justify-center shrink-0">
                    <Wallet className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100">
                      {locale === 'km'
                        ? 'សូមបើកវគ្គសាច់ប្រាក់ជាមុនសិន'
                        : 'Open Cash Session to Start Selling'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      {locale === 'km'
                        ? 'តម្រូវឱ្យបើក ឬជ្រើសរើសវគ្គសាច់ប្រាក់ដែលកំពុងបើកជាមុនសិន ទើបអាចចូលប្រើប្រាស់ផ្ទាំងបញ្ជរលក់ និងគិតលុយបាន។'
                        : 'Open a new cash register shift or resume an active shift below to unlock the POS selling workspace.'}
                    </p>
                  </div>
                </div>

                {openSessions.length > 0 && (
                  <div className="rounded-xl bg-teal-50/55 dark:bg-teal-950/25 border border-teal-200/80 dark:border-teal-900 p-3.5 space-y-2.5">
                    <p className="text-xs font-semibold text-[#087F75] dark:text-teal-300">
                      {locale === 'km'
                        ? 'វគ្គសាច់ប្រាក់ដែលកំពុងបើករបស់អ្នក'
                        : 'Your Active Open Sessions'}
                    </p>
                    <div className="space-y-2">
                      {openSessions.map((s) => (
                        <div
                          key={s.id}
                          className="flex items-center justify-between gap-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-bold font-mono text-slate-900 dark:text-slate-100 truncate">
                              {s.registerCode} · {s.sessionNumber}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {locale === 'km' ? 'បើកវេន' : 'Opened'}:{' '}
                              {formatMoney(s.openingUsd, 'USD')} ·{' '}
                              {formatMoney(s.openingKhr, 'KHR')}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCashSessionId(s.id);
                              setNotice(
                                locale === 'km'
                                  ? `បានចូលវគ្គសាច់ប្រាក់ ${s.sessionNumber}`
                                  : `Resumed cash session ${s.sessionNumber}`,
                              );
                            }}
                            className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                          >
                            {locale === 'km' ? 'បន្តលក់' : 'Resume Shift'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <form
                  onSubmit={(e) => void handleOpenCashSession(e)}
                  className="space-y-3.5 pt-2 border-t border-slate-100 dark:border-slate-800"
                >
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    {messages.phase5.newCashSession}
                  </p>

                  {sessionModalError && (
                    <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 flex items-center gap-2 text-xs text-rose-600 dark:text-rose-300">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{sessionModalError}</span>
                    </div>
                  )}

                  {registers.length === 0 ? (
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 space-y-2 text-xs text-amber-800 dark:text-amber-200">
                      <p>
                        {locale === 'km'
                          ? 'មិនទាន់មានបញ្ជរគិតលុយសកម្មនៅឡើយទេ។'
                          : 'No active cash registers found. A cash register is required first.'}
                      </p>
                      {hasPermission('settings.manage') ? (
                        <button
                          type="button"
                          disabled={creatingRegister}
                          onClick={() => void handleCreateDefaultRegister()}
                          className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-60 text-white font-semibold cursor-pointer"
                        >
                          {creatingRegister
                            ? messages.controls.checking
                            : locale === 'km'
                              ? 'បង្កើតបញ្ជរគិតលុយដើម'
                              : 'Create Default Register (REG-01)'}
                        </button>
                      ) : (
                        <p className="text-[11px] opacity-90">
                          {locale === 'km'
                            ? 'សូមស្នើសុំអ្នកគ្រប់គ្រងប្រព័ន្ធបង្កើតបញ្ជរគិតលុយជាមុនសិន។'
                            : 'Ask an Admin to create a cash register first.'}
                        </p>
                      )}
                    </div>
                  ) : (
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        {locale === 'km' ? 'បញ្ជរគិតលុយ' : 'Cash Register'}
                      </span>
                      <select
                        required
                        value={openRegId}
                        onChange={(e) => setOpenRegId(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#087F75]"
                      >
                        {registers.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.code} · {locale === 'km' ? r.nameKm : r.nameEn}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        {locale === 'km' ? 'សាច់ប្រាក់ដើមគ្រា (ដុល្លារ)' : 'Opening Cash (USD)'}
                      </span>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={openUsd}
                        onChange={(e) => setOpenUsd(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-[#087F75]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        {locale === 'km' ? 'សាច់ប្រាក់ដើមគ្រា (រៀល)' : 'Opening Cash (KHR)'}
                      </span>
                      <input
                        type="number"
                        min={0}
                        step="100"
                        value={openKhr}
                        onChange={(e) => setOpenKhr(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-[#087F75]"
                      />
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={openingSession || !openRegId}
                    className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-[#087F75] hover:bg-[#06685F] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    <Wallet className="w-4 h-4 shrink-0" />
                    <span>
                      {openingSession
                        ? messages.controls.checking
                        : locale === 'km'
                          ? 'បើកវគ្គសាច់ប្រាក់ និងចាប់ផ្តើមលក់'
                          : 'Open Cash Session & Start POS'}
                    </span>
                  </button>
                </form>
              </div>
            </div>
          ) : (
            /* Split-Pane POS Workspace (Left Cart Console | Right Compact Product Catalog) */
            <div
              className={
                standalone
                  ? 'grid grid-cols-1 lg:grid-cols-[minmax(385px,38%)_minmax(0,62%)] xl:grid-cols-[minmax(425px,36%)_minmax(0,64%)] gap-4 flex-1 min-h-0 items-stretch'
                  : 'grid grid-cols-1 lg:grid-cols-[minmax(380px,38%)_minmax(0,62%)] xl:grid-cols-[minmax(420px,36%)_minmax(0,64%)] gap-4 items-stretch'
              }
            >
              {/* Left Column (Desktop) / Active when Mobile View === 'CART' */}
              <aside
                className={`${mobileView === 'CART' ? 'block' : 'hidden lg:block'} ${
                  standalone ? 'lg:h-full lg:min-h-0' : 'lg:sticky lg:top-20 lg:h-[calc(100vh-6rem)]'
                } min-w-0`}
              >
                <PosCartPane
                  className="h-full"
                  locale={locale}
                  carts={carts}
                  activeCart={activeCart}
                  customers={customers}
                  selectedCustomer={selectedCustomer}
                  openSessions={openSessions}
                  selectedCashSessionId={selectedCashSessionId}
                  onSelectCashSession={setSelectedCashSessionId}
                  onOpenCashSessionModal={() => {
                    setSessionModalError(null);
                    setShowOpenSessionModal(true);
                  }}
                  allowWholesalePrice={myRoleLimit.allowWholesalePrice}
                  canDiscount={canDiscount}
                  maxDiscountPct={myRoleLimit.maxDiscountPct}
                  maxDiscountUsd={myRoleLimit.maxDiscountUsd}
                  discountCapAllowed={discountCapCheck.allowed}
                  discountCapErrorText={messages.errors.DISCOUNT_LIMIT_EXCEEDED}
                  fxRate={activeFx}
                  cartTotals={cartTotals}
                  scanInput={scanInput}
                  onScanInputChange={handleCartScanInputChange}
                  onScanSubmit={(e) => void handleScanSubmit(e)}
                  scanInputRef={scanInputRef}
                  onOpenCameraScanner={() => {
                    unlockPosAudio();
                    setCameraScannerOpen(true);
                  }}
                  holdCartLabel={locale === 'km' ? 'ផ្អាក' : 'Hold'}
                  payButtonLabel={locale === 'km' ? 'បង់លុយ' : 'Pay'}
                  submitting={submitting}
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
                  onCancelCart={handleCancelCart}
                  onOpenPaymentModal={() => handleOpenPaymentModal(false)}
                  onSearchCustomers={setCustomerSearchTerm}
                  onOpenQuickAddCustomer={handleOpenQuickCustomerModal}
                  mobileDockBottomClass={
                    standalone
                      ? 'bottom-0 pb-safe'
                      : 'bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))]'
                  }
                />
              </aside>

              {/* Right Column (Desktop) / Active when Mobile View === 'CATALOG' */}
              <section
                className={`${mobileView === 'CATALOG' ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'} ${
                  standalone
                    ? 'lg:h-full lg:min-h-0'
                    : 'lg:h-[calc(100vh-6rem)] lg:min-h-0'
                } min-w-0`}
              >
                <PosCatalogPane
                  locale={locale}
                  loading={loading}
                  layoutMode={prefs.layoutMode}
                  onChangeLayoutMode={(mode) => void savePreferences({ layoutMode: mode })}
                  priceType={activeCart.priceType}
                  fxRate={activeFx}
                  totalProductCount={Math.max(productTotal, bootstrapProducts.length)}
                  categories={categories}
                  selectedCategoryId={selectedCategoryId}
                  onSelectCategory={setSelectedCategoryId}
                  searchTerm={searchTerm}
                  onSearchChange={setSearchTerm}
                  categorySearchTerm={categorySearchTerm}
                  onCategorySearchChange={setCategorySearchTerm}
                  scanInput={scanInput}
                  onScanInputChange={handleCatalogScanInputChange}
                  onScanSubmit={(e) => void handleScanSubmit(e)}
                  onUnifiedScanSubmit={handleUnifiedCatalogScan}
                  onOpenCameraScanner={() => {
                    unlockPosAudio();
                    setCameraScannerOpen(true);
                  }}
                  catalogScanInputRef={catalogScanInputRef}
                  cartQtyByProductId={cartQtyByProductId}
                  stockFilter={stockFilter}
                  onStockFilterChange={setStockFilter}
                  stockCounts={stockCounts}
                  quickSellProducts={quickSellProducts}
                  onDecrementProduct={handleDecrementProductInCart}
                  pagedProducts={pagedProducts}
                  totalFilteredCount={filteredProducts.length}
                  currentPage={safeCatalogPage}
                  totalPages={totalPages}
                  onPageChange={setCatalogPage}
                  onAddVariant={addVariantToCart}
                  onOpenVariantPicker={setPickerProduct}
                  onClearFilters={() => {
                    setSelectedCategoryId('ALL');
                    setStockFilter('ALL');
                    setSearchTerm('');
                    setScanInput('');
                    scanInputLatestRef.current = '';
                    setCategorySearchTerm('');
                  }}
                  addToCartLabel={messages.phase5.addToCart}
                  selectOptionLabel={messages.phase5.selectOption}
                  mobileStickyBottomClass={
                    standalone
                      ? showMobileStickyBar
                        ? 'bottom-[calc(4rem+env(safe-area-inset-bottom,0px))]'
                        : 'bottom-0 pb-safe'
                      : showMobileStickyBar
                        ? 'bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px)+3.75rem)]'
                        : 'bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))]'
                  }
                  mobileContentPaddingClass={
                    showMobileStickyBar ? 'pb-32 lg:pb-0' : 'pb-14 lg:pb-0'
                  }
                />
              </section>
            </div>
          )}
        </div>

        {/* Mobile Sticky Thumb-Zone Checkout Bar (Sits cleanly above bottom nav) */}
        {showMobileStickyBar && (
          <div
            className={
              standalone
                ? 'lg:hidden fixed bottom-0 inset-x-0 z-40 min-h-[64px] pb-safe bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl text-slate-900 dark:text-slate-100 border-t border-slate-200/90 dark:border-slate-800 shadow-[0_-10px_28px_-6px_rgba(15,23,42,0.12)] dark:shadow-[0_-10px_28px_-6px_rgba(0,0,0,0.45)] px-3.5 py-2 flex items-center'
                : 'lg:hidden fixed inset-x-0 z-40 bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))] min-h-[60px] bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl text-slate-900 dark:text-slate-100 border-t border-slate-200/90 dark:border-slate-800 shadow-[0_-10px_28px_-6px_rgba(15,23,42,0.12)] dark:shadow-[0_-10px_28px_-6px_rgba(0,0,0,0.45)] px-3.5 py-1.5 flex items-center'
            }
          >
            <div className="max-w-2xl mx-auto w-full flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setMobileView('CART')}
                className="flex items-center gap-2.5 text-left min-w-0 min-h-[46px] cursor-pointer py-1 active:scale-[0.98] transition-transform"
              >
                <span
                  key={cartPulseSeq > 0 ? `sticky-icon-${cartPulseSeq}` : 'sticky-icon'}
                  className={`w-10 h-10 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200/80 dark:border-teal-800 inline-flex items-center justify-center text-[#087F75] dark:text-teal-400 shrink-0 ${
                    cartPulseSeq > 0 ? 'animate-pos-badge-pulse' : ''
                  }`}
                >
                  <ShoppingCart className="w-4 h-4" />
                </span>
                <div className="min-w-0 tabular-nums">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400 leading-tight truncate">
                    <span
                      key={cartPulseSeq > 0 ? `sticky-qty-${cartPulseSeq}` : 'sticky-qty'}
                      className={`inline-block font-semibold text-slate-700 dark:text-slate-200 ${
                        cartPulseSeq > 0 ? 'animate-pos-badge-pulse' : ''
                      }`}
                    >
                      {activeItemCount}
                    </span>{' '}
                    {locale === 'km' ? 'មុខ · មើលកន្ត្រក' : 'items · View Cart'}
                  </p>
                  <p
                    key={cartPulseSeq > 0 ? `sticky-total-${cartPulseSeq}` : 'sticky-total'}
                    className={`inline-block text-[15px] font-extrabold text-[#087F75] dark:text-teal-400 leading-tight truncate mt-0.5 origin-left ${
                      cartPulseSeq > 0 ? 'animate-pos-total-pulse' : ''
                    }`}
                  >
                    {formatMoney(cartTotals.totalUsd, 'USD')}
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 ml-1.5">
                      · {formatMoney(cartTotals.totalKhr, 'KHR')}
                    </span>
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleOpenPaymentModal(false)}
                className="min-h-[46px] px-4 py-2 rounded-2xl bg-gradient-to-r from-[#087F75] to-[#0A9387] hover:from-[#06685F] hover:to-[#087F75] text-white text-sm font-bold inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer transition-all duration-150 active:scale-[0.97] shadow-[0_6px_16px_-4px_rgba(8,127,117,0.45)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087F75] focus-visible:ring-offset-2"
              >
                <CreditCard className="w-4 h-4 shrink-0" />
                <span>{locale === 'km' ? 'បង់លុយ' : 'Pay'}</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0 opacity-85" />
              </button>
            </div>
          </div>
        )}

        {/* Quick Add Customer Modal */}
        {showQuickCustomerModal && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={locale === 'km' ? 'បន្ថែមអតិថិជនរហ័ស' : 'Quick Add Customer'}
            className="fixed inset-0 z-50 bg-slate-950/55 flex items-end sm:items-center justify-center p-0 sm:p-4"
          >
            <form
              onSubmit={(e) => void handleSaveQuickCustomer(e)}
              className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-[#E5E9ED] dark:border-slate-800 p-5 space-y-3.5"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <UserPlus className="w-4 h-4 text-[#087F75] dark:text-teal-400" />
                  <h3 className="text-base font-bold text-[#172B35] dark:text-slate-100">
                    {locale === 'km' ? 'បន្ថែមអតិថិជនថ្មី' : 'Quick Add Customer'}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowQuickCustomerModal(false)}
                  aria-label={locale === 'km' ? 'បិទផ្ទាំងបន្ថែមអតិថិជន' : 'Close quick add customer'}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#172B35] hover:bg-[#F7F9FA] dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {quickCustError && (
                <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-[#DC2626] dark:text-red-300">
                  {quickCustError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[#172B35] dark:text-slate-200">
                    {locale === 'km' ? 'កូដអតិថិជន *' : 'Customer Code *'}
                  </span>
                  <input
                    required
                    value={quickCustCode}
                    onChange={(e) => setQuickCustCode(e.target.value)}
                    className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[#172B35] dark:text-slate-200">
                    {locale === 'km' ? 'ប្រភេទ' : 'Type'}
                  </span>
                  <select
                    value={quickCustType}
                    onChange={(e) =>
                      setQuickCustType(e.target.value as 'RETAIL' | 'WHOLESALE')
                    }
                    className="w-full min-h-[40px] px-2.5 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="RETAIL">{locale === 'km' ? 'លក់រាយ' : 'Retail'}</option>
                    <option value="WHOLESALE">{locale === 'km' ? 'លក់ដុំ' : 'Wholesale'}</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-[#172B35] dark:text-slate-200">
                  {locale === 'km' ? 'ឈ្មោះអតិថិជន *' : 'Customer Name *'}
                </span>
                <input
                  required
                  value={quickCustName}
                  onChange={(e) => setQuickCustName(e.target.value)}
                  placeholder={locale === 'km' ? 'បញ្ចូលឈ្មោះ...' : 'Enter name...'}
                  className="w-full min-h-[42px] px-3 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs sm:text-sm"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[#172B35] dark:text-slate-200">
                    {locale === 'km' ? 'លេខទូរស័ព្ទ' : 'Phone'}
                  </span>
                  <input
                    type="tel"
                    value={quickCustPhone}
                    onChange={(e) => setQuickCustPhone(e.target.value)}
                    placeholder="012 345 678"
                    className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[#172B35] dark:text-slate-200">
                    {messages.phase5.recipientFbNameLabel}
                  </span>
                  <input
                    value={quickCustFbName}
                    onChange={(e) => setQuickCustFbName(e.target.value)}
                    placeholder={locale === 'km' ? 'ឈ្មោះគណនីហ្វេសប៊ុក...' : 'Facebook name...'}
                    className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-[#172B35] dark:text-slate-200">
                  {locale === 'km' ? 'ទីតាំង / អាសយដ្ឋាន' : 'Address'}
                </span>
                <input
                  value={quickCustAddress}
                  onChange={(e) => setQuickCustAddress(e.target.value)}
                  placeholder={locale === 'km' ? 'ផ្ទះលេខ ផ្លូវ ខេត្ត/ក្រុង...' : 'Street / Province...'}
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowQuickCustomerModal(false)}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-[#E5E9ED] dark:border-slate-700 text-xs font-medium text-[#172B35] dark:text-slate-200 cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  disabled={quickCustSaving}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-[#087F75] hover:bg-[#06685F] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                >
                  {quickCustSaving
                    ? messages.controls.checking
                    : locale === 'km'
                      ? 'រក្សាទុក និងជ្រើសរើស'
                      : 'Save & Select'}
                </button>
              </div>
            </form>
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
            pendingAutoPrintRef.current = false;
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

        {/* Live Split-Screen Camera Barcode & QR Scanner Overlay (Mobile + Desktop) */}
        <PosCameraScannerModal
          open={cameraScannerOpen}
          locale={locale}
          paused={Boolean(pickerProduct || scanAlert || showPaymentModal)}
          storeName={
            (locale === 'km'
              ? sysSettings?.storeNameKm?.trim() || sysSettings?.storeNameEn?.trim()
              : sysSettings?.storeNameEn?.trim() || sysSettings?.storeNameKm?.trim()) ||
            (locale === 'km' ? 'ហាងលក់ទំនិញ RetailPro' : 'RetailPro Store')
          }
          accessToken={accessToken}
          warehouseId={activeWarehouseId}
          activeCart={activeCart}
          cartTotals={cartTotals}
          catalogProducts={products.length > 0 ? products : bootstrapProducts}
          canDiscount={canDiscount}
          submitting={submitting}
          onClose={() => setCameraScannerOpen(false)}
          onUpdateCart={updateActiveCart}
          onAddVariant={addVariantToCart}
          onOpenVariantPicker={setPickerProduct}
          onHoldCart={handleHoldCart}
          onOpenCheckout={() => {
            setCameraScannerOpen(false);
            handleOpenPaymentModal(false);
          }}
          onSwitchToManualInput={() => {
            window.requestAnimationFrame(() => {
              const target =
                mobileView === 'CART' ? scanInputRef.current : catalogScanInputRef.current;
              target?.focus();
              target?.select();
            });
          }}
          onCodeScanned={handleCameraScanCode}
        />

        {/* Variant Picker Modal */}
        {pickerProduct && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[65] bg-slate-950/55 flex items-center justify-center p-4"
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
                  aria-label={locale === 'km' ? 'បិទផ្ទាំងជ្រើសរើសជម្រើស' : 'Close variant picker'}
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
                    const variantThumb = (v.imageUrl || pickerProduct.imageUrl || '').trim();
                    const imgKey = `${v.id}:${variantThumb}`;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => {
                          addVariantToCart(pickerProduct, v);
                          setPickerProduct(null);
                        }}
                        className="w-full min-h-[52px] flex items-center justify-between gap-3 px-3 py-2 rounded-xl border border-[#E5E9ED] dark:border-slate-700 hover:border-[#087F75] hover:bg-[#087F75]/5 dark:hover:bg-teal-950/30 text-xs cursor-pointer transition-colors"
                      >
                        <span className="inline-flex items-center gap-2.5 min-w-0 font-medium text-[#172B35] dark:text-slate-100">
                          {variantThumb && !failedPickerImages[imgKey] ? (
                            <img
                              src={variantThumb}
                              alt={v.sku}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setFailedPickerImages((prev) => ({ ...prev, [imgKey]: true }))
                              }
                              className="w-11 h-11 rounded-lg object-contain p-0.5 border border-[#E5E9ED] dark:border-slate-700 shrink-0 bg-white dark:bg-slate-900"
                            />
                          ) : (
                            <span className="w-11 h-11 rounded-lg bg-[#F7F9FA] dark:bg-slate-800 border border-[#E5E9ED] dark:border-slate-700 flex items-center justify-center shrink-0">
                              <ShoppingBag className="w-4 h-4 text-[#94A3B8]" />
                            </span>
                          )}
                          <span className="min-w-0 text-left">
                            <span className="flex items-center gap-1.5">
                              {v.colorHex && (
                                <span
                                  className="w-3 h-3 rounded-full border border-[#E5E9ED] shrink-0"
                                  style={{ backgroundColor: v.colorHex }}
                                />
                              )}
                              <span className="font-mono font-semibold truncate">{v.sku}</span>
                            </span>
                            <span className="block text-[11px] text-[#64748B] dark:text-slate-400">
                              {locale === 'km' ? v.colorNameKm : v.colorNameEn} · {v.sizeCode ?? ''}
                            </span>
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
                  {locale === 'km' ? 'កន្ត្រកដែលបានផ្អាក' : 'Held Carts'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowHeldModal(false)}
                  aria-label={locale === 'km' ? 'បិទផ្ទាំងកន្ត្រកដែលបានផ្អាក' : 'Close held carts'}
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
                        {locale === 'km'
                          ? h.cart_label.replace(/^Cart #(\d+)$/i, 'កន្ត្រក #$1')
                          : h.cart_label}
                      </p>
                      <p className="text-[#64748B] dark:text-slate-400">
                        {h.customers
                          ? locale === 'km'
                            ? h.customers.name_km
                            : h.customers.name_en
                          : locale === 'km'
                            ? 'អតិថិជនទូទៅ'
                            : 'Walk-in'}{' '}
                        · {(h.items ?? []).length}{' '}
                        {locale === 'km' ? 'មុខទំនិញ' : 'lines'} ·{' '}
                        {locale === 'km'
                          ? h.price_type === 'WHOLESALE'
                            ? 'លក់ដុំ'
                            : 'លក់រាយ'
                          : h.price_type}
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
                  aria-label={locale === 'km' ? 'បិទផ្ទាំងបើកវគ្គសាច់ប្រាក់' : 'Close session modal'}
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
                      ? 'មិនទាន់មានបញ្ជរគិតលុយសកម្មនៅក្នុងប្រព័ន្ធទេ ដូច្នេះមិនអាចបើកវគ្គសាច់ប្រាក់សម្រាប់ការបង់ជាសាច់ប្រាក់បានទេ។'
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
                          ? 'បង្កើតបញ្ជរគិតលុយដើម'
                          : 'Create Default Register (REG-01)'}
                    </button>
                  ) : (
                    <p className="text-[11px] opacity-90">
                      {locale === 'km'
                        ? 'សូមស្នើសុំអ្នកគ្រប់គ្រងប្រព័ន្ធបង្កើតបញ្ជរគិតលុយជាមុនសិន។'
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
                    {locale === 'km' ? 'សាច់ប្រាក់ដើមគ្រា (ដុល្លារ)' : 'Opening USD'}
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
                    {locale === 'km' ? 'សាច់ប្រាក់ដើមគ្រា (រៀល)' : 'Opening KHR'}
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
                aria-label={locale === 'km' ? 'បិទវិក្កយបត្រ' : 'Close receipt'}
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
                          {locale === 'km' ? 'លេខប័ណ្ណដឹក៖' : 'AWB:'}{' '}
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

      {/* Non-Blocking Scan Confirmation Message Alert */}
      {scanToast && !scanAlert && !cameraScannerOpen && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 bottom-28 lg:bottom-6 z-50 flex justify-center px-4"
        >
          <div className="inline-flex items-center gap-2.5 px-4 py-3 rounded-xl bg-emerald-950/95 dark:bg-emerald-950 text-white border border-emerald-500/60 shadow-xl text-xs sm:text-sm font-semibold max-w-md">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <p className="font-bold text-emerald-100 leading-tight">
                {locale === 'km'
                  ? 'ទំនិញបានដាក់ចូលកន្ត្រក់រួចរាល់'
                  : 'Item added to cart'}
              </p>
              <p className="text-xs text-white/90 truncate">
                {scanToast.name}{' '}
                <span className="font-mono text-emerald-300 tabular-nums">×{scanToast.qty}</span>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Centered Khmer Not-Found / Invalid Barcode Alert Modal (3s Auto-Dismiss) */}
      {scanAlert && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-live="assertive"
          onClick={(e) => {
            if (e.target === e.currentTarget) dismissScanAlert();
          }}
          className="fixed inset-0 z-[70] bg-slate-950/45 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/70 shadow-2xl p-6 text-center space-y-4">
            <div className="w-14 h-14 mx-auto rounded-full bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900/60 flex items-center justify-center text-[#DC2626] dark:text-red-400">
              <AlertCircle className="w-7 h-7" />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-base sm:text-lg font-bold text-[#172B35] dark:text-slate-100 leading-snug">
                {locale === 'km'
                  ? 'ទំនិញរកមិនឃើញ ឬបារកូដមិនត្រឹមត្រូវ'
                  : 'Product Not Found or Invalid Barcode'}
              </h3>
              <p className="text-xs sm:text-sm text-[#64748B] dark:text-slate-400">
                {locale === 'km' ? 'កូដដែលបានបញ្ចូល៖ ' : 'Entered code: '}
                <span className="font-mono font-semibold text-[#172B35] dark:text-slate-200 break-all">
                  {scanAlert.code}
                </span>
              </p>
            </div>
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={dismissScanAlert}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#DC2626] hover:bg-red-700 text-white text-sm font-semibold cursor-pointer transition-colors"
              >
                {locale === 'km' ? 'យល់ព្រម' : 'OK'}
              </button>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                {locale === 'km'
                  ? 'ផ្ទាំងនេះនឹងបិទស្វ័យប្រវត្តិក្នុង ៣ វិនាទី'
                  : 'Closes automatically in 3 seconds'}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
