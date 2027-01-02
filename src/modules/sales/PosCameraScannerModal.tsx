import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookmarkCheck,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Flashlight,
  FlashlightOff,
  ImageUp,
  Keyboard,
  Minus,
  Package,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  Store,
  SwitchCamera,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { apiFetch } from '@/src/lib/api/client';
import { useCameraBarcodeScanner } from '@/src/lib/hooks/useCameraBarcodeScanner';
import {
  decodeBarcodeFromFile,
  isLikelyBarcodeNoise,
  type CameraScannerErrorKind,
} from '@/src/lib/utils/barcodeScanner';
import { formatMoney } from '@/src/lib/utils/currency';
import { playPosScanSound, unlockPosAudio } from '@/src/lib/utils/posAudio';
import {
  extractScannableCodeFromQrPayload,
  getPrimaryProductImage,
  getProductInitials,
  resolvePosScanMatch,
  type CartLineItem,
  type PosCartTab,
} from '@/src/lib/utils/posTerminal';
import type { PosCheckoutCalculation } from '@/src/lib/utils/sales';
import type {
  Locale,
  PosDiscountType,
  ProductRecord,
  ProductVariantRecord,
} from '@/src/types/domain';

export type PosCameraScanOutcome =
  | { status: 'ADDED'; productName: string; sku: string; qty: number }
  | { status: 'PICK_VARIANT'; productName: string }
  | { status: 'NOT_FOUND'; code: string }
  | { status: 'IGNORED' };

interface PosCameraScannerModalProps {
  open: boolean;
  locale: Locale;
  paused?: boolean;
  storeName: string;
  accessToken: string | null;
  warehouseId: string;
  activeCart: PosCartTab;
  cartTotals: PosCheckoutCalculation;
  catalogProducts: ProductRecord[];
  canDiscount: boolean;
  submitting?: boolean;
  onClose: () => void;
  onUpdateCart: (updater: (cart: PosCartTab) => PosCartTab) => void;
  onAddVariant: (product: ProductRecord, variant: ProductVariantRecord) => void;
  onOpenVariantPicker: (product: ProductRecord) => void;
  onHoldCart: () => Promise<void>;
  onOpenCheckout: () => void;
  onSwitchToManualInput: () => void;
  onCodeScanned: (code: string) => Promise<PosCameraScanOutcome>;
}

const SAME_CODE_COOLDOWN_MS = 1800;
const UNKNOWN_CODE_COOLDOWN_MS = 3000;
const UNKNOWN_CONSENSUS_WINDOW_MS = 900;

function getCameraErrorMessage(kind: CameraScannerErrorKind | null, locale: Locale): string {
  switch (kind) {
    case 'INSECURE_CONTEXT':
      return locale === 'km'
        ? 'កាមេរ៉ាតម្រូវឱ្យបើកតាម HTTPS ឬ localhost ទើបអាចដំណើរការបាន។'
        : 'Camera access requires a secure HTTPS or localhost connection.';
    case 'UNSUPPORTED':
      return locale === 'km'
        ? 'កម្មវិធីរុករកនេះមិនគាំទ្រការបើកកាមេរ៉ាផ្ទាល់ទេ។ សូមប្រើស្កេនរូបថត ឬស្វែងរកទំនិញ។'
        : 'Live camera is not supported in this browser. Use photo scan or product search.';
    case 'PERMISSION_DENIED':
      return locale === 'km'
        ? 'សិទ្ធិប្រើកាមេរ៉ាត្រូវបានបដិសេធ។ សូមអនុញ្ញាតក្នុង Browser ឬប្រើស្វែងរកទំនិញ។'
        : 'Camera permission was denied. Allow access in browser settings or search products below.';
    case 'NOT_FOUND':
      return locale === 'km'
        ? 'រកមិនឃើញកាមេរ៉ានៅលើឧបករណ៍នេះទេ។ សូមស្វែងរកទំនិញ ឬវាយកូដដោយដៃ។'
        : 'No camera detected. Search products below or enter the barcode manually.';
    case 'IN_USE':
      return locale === 'km'
        ? 'កាមេរ៉ាកំពុងជាប់ប្រើដោយកម្មវិធីផ្សេងទៀត។ សូមបិទរួចសាកល្បងម្តងទៀត។'
        : 'Camera is in use by another app. Close it and tap retry.';
    default:
      return locale === 'km'
        ? 'មិនអាចបើកកាមេរ៉ាផ្ទាល់បានទេ។ សូមសាកល្បងម្តងទៀត ឬប្រើស្កេនរូបថត។'
        : 'Unable to start live camera. Retry or scan from a photo instead.';
  }
}

export function PosCameraScannerModal({
  open,
  locale,
  paused = false,
  storeName,
  accessToken,
  warehouseId,
  activeCart,
  cartTotals,
  catalogProducts,
  canDiscount,
  submitting = false,
  onClose,
  onUpdateCart,
  onAddVariant,
  onOpenVariantPicker,
  onHoldCart,
  onOpenCheckout,
  onSwitchToManualInput,
  onCodeScanned,
}: PosCameraScannerModalProps) {
  const [scanMode, setScanMode] = useState<'CONTINUOUS' | 'SINGLE'>('CONTINUOUS');
  const [sheetMode, setSheetMode] = useState<'SPLIT' | 'EXPANDED'>('SPLIT');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [holdingCart, setHoldingCart] = useState(false);
  const [holdSuccessNotice, setHoldSuccessNotice] = useState(false);
  const [sessionScanCount, setSessionScanCount] = useState(0);
  const [notFoundCode, setNotFoundCode] = useState<string | null>(null);
  const [lastFeedback, setLastFeedback] = useState<{
    id: number;
    kind: 'ADDED' | 'PICK_VARIANT' | 'INFO';
    title: string;
    subtitle?: string;
  } | null>(null);

  // Quick search & add inside bottom sheet
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [quickSearchTerm, setQuickSearchTerm] = useState('');
  const [remoteSearchResults, setRemoteSearchResults] = useState<ProductRecord[]>([]);
  const [remoteSearching, setRemoteSearching] = useState(false);
  const quickSearchInputRef = useRef<HTMLInputElement | null>(null);

  // Inline line price/discount editor
  const [editingVariantId, setEditingVariantId] = useState<string | null>(null);
  const [editMode, setEditMode] = useState<'TARGET_PRICE' | 'DISCOUNT_PCT' | 'DISCOUNT_USD'>(
    'TARGET_PRICE',
  );
  const [editValue, setEditValue] = useState('');

  // Track broken thumbnails per product/variant cleanly
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const pausedRef = useRef(paused);
  const scanModeRef = useRef(scanMode);
  const soundEnabledRef = useRef(soundEnabled);
  const catalogProductsRef = useRef(catalogProducts);
  const lookupInFlightRef = useRef(false);
  const lastSuccessRef = useRef<{ code: string; atMs: number } | null>(null);
  const lastNotFoundRef = useRef<{ code: string; atMs: number } | null>(null);
  const pendingUnknownRef = useRef<{ code: string; count: number; firstAtMs: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onCodeScannedRef = useRef(onCodeScanned);
  const onCloseRef = useRef(onClose);

  pausedRef.current = paused || sheetMode === 'EXPANDED';
  scanModeRef.current = scanMode;
  soundEnabledRef.current = soundEnabled;
  catalogProductsRef.current = catalogProducts;
  onCodeScannedRef.current = onCodeScanned;
  onCloseRef.current = onClose;

  // Map variantId -> product & variant metadata so resumed/older cart items also show thumbnails & barcodes
  const variantMetaMap = useMemo(() => {
    const map = new Map<
      string,
      { imageUrl: string | null; barcode: string | null; categoryLabel: string | null }
    >();
    for (const p of catalogProducts) {
      const pImg = getPrimaryProductImage(p);
      const cat =
        (locale === 'km' ? p.categoryNameKm ?? p.categoryNameEn : p.categoryNameEn) ?? null;
      for (const v of p.variants ?? []) {
        map.set(v.id, {
          imageUrl: (typeof v.imageUrl === 'string' && v.imageUrl.trim()) || pImg,
          barcode: p.barcode ?? v.sku,
          categoryLabel: cat,
        });
      }
    }
    return map;
  }, [catalogProducts, locale]);

  const totalQtyInCart = useMemo(
    () => activeCart.items.reduce((sum, it) => sum + Math.max(0, Number(it.quantityPcs) || 0), 0),
    [activeCart.items],
  );

  const processDecodedText = useCallback(
    async (rawText: string, options: { fromPhoto?: boolean } = {}) => {
      if (pausedRef.current || lookupInFlightRef.current) return;
      const code = extractScannableCodeFromQrPayload(rawText);
      if (!code || isLikelyBarcodeNoise(code)) return;

      const normalized = code.toLowerCase();
      const now = Date.now();

      if (
        !options.fromPhoto &&
        lastSuccessRef.current &&
        lastSuccessRef.current.code === normalized &&
        now - lastSuccessRef.current.atMs < SAME_CODE_COOLDOWN_MS
      ) {
        return;
      }

      if (
        !options.fromPhoto &&
        lastNotFoundRef.current &&
        lastNotFoundRef.current.code === normalized &&
        now - lastNotFoundRef.current.atMs < UNKNOWN_CODE_COOLDOWN_MS
      ) {
        return;
      }

      // In live continuous camera mode, match known local catalog items immediately on Frame 1,
      // but require 2 consistent frame detections within 900ms for unknown strings so single-frame
      // 1D bar-edge artifacts never trigger false API calls or "Not Found" warning beeps.
      if (!options.fromPhoto && scanModeRef.current === 'CONTINUOUS') {
        const localMatch = resolvePosScanMatch(catalogProductsRef.current, code);
        if (localMatch.kind === 'NO_MATCH') {
          const pending = pendingUnknownRef.current;
          if (
            !pending ||
            pending.code !== normalized ||
            now - pending.firstAtMs > UNKNOWN_CONSENSUS_WINDOW_MS
          ) {
            pendingUnknownRef.current = { code: normalized, count: 1, firstAtMs: now };
            return;
          }
        }
      }

      pendingUnknownRef.current = null;
      lookupInFlightRef.current = true;
      setLookupBusy(true);
      setNotFoundCode(null);

      try {
        const outcome = await onCodeScannedRef.current(code);
        if (outcome.status === 'ADDED') {
          lastSuccessRef.current = { code: normalized, atMs: Date.now() };
          playPosScanSound('SUCCESS', soundEnabledRef.current);
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(40);
          }
          setSessionScanCount((prev) => prev + 1);
          setLastFeedback({
            id: now,
            kind: 'ADDED',
            title: outcome.productName,
            subtitle: `${outcome.sku} · ×${outcome.qty}`,
          });
          if (scanModeRef.current === 'SINGLE') {
            onCloseRef.current();
          }
        } else if (outcome.status === 'PICK_VARIANT') {
          lastSuccessRef.current = { code: normalized, atMs: Date.now() };
          playPosScanSound('SUCCESS', soundEnabledRef.current);
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(35);
          }
          setLastFeedback({
            id: now,
            kind: 'PICK_VARIANT',
            title: outcome.productName,
            subtitle: locale === 'km' ? 'សូមជ្រើសរើសពណ៌ ឬទំហំ' : 'Select variant option',
          });
        } else if (outcome.status === 'NOT_FOUND') {
          lastNotFoundRef.current = { code: normalized, atMs: Date.now() };
          playPosScanSound('WARN', soundEnabledRef.current);
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate([50, 40, 50]);
          }
          setLastFeedback(null);
          setNotFoundCode(outcome.code);
        }
      } finally {
        lookupInFlightRef.current = false;
        setLookupBusy(false);
      }
    },
    [locale],
  );

  const {
    videoRef,
    containerRef,
    status: cameraState,
    errorKind,
    facingMode,
    torchSupported,
    torchOn,
    startCamera,
    resumePlayback,
    toggleTorch,
    switchCamera,
  } = useCameraBarcodeScanner({
    active: open,
    paused: paused || lookupBusy || sheetMode === 'EXPANDED',
    bandWidthRatio: 0.88,
    bandHeightRatio: 0.44,
    scanIntervalMs: 90,
    onDetected: (decodedText) => processDecodedText(decodedText),
  });

  useEffect(() => {
    if (!open) {
      lastSuccessRef.current = null;
      lastNotFoundRef.current = null;
      pendingUnknownRef.current = null;
      lookupInFlightRef.current = false;
      setLookupBusy(false);
      setNotFoundCode(null);
      setQuickSearchOpen(false);
      setQuickSearchTerm('');
      setEditingVariantId(null);
      return;
    }
    setSessionScanCount(0);
    setLastFeedback(null);
    setNotFoundCode(null);
    setHoldSuccessNotice(false);
    setSheetMode('SPLIT');
    lastSuccessRef.current = null;
    lastNotFoundRef.current = null;
    pendingUnknownRef.current = null;
  }, [open]);

  // Auto-dismiss transient success feedback and not-found banners so the viewfinder stays clear
  useEffect(() => {
    if (!lastFeedback) return;
    const timer = window.setTimeout(() => {
      setLastFeedback((prev) => (prev?.id === lastFeedback.id ? null : prev));
    }, 2600);
    return () => window.clearTimeout(timer);
  }, [lastFeedback]);

  useEffect(() => {
    if (!notFoundCode) return;
    const timer = window.setTimeout(() => {
      setNotFoundCode((prev) => (prev === notFoundCode ? null : prev));
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [notFoundCode]);

  // Debounced quick search across loaded catalog + server POS products
  useEffect(() => {
    if (!open || !quickSearchOpen) return;
    const trimmed = quickSearchTerm.trim();
    if (trimmed.length < 2 || !accessToken) {
      setRemoteSearchResults([]);
      setRemoteSearching(false);
      return;
    }

    const controller = new AbortController();
    setRemoteSearching(true);
    const timer = window.setTimeout(() => {
      const qs = new URLSearchParams({ page: '1', pageSize: '12', search: trimmed });
      if (warehouseId) qs.set('warehouseId', warehouseId);
      apiFetch<{ ok: true; products: ProductRecord[] }>(`/api/pos/products?${qs.toString()}`, {
        accessToken,
        locale,
        signal: controller.signal,
      })
        .then((res) => {
          setRemoteSearchResults(res.products ?? []);
        })
        .catch(() => {
          // Non-fatal: keep local filtered catalog results
        })
        .finally(() => {
          setRemoteSearching(false);
        });
    }, 220);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [accessToken, locale, open, quickSearchOpen, quickSearchTerm, warehouseId]);

  const filteredQuickProducts = useMemo(() => {
    const q = quickSearchTerm.trim().toLowerCase();
    const merged = new Map<string, ProductRecord>();
    for (const p of catalogProducts) {
      merged.set(p.id, p);
    }
    for (const p of remoteSearchResults) {
      merged.set(p.id, p);
    }
    const list = Array.from(merged.values()).filter((p) => p.isActive);
    if (!q) return list.slice(0, 12);
    return list
      .filter((p) => {
        const hay = [
          p.nameEn,
          p.nameKm,
          p.sku,
          p.barcode ?? '',
          ...(p.variants ?? []).map((v) => v.sku),
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 16);
  }, [catalogProducts, quickSearchTerm, remoteSearchResults]);

  const openQuickSearch = (initialQuery = '') => {
    setQuickSearchOpen(true);
    setQuickSearchTerm(initialQuery);
    setNotFoundCode(null);
    window.requestAnimationFrame(() => {
      quickSearchInputRef.current?.focus();
    });
  };

  const handleScanPhotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setLookupBusy(true);
    try {
      const decoded = await decodeBarcodeFromFile(file);
      await processDecodedText(decoded, { fromPhoto: true });
    } catch {
      setLastFeedback({
        id: Date.now(),
        kind: 'INFO',
        title:
          locale === 'km'
            ? 'រកមិនឃើញបាកូដ ឬ QR ក្នុងរូបថត'
            : 'No readable barcode or QR found in photo',
        subtitle:
          locale === 'km'
            ? 'សូមថតឱ្យច្បាស់ជិតបាកូដ រួចសាកល្បងម្តងទៀត'
            : 'Capture closer with clearer lighting, then try again',
      });
    } finally {
      setLookupBusy(false);
    }
  };

  const handlePickQuickProduct = (product: ProductRecord) => {
    const activeVariants = (product.variants ?? []).filter((v) => v.isActive);
    if (activeVariants.length === 1 && activeVariants[0]) {
      onAddVariant(product, activeVariants[0]);
      playPosScanSound('SUCCESS', soundEnabledRef.current);
      setSessionScanCount((prev) => prev + 1);
      setLastFeedback({
        id: Date.now(),
        kind: 'ADDED',
        title: locale === 'km' ? product.nameKm : product.nameEn,
        subtitle: `${activeVariants[0].sku} · +1`,
      });
    } else {
      onOpenVariantPicker(product);
    }
  };

  const openLineEditor = (item: CartLineItem, baseUnitUsd: number) => {
    if (!canDiscount) return;
    if (editingVariantId === item.variantId) {
      setEditingVariantId(null);
      return;
    }
    setEditingVariantId(item.variantId);
    if (item.discountType === 'PERCENTAGE') {
      setEditMode('DISCOUNT_PCT');
      setEditValue(item.discountValue ?? '');
    } else if (item.discountType === 'FIXED_AMOUNT') {
      const lineDisc = Number(item.discountValue) || 0;
      const effectiveUnit = Math.max(0, baseUnitUsd - lineDisc / Math.max(1, item.quantityPcs));
      setEditMode('TARGET_PRICE');
      setEditValue(effectiveUnit.toFixed(2));
    } else {
      setEditMode('TARGET_PRICE');
      setEditValue(baseUnitUsd.toFixed(2));
    }
  };

  const applyLineEdit = (item: CartLineItem, baseUnitUsd: number) => {
    const num = Math.max(0, Number(editValue) || 0);
    let nextType: PosDiscountType = 'NONE';
    let nextVal = '';

    if (editMode === 'TARGET_PRICE') {
      const discountPerUnit = Math.max(0, baseUnitUsd - num);
      const totalLineDisc = Number((discountPerUnit * Math.max(1, item.quantityPcs)).toFixed(2));
      if (totalLineDisc > 0) {
        nextType = 'FIXED_AMOUNT';
        nextVal = String(totalLineDisc);
      }
    } else if (editMode === 'DISCOUNT_PCT') {
      const clampedPct = Math.min(100, num);
      if (clampedPct > 0) {
        nextType = 'PERCENTAGE';
        nextVal = String(clampedPct);
      }
    } else {
      const maxDisc = Number((baseUnitUsd * Math.max(1, item.quantityPcs)).toFixed(2));
      const clampedUsd = Math.min(maxDisc, num);
      if (clampedUsd > 0) {
        nextType = 'FIXED_AMOUNT';
        nextVal = String(clampedUsd);
      }
    }

    onUpdateCart((cart) => ({
      ...cart,
      items: cart.items.map((x) =>
        x.variantId === item.variantId
          ? { ...x, discountType: nextType, discountValue: nextVal }
          : x,
      ),
    }));
    setEditingVariantId(null);
  };

  const handleHoldOrderClick = async () => {
    if (activeCart.items.length === 0 || holdingCart || submitting) return;
    setHoldingCart(true);
    try {
      await onHoldCart();
      setHoldSuccessNotice(true);
      window.setTimeout(() => setHoldSuccessNotice(false), 2400);
    } finally {
      setHoldingCart(false);
    }
  };

  if (!open) return null;

  const cameraError = cameraState === 'ERROR' ? getCameraErrorMessage(errorKind, locale) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={locale === 'km' ? 'ស្កេនផលិតផល' : 'Scan Products'}
      className="fixed inset-0 z-[55] bg-slate-950/90 lg:bg-slate-950/75 lg:backdrop-blur-xs flex items-center justify-center lg:p-4"
    >
      <div className="w-full h-full lg:h-[min(88vh,780px)] lg:max-w-5xl bg-slate-950 lg:rounded-2xl lg:border lg:border-slate-800 shadow-2xl overflow-hidden flex flex-col">
        {/* Top App Bar (52px compact mobile touch bar) */}
        <header className="h-[52px] shrink-0 bg-[#087F75] dark:bg-[#06685F] text-white px-2.5 sm:px-4 flex items-center justify-between gap-2 pt-safe">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={onClose}
              aria-label={locale === 'km' ? 'ត្រឡប់ក្រោយ' : 'Back'}
              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-white/15 active:bg-white/25 transition-colors cursor-pointer shrink-0"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold truncate">
                {locale === 'km' ? 'ស្កេនផលិតផល' : 'Scan Products'}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                unlockPosAudio();
                if (quickSearchOpen) {
                  setQuickSearchOpen(false);
                } else {
                  openQuickSearch('');
                }
              }}
              aria-label={locale === 'km' ? 'ស្វែងរកទំនិញ' : 'Search products'}
              title={locale === 'km' ? 'ស្វែងរកទំនិញ' : 'Search products'}
              className={`min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                quickSearchOpen ? 'bg-white/25' : 'hover:bg-white/15'
              }`}
            >
              <Search className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                unlockPosAudio();
                fileInputRef.current?.click();
              }}
              aria-label={locale === 'km' ? 'ស្កេនពីរូបថត' : 'Scan from photo'}
              title={locale === 'km' ? 'ស្កេនពីរូបថត' : 'Scan from photo'}
              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-white/15 transition-colors cursor-pointer"
            >
              <ImageUp className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onClose}
              className="min-h-[36px] px-3 rounded-lg bg-slate-950/35 hover:bg-slate-950/55 border border-white/25 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              {locale === 'km' ? 'យល់ព្រម' : 'Done'}
            </button>
          </div>
        </header>

        {/* Split-Screen Content: Mobile Vertical Split / Desktop 2-Column Split */}
        <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-12 overflow-hidden">
          {/* UPPER (Mobile) / LEFT (Desktop): Live Camera Viewfinder */}
          <div
            ref={containerRef}
            className={`relative bg-black overflow-hidden transition-[height] duration-200 ${
              sheetMode === 'EXPANDED'
                ? 'h-12 shrink-0 lg:h-full lg:col-span-5'
                : 'h-[41vh] min-h-[235px] max-h-[340px] shrink-0 lg:h-full lg:max-h-none lg:min-h-0 lg:col-span-5'
            }`}
          >
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${
                sheetMode === 'EXPANDED' ? 'opacity-20 lg:opacity-100' : 'opacity-100'
              }`}
            />

            {/* Collapsed camera resume strip on mobile when cart sheet is expanded */}
            {sheetMode === 'EXPANDED' && (
              <button
                type="button"
                onClick={() => setSheetMode('SPLIT')}
                className="lg:hidden absolute inset-0 px-4 flex items-center justify-between text-xs font-semibold text-white bg-slate-900/90 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Camera className="w-4 h-4 text-teal-400" />
                  <span>
                    {locale === 'km'
                      ? 'កាមេរ៉ាផ្អាកបណ្ដោះអាសន្ន · ចុចដើម្បីស្កេនបន្ត'
                      : 'Camera paused · Tap to resume scanning'}
                  </span>
                </span>
                <ChevronDown className="w-4 h-4 text-slate-300" />
              </button>
            )}

            {/* Reticle Aim Box (Positioned inside open center band, clear of top controls & bottom scrim) */}
            {cameraState === 'ACTIVE' && sheetMode === 'SPLIT' && (
              <div className="pointer-events-none absolute inset-x-6 top-12 bottom-[78px] lg:top-12 lg:bottom-14 flex flex-col items-center justify-center">
                <div className="relative w-[86%] max-w-[300px] h-24 sm:h-32 lg:h-40 rounded-2xl border border-white/25 bg-transparent shadow-[0_0_0_9999px_rgba(2,6,23,0.42)]">
                  <span className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-[3px] border-l-[3px] border-white rounded-tl-xl" />
                  <span className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-[3px] border-r-[3px] border-white rounded-tr-xl" />
                  <span className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-[3px] border-l-[3px] border-white rounded-bl-xl" />
                  <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-[3px] border-r-[3px] border-white rounded-br-xl" />
                  <span
                    className={`absolute inset-x-3 top-1/2 -translate-y-1/2 h-0.5 rounded-full bg-teal-400/90 shadow-[0_0_10px_rgba(45,212,191,0.85)] ${
                      paused || lookupBusy ? 'opacity-30' : 'motion-safe:animate-pulse'
                    }`}
                  />
                </div>
              </div>
            )}

            {/* Top Left Floating Camera Status Pill */}
            {sheetMode === 'SPLIT' && (
              <div className="absolute top-2.5 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none">
                <span className="px-2.5 py-1 rounded-lg bg-black/60 backdrop-blur-xs text-[11px] font-medium text-slate-100 tabular-nums">
                  {lookupBusy
                    ? locale === 'km'
                      ? 'កំពុងស្វែងរក...'
                      : 'Looking up...'
                    : locale === 'km'
                      ? `ស្កេនបាន ${sessionScanCount}`
                      : `${sessionScanCount} scanned`}
                </span>

                <div className="flex items-center gap-1 pointer-events-auto">
                  <button
                    type="button"
                    onClick={() => {
                      unlockPosAudio();
                      setSoundEnabled((prev) => {
                        const next = !prev;
                        if (next) playPosScanSound('SUCCESS', true);
                        return next;
                      });
                    }}
                    aria-label={locale === 'km' ? 'បិទ/បើកសំឡេង' : 'Toggle scan sound'}
                    className="w-9 h-9 inline-flex items-center justify-center rounded-lg bg-black/60 hover:bg-black/80 border border-white/15 text-white cursor-pointer"
                  >
                    {soundEnabled ? (
                      <Volume2 className="w-4 h-4" />
                    ) : (
                      <VolumeX className="w-4 h-4 text-slate-400" />
                    )}
                  </button>

                  {torchSupported && (
                    <button
                      type="button"
                      onClick={() => void toggleTorch()}
                      aria-label={locale === 'km' ? 'ភ្លើងហ្វ្លាស' : 'Toggle flashlight'}
                      className={`w-9 h-9 inline-flex items-center justify-center rounded-lg border cursor-pointer ${
                        torchOn
                          ? 'bg-amber-400 border-amber-300 text-slate-950'
                          : 'bg-black/60 hover:bg-black/80 border-white/15 text-white'
                      }`}
                    >
                      {torchOn ? (
                        <Flashlight className="w-4 h-4" />
                      ) : (
                        <FlashlightOff className="w-4 h-4" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={switchCamera}
                    aria-label={locale === 'km' ? 'ប្តូរកាមេរ៉ា' : 'Switch camera'}
                    className="w-9 h-9 inline-flex items-center justify-center rounded-lg bg-black/60 hover:bg-black/80 border border-white/15 text-white cursor-pointer"
                  >
                    <SwitchCamera className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* iOS Safari Play Prompt */}
            {cameraState === 'NEEDS_PLAY' && sheetMode === 'SPLIT' && (
              <div className="absolute inset-0 bg-slate-950/90 flex flex-col items-center justify-center p-4 text-center space-y-3">
                <Play className="w-7 h-7 text-teal-300" />
                <button
                  type="button"
                  onClick={() => {
                    unlockPosAudio();
                    void resumePlayback();
                  }}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>{locale === 'km' ? 'ចុចបើកកាមេរ៉ាផ្ទាល់' : 'Start Camera Feed'}</span>
                </button>
              </div>
            )}

            {/* Camera Starting Overlay */}
            {cameraState === 'STARTING' && sheetMode === 'SPLIT' && (
              <div className="absolute inset-0 bg-slate-950/88 flex flex-col items-center justify-center p-4 text-center space-y-2">
                <Camera className="w-6 h-6 text-teal-300 motion-safe:animate-pulse" />
                <p className="text-xs sm:text-sm font-semibold text-white">
                  {locale === 'km' ? 'កំពុងបើកកាមេរ៉ា...' : 'Starting camera...'}
                </p>
              </div>
            )}

            {/* Camera Unavailable Fallback */}
            {cameraState === 'ERROR' && sheetMode === 'SPLIT' && (
              <div className="absolute inset-0 bg-slate-950/95 flex flex-col items-center justify-center p-4 text-center space-y-3">
                <AlertCircle className="w-6 h-6 text-amber-300" />
                <p className="text-xs text-slate-300 max-w-xs leading-relaxed">{cameraError}</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void startCamera({ facing: facingMode })}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#087F75] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{locale === 'km' ? 'ព្យាយាមម្តងទៀត' : 'Retry'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openQuickSearch('')}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{locale === 'km' ? 'ស្វែងរកទំនិញ' : 'Search'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Bottom Scrim Inside Camera: Mode Switch & Feedback / Not-Found Banner */}
            {sheetMode === 'SPLIT' && (
              <div className="absolute bottom-4 lg:bottom-2.5 inset-x-2.5 flex flex-col gap-1.5 pointer-events-none">
                {/* Non-blocking Not Found Banner (Quick Search or Manual Code) */}
                {notFoundCode && (
                  <div
                    role="alert"
                    className="pointer-events-auto rounded-xl px-2.5 py-1.5 bg-amber-950/95 border border-amber-500/60 text-amber-50 flex items-center justify-between gap-2 shadow-lg"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AlertCircle className="w-4 h-4 text-amber-300 shrink-0" />
                      <span className="text-xs font-medium truncate">
                        {locale === 'km'
                          ? `រកមិនឃើញកូដ "${notFoundCode}"`
                          : `Code "${notFoundCode}" not found`}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openQuickSearch(notFoundCode)}
                        className="px-2 py-1 rounded-md bg-amber-400 hover:bg-amber-300 text-slate-950 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                      >
                        {locale === 'km' ? 'ស្វែងរក' : 'Search'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onSwitchToManualInput();
                        }}
                        className="px-2 py-1 rounded-md bg-white/15 hover:bg-white/25 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                      >
                        {locale === 'km' ? 'វាយកូដ' : 'Manual'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setNotFoundCode(null)}
                        aria-label={locale === 'km' ? 'បិទ' : 'Dismiss'}
                        className="w-6 h-6 inline-flex items-center justify-center rounded-md text-amber-200/80 hover:text-white hover:bg-white/10 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Non-blocking Success Scan Toast */}
                {lastFeedback && !notFoundCode && (
                  <div
                    key={lastFeedback.id}
                    role="status"
                    aria-live="polite"
                    className={`pointer-events-auto rounded-xl px-3 py-1.5 flex items-center gap-2 border shadow-md ${
                      lastFeedback.kind === 'ADDED'
                        ? 'bg-emerald-950/90 border-emerald-500/60 text-emerald-50'
                        : lastFeedback.kind === 'PICK_VARIANT'
                          ? 'bg-teal-950/90 border-teal-500/50 text-teal-100'
                          : 'bg-amber-950/90 border-amber-500/50 text-amber-100'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
                    <p className="text-xs font-semibold truncate flex-1">{lastFeedback.title}</p>
                    {lastFeedback.subtitle && (
                      <span className="text-[11px] font-mono text-white/85 tabular-nums shrink-0">
                        {lastFeedback.subtitle}
                      </span>
                    )}
                  </div>
                )}

                {/* Compact Scan Mode Switch & Manual Button */}
                <div className="pointer-events-auto flex items-center justify-between gap-2 pb-1 lg:pb-0">
                  <div className="inline-flex items-center p-0.5 rounded-lg bg-black/65 border border-white/15">
                    <button
                      type="button"
                      onClick={() => setScanMode('CONTINUOUS')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                        scanMode === 'CONTINUOUS'
                          ? 'bg-[#087F75] text-white'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {locale === 'km' ? 'ស្កេនបន្ត' : 'Continuous'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setScanMode('SINGLE')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                        scanMode === 'SINGLE'
                          ? 'bg-[#087F75] text-white'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {locale === 'km' ? 'ស្កេនម្តង' : 'Single'}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onSwitchToManualInput();
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-black/65 hover:bg-black/85 border border-white/15 text-[11px] font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Keyboard className="w-3.5 h-3.5" />
                    <span>{locale === 'km' ? 'វាយកូដដោយដៃ' : 'Manual Code'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* LOWER (Mobile) / RIGHT (Desktop): Expandable Interactive Live Cart Sheet */}
          <div className="flex-1 min-h-0 flex flex-col bg-white dark:bg-slate-900 rounded-t-3xl lg:rounded-none -mt-3 lg:mt-0 relative z-10 shadow-[0_-8px_30px_rgba(0,0,0,0.28)] lg:shadow-none lg:border-l lg:border-slate-200 dark:lg:border-slate-800 lg:col-span-7 overflow-hidden">
            {/* Sheet Grab Handle (Tap to Toggle Split ↔ Expanded on mobile) */}
            <button
              type="button"
              onClick={() => setSheetMode((prev) => (prev === 'SPLIT' ? 'EXPANDED' : 'SPLIT'))}
              aria-label={
                sheetMode === 'SPLIT'
                  ? locale === 'km'
                    ? 'ពង្រីកបញ្ជីទំនិញ'
                    : 'Expand cart sheet'
                  : locale === 'km'
                    ? 'បង្រួមបញ្ជីទំនិញ'
                    : 'Collapse to split camera'
              }
              className="lg:hidden w-full pt-2.5 pb-1.5 flex flex-col items-center justify-center gap-1 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors shrink-0"
            >
              <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700" />
            </button>

            {/* Store Header Strip */}
            <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-7 h-7 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200/80 dark:border-amber-800/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <Store className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {storeName}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {locale === 'km' ? `${totalQtyInCart} ឯកតា` : `${totalQtyInCart} pcs`}
                </span>
                <button
                  type="button"
                  onClick={() => setSheetMode((prev) => (prev === 'SPLIT' ? 'EXPANDED' : 'SPLIT'))}
                  className="lg:hidden w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label={locale === 'km' ? 'ប្តូរទំហំផ្ទាំង' : 'Toggle sheet height'}
                >
                  {sheetMode === 'SPLIT' ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {/* Hold Confirmation Banner */}
            {holdSuccessNotice && (
              <div
                role="status"
                className="mx-4 mt-2.5 px-3 py-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-medium text-emerald-700 dark:text-emerald-300 flex items-center gap-2 shrink-0"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {locale === 'km'
                    ? 'បានរក្សាទុកវិក្កយបត្រផ្អាករួចរាល់!'
                    : 'Order saved to Held Carts!'}
                </span>
              </div>
            )}

            {/* Quick Inline Search & Add Drawer */}
            {quickSearchOpen && (
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 space-y-2.5 shrink-0">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={quickSearchInputRef}
                      type="text"
                      value={quickSearchTerm}
                      onChange={(e) => setQuickSearchTerm(e.target.value)}
                      placeholder={
                        locale === 'km'
                          ? 'ស្វែងរកឈ្មោះទំនិញ, SKU ឬបាកូដ...'
                          : 'Search name, SKU, or barcode...'
                      }
                      className="w-full min-h-[40px] pl-9 pr-8 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#087F75]"
                    />
                    {quickSearchTerm && (
                      <button
                        type="button"
                        onClick={() => setQuickSearchTerm('')}
                        aria-label="Clear search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 inline-flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setQuickSearchOpen(false)}
                    className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                  >
                    {locale === 'km' ? 'បិទ' : 'Close'}
                  </button>
                </div>

                <div className="max-h-44 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  {remoteSearching && filteredQuickProducts.length === 0 ? (
                    <p className="p-3 text-xs text-slate-500 text-center">
                      {locale === 'km' ? 'កំពុងស្វែងរក...' : 'Searching catalog...'}
                    </p>
                  ) : filteredQuickProducts.length === 0 ? (
                    <p className="p-3 text-xs text-slate-500 text-center">
                      {locale === 'km'
                        ? 'មិនមានទំនិញត្រូវគ្នាទេ'
                        : 'No matching products found'}
                    </p>
                  ) : (
                    filteredQuickProducts.map((prod) => {
                      const thumb = getPrimaryProductImage(prod);
                      const stock = Number(prod.totalAvailablePcs ?? 0);
                      return (
                        <button
                          key={prod.id}
                          type="button"
                          onClick={() => handlePickQuickProduct(prod)}
                          className="w-full px-3 py-2 flex items-center justify-between gap-2.5 text-left hover:bg-teal-50/60 dark:hover:bg-teal-950/30 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                              {thumb && !failedImages[`qp-${prod.id}`] ? (
                                <img
                                  src={thumb}
                                  alt={locale === 'km' ? prod.nameKm : prod.nameEn}
                                  referrerPolicy="no-referrer"
                                  onError={() =>
                                    setFailedImages((prev) => ({
                                      ...prev,
                                      [`qp-${prod.id}`]: true,
                                    }))
                                  }
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                                  {getProductInitials(prod.nameEn, prod.nameKm)}
                                </span>
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {locale === 'km' ? prod.nameKm : prod.nameEn}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate tabular-nums">
                                {prod.barcode || prod.sku} ·{' '}
                                {locale === 'km' ? `ស្តុក ${stock}` : `Stock ${stock}`}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-xs font-bold text-[#087F75] dark:text-teal-400 tabular-nums">
                              {formatMoney(prod.retailPriceUsd, 'USD')}
                            </span>
                            <span className="w-7 h-7 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-[#087F75] dark:text-teal-300 inline-flex items-center justify-center">
                              <Plus className="w-3.5 h-3.5" />
                            </span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* Scrollable Live Cart Items */}
            <div className="relative flex-1 min-h-0 overflow-y-auto px-4 py-2 divide-y divide-slate-100 dark:divide-slate-800">
              {activeCart.items.length === 0 ? (
                <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center py-8 px-4 space-y-2.5">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 flex items-center justify-center">
                    <ShoppingBag className="w-6 h-6" />
                  </div>
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                    {locale === 'km'
                      ? 'កន្ត្រកទំនិញនៅទំនេរ'
                      : 'Cart is empty'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs">
                    {locale === 'km'
                      ? 'សូមស្កេនបាកូដលើកាមេរ៉ាខាងលើ ឬចុចប៊ូតុង + ដើម្បីស្វែងរក និងបន្ថែមទំនិញ។'
                      : 'Point the camera at a barcode above, or tap + to search and add products.'}
                  </p>
                </div>
              ) : (
                activeCart.items.map((item, idx) => {
                  const computed = cartTotals.lines[idx];
                  const baseUnitUsd = computed?.unitPriceUsd ?? item.retailPriceUsd;
                  const lineTotalUsd = computed?.lineTotalUsd ?? baseUnitUsd * item.quantityPcs;
                  const lineTotalKhr = computed?.lineTotalKhr ?? 0;
                  const lineDiscountUsd = computed?.lineDiscountUsd ?? 0;
                  const hasDiscount = lineDiscountUsd > 0;
                  const effectiveUnitUsd =
                    item.quantityPcs > 0 ? lineTotalUsd / item.quantityPcs : baseUnitUsd;

                  const fallbackMeta = variantMetaMap.get(item.variantId);
                  const thumbUrl = item.imageUrl ?? fallbackMeta?.imageUrl ?? null;
                  const barcodeText = item.barcode ?? fallbackMeta?.barcode ?? item.sku;
                  const categoryText =
                    item.categoryLabel ??
                    fallbackMeta?.categoryLabel ??
                    (item.variantLabel && item.variantLabel !== item.sku
                      ? item.variantLabel
                      : locale === 'km'
                        ? 'ទំនិញទូទៅ'
                        : 'General');

                  const overStock = item.availablePcs <= 0 || item.quantityPcs > item.availablePcs;
                  const isEditing = editingVariantId === item.variantId;

                  return (
                    <div key={item.variantId} className="py-3 space-y-2.5">
                      <div className="flex items-start gap-3">
                        {/* Product Thumbnail */}
                        <div className="w-16 h-16 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                          {thumbUrl && !failedImages[item.variantId] ? (
                            <img
                              src={thumbUrl}
                              alt={locale === 'km' ? item.productNameKm : item.productNameEn}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setFailedImages((prev) => ({
                                  ...prev,
                                  [item.variantId]: true,
                                }))
                              }
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Package className="w-6 h-6 text-slate-400 dark:text-slate-500" />
                          )}
                        </div>

                        {/* Middle Info */}
                        <div className="flex-1 min-w-0 space-y-0.5">
                          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {locale === 'km' ? item.productNameKm : item.productNameEn}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            {categoryText}
                          </p>
                          <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate tabular-nums">
                            ID {barcodeText}
                          </p>
                          <div className="pt-0.5 flex items-center gap-2 tabular-nums">
                            <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                              {formatMoney(effectiveUnitUsd, 'USD')}
                            </span>
                            {hasDiscount && (
                              <span className="text-xs text-slate-400 line-through">
                                {formatMoney(baseUnitUsd, 'USD')}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Right Actions: Delete & Edit Pencil */}
                        <div className="flex flex-col items-end justify-between gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) setEditingVariantId(null);
                              onUpdateCart((cart) => ({
                                ...cart,
                                items: cart.items.filter((x) => x.variantId !== item.variantId),
                              }));
                            }}
                            aria-label={`Remove ${item.productNameEn}`}
                            className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-rose-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            disabled={!canDiscount}
                            onClick={() => openLineEditor(item, baseUnitUsd)}
                            title={
                              canDiscount
                                ? locale === 'km'
                                  ? 'កែតម្លៃ / បញ្ចុះតម្លៃ'
                                  : 'Edit price / discount'
                                : locale === 'km'
                                  ? 'គ្មានសិទ្ធិបញ្ចុះតម្លៃ'
                                  : 'No discount permission'
                            }
                            aria-label={locale === 'km' ? 'កែតម្លៃទំនិញ' : 'Edit item price'}
                            className={`w-9 h-9 inline-flex items-center justify-center rounded-lg cursor-pointer transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                              isEditing || hasDiscount
                                ? 'bg-teal-50 dark:bg-teal-950/50 text-[#087F75] dark:text-teal-300'
                                : 'text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/30'
                            }`}
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Quantity Stepper (qty / available stock) & Line Subtotal */}
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (item.quantityPcs <= 1) {
                                if (isEditing) setEditingVariantId(null);
                                onUpdateCart((cart) => ({
                                  ...cart,
                                  items: cart.items.filter((x) => x.variantId !== item.variantId),
                                }));
                                return;
                              }
                              onUpdateCart((cart) => ({
                                ...cart,
                                items: cart.items.map((x) =>
                                  x.variantId === item.variantId
                                    ? { ...x, quantityPcs: x.quantityPcs - 1 }
                                    : x,
                                ),
                              }));
                            }}
                            aria-label="Decrease quantity"
                            className="w-9 h-9 rounded-full bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-400 inline-flex items-center justify-center cursor-pointer transition-colors"
                          >
                            <Minus className="w-4 h-4" />
                          </button>

                          <span
                            className={`min-w-[46px] text-center text-xs sm:text-sm font-bold tabular-nums ${
                              overStock
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-900 dark:text-slate-100'
                            }`}
                          >
                            {item.quantityPcs}/{item.availablePcs}
                          </span>

                          <button
                            type="button"
                            onClick={() =>
                              onUpdateCart((cart) => ({
                                ...cart,
                                items: cart.items.map((x) =>
                                  x.variantId === item.variantId
                                    ? { ...x, quantityPcs: x.quantityPcs + 1 }
                                    : x,
                                ),
                              }))
                            }
                            aria-label="Increase quantity"
                            className="w-9 h-9 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center cursor-pointer transition-colors"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>

                        <div className="flex items-baseline gap-2.5 text-right tabular-nums">
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            {locale === 'km' ? 'សរុបរង' : 'Subtotal'}
                          </span>
                          <div>
                            <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                              {formatMoney(lineTotalUsd, 'USD')}
                            </span>
                            <span className="block text-[10px] text-slate-400 dark:text-slate-500">
                              {formatMoney(lineTotalKhr, 'KHR')}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Inline Target Price / Discount Editor */}
                      {isEditing && (
                        <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
                          <div className="flex flex-wrap items-center gap-1">
                            {(
                              [
                                {
                                  id: 'TARGET_PRICE',
                                  km: 'តម្លៃថ្មី ($)',
                                  en: 'Unit Price ($)',
                                },
                                { id: 'DISCOUNT_PCT', km: 'បញ្ចុះ %', en: 'Disc %' },
                                { id: 'DISCOUNT_USD', km: 'បញ្ចុះ $', en: 'Disc $' },
                              ] as const
                            ).map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => {
                                  setEditMode(m.id);
                                  setEditValue(m.id === 'TARGET_PRICE' ? baseUnitUsd.toFixed(2) : '');
                                }}
                                className={`px-2 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                                  editMode === m.id
                                    ? 'bg-[#087F75] text-white'
                                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {locale === 'km' ? m.km : m.en}
                              </button>
                            ))}
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              className="flex-1 min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold tabular-nums"
                            />
                            <button
                              type="button"
                              onClick={() => applyLineEdit(item, baseUnitUsd)}
                              className="min-h-[36px] px-3 rounded-lg bg-[#087F75] hover:bg-[#06685F] text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{locale === 'km' ? 'អនុវត្ត' : 'Apply'}</span>
                            </button>
                            {hasDiscount && (
                              <button
                                type="button"
                                onClick={() => {
                                  onUpdateCart((cart) => ({
                                    ...cart,
                                    items: cart.items.map((x) =>
                                      x.variantId === item.variantId
                                        ? { ...x, discountType: 'NONE', discountValue: '' }
                                        : x,
                                    ),
                                  }));
                                  setEditingVariantId(null);
                                }}
                                className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
                              >
                                {locale === 'km' ? 'លុប' : 'Clear'}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* Floating Quick Add (+) Trigger inside Sheet */}
              <div className="sticky bottom-3 flex justify-end pointer-events-none pt-2">
                <button
                  type="button"
                  onClick={() => openQuickSearch('')}
                  aria-label={locale === 'km' ? 'បន្ថែមទំនិញដោយដៃ' : 'Quick search and add product'}
                  title={locale === 'km' ? 'ស្វែងរក និងបន្ថែមទំនិញ' : 'Quick add product'}
                  className="pointer-events-auto w-12 h-12 rounded-full bg-[#087F75] hover:bg-[#06685F] text-white shadow-lg shadow-teal-900/25 flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
                >
                  <Plus className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Sticky Dual Bottom Action Bar (Hold Order | Review & Checkout) */}
            <div className="shrink-0 grid grid-cols-12 border-t border-slate-200 dark:border-slate-800 pb-safe bg-white dark:bg-slate-900">
              <button
                type="button"
                disabled={activeCart.items.length === 0 || holdingCart || submitting}
                onClick={() => void handleHoldOrderClick()}
                className="col-span-5 min-h-[52px] px-3 bg-slate-800 hover:bg-slate-900 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-45 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <BookmarkCheck className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  {holdingCart
                    ? locale === 'km'
                      ? 'កំពុងរក្សាទុក...'
                      : 'Holding...'
                    : locale === 'km'
                      ? 'រក្សាទុក'
                      : 'Hold Order'}
                </span>
              </button>

              <button
                type="button"
                disabled={activeCart.items.length === 0 || submitting}
                onClick={onOpenCheckout}
                className="col-span-7 min-h-[52px] px-3.5 bg-[#087F75] hover:bg-[#06685F] active:bg-[#055850] disabled:opacity-45 text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors tabular-nums"
              >
                <ShoppingBag className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  {locale === 'km'
                    ? `ពិនិត្យទំនិញ (${totalQtyInCart}) · ${formatMoney(cartTotals.totalUsd, 'USD')}`
                    : `Review (${totalQtyInCart}) · ${formatMoney(cartTotals.totalUsd, 'USD')}`}
                </span>
              </button>
            </div>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={(e) => void handleScanPhotoFile(e)}
          className="hidden"
        />
      </div>
    </div>
  );
}
