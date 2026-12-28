import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  ImageUp,
  Loader2,
  Plus,
  ScanBarcode,
  Sparkles,
  Trash2,
  Truck,
  Wallet,
  X,
  ZoomIn,
} from 'lucide-react';
import type { Messages } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { isValidAwbForProviderPattern, normalizeAwbNumber } from '@/src/lib/utils/courierShipments';
import { formatMoney, roundKhr, roundUsd } from '@/src/lib/utils/currency';
import {
  normalizePosCheckoutPayments,
  type CartPaymentLine,
  type PosCartTab,
} from '@/src/lib/utils/posTerminal';
import type { PosCheckoutCalculation } from '@/src/lib/utils/sales';
import {
  fetchWaybillSignedReadUrl,
  uploadWaybillPhotoToPrivateStorage,
} from '@/src/lib/utils/waybillStorage';
import { compressWaybillPhotoForAi } from '@/src/modules/sales/WaybillAttachModal';
import type {
  CurrencyCode,
  CustomerRecord,
  ExtractedWaybillDraft,
  Locale,
  ShippingProviderRecord,
} from '@/src/types/domain';

interface PosPaymentModalProps {
  open: boolean;
  locale: Locale;
  messages: Messages;
  accessToken: string | null;
  canManageWaybills: boolean;
  activeCart: PosCartTab;
  selectedCustomer: CustomerRecord | null;
  couriers: ShippingProviderRecord[];
  cartTotals: PosCheckoutCalculation;
  fxRate: number;
  selectedCashSessionId: string;
  submitting: boolean;
  error: string | null;
  confirmLabel: string;
  checkingLabel: string;
  cancelLabel: string;
  onClose: () => void;
  onUpdateCart: (updater: (cart: PosCartTab) => PosCartTab) => void;
  onOpenCashSessionModal: () => void;
  onConfirmCheckout: () => void;
}

const USD_QUICK_AMOUNTS = [5, 10, 20, 50, 100];
const KHR_QUICK_AMOUNTS = [10000, 20000, 50000, 100000];
const LAST_COURIER_STORAGE_KEY = 'retailpro:last_waybill_provider';

function readRememberedCourierId(couriers: ShippingProviderRecord[]): string {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(LAST_COURIER_STORAGE_KEY);
      if (saved && couriers.some((c) => c.id === saved)) {
        return saved;
      }
    } catch {
      // Ignore storage error
    }
  }
  return couriers.find((c) => c.code.toUpperCase() === 'JTE')?.id ?? couriers[0]?.id ?? '';
}

function saveRememberedCourierId(providerId: string) {
  if (!providerId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_COURIER_STORAGE_KEY, providerId);
  } catch {
    // Ignore storage error
  }
}

export function PosPaymentModal({
  open,
  locale,
  messages,
  accessToken,
  canManageWaybills,
  activeCart,
  selectedCustomer,
  couriers,
  cartTotals,
  fxRate,
  selectedCashSessionId,
  submitting,
  error,
  confirmLabel,
  checkingLabel,
  cancelLabel,
  onClose,
  onUpdateCart,
  onOpenCashSessionModal,
  onConfirmCheckout,
}: PosPaymentModalProps) {
  const [focusedLineId, setFocusedLineId] = useState<string>(
    () => activeCart.payments[0]?.id ?? '',
  );
  const [aiExtracting, setAiExtracting] = useState(false);
  const [aiScanError, setAiScanError] = useState<string | null>(null);
  const [aiConfidence, setAiConfidence] = useState<number | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoUploadError, setPhotoUploadError] = useState<string | null>(null);
  const [waybillPreviewUrl, setWaybillPreviewUrl] = useState<string | null>(null);
  const [zoomPhotoOpen, setZoomPhotoOpen] = useState(false);
  const aiPhotoRef = useRef<HTMLInputElement | null>(null);
  const manualPhotoRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setZoomPhotoOpen(false);
      return;
    }
    if (!activeCart.waybillImageFileId) {
      setWaybillPreviewUrl(null);
      setZoomPhotoOpen(false);
      return;
    }
    if (waybillPreviewUrl || !accessToken) return;
    let cancelled = false;
    void (async () => {
      try {
        const signed = await fetchWaybillSignedReadUrl({
          fileId: activeCart.waybillImageFileId,
          accessToken,
          locale,
        });
        if (!cancelled) {
          setWaybillPreviewUrl(signed);
        }
      } catch {
        // Non-fatal: keep file ID attached even if preview URL refresh fails
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accessToken, activeCart.waybillImageFileId, locale, open, waybillPreviewUrl]);

  const normalized = useMemo(
    () =>
      normalizePosCheckoutPayments({
        payments: activeCart.payments,
        totalDueUsd: cartTotals.totalUsd,
        fxRateUsdToKhr: fxRate,
      }),
    [activeCart.payments, cartTotals.totalUsd, fxRate],
  );

  const defaultCourierId = useMemo(() => readRememberedCourierId(couriers), [couriers]);

  if (!open) return null;

  const isCod = activeCart.paymentMode === 'COD';
  const activeLine =
    activeCart.payments.find((p) => p.id === focusedLineId) ?? activeCart.payments[0];
  const remainingUsd = Math.max(0, roundUsd(cartTotals.totalUsd - normalized.rawPaidUsd));
  const walkInCreditBlocked = !isCod && !activeCart.customerId && remainingUsd > 0.01;
  const missingCashSession = !isCod && normalized.hasCashLine && !selectedCashSessionId;
  const nonCashOverpaid = !isCod && !normalized.ok && normalized.reason === 'NON_CASH_EXCEEDS_TOTAL';

  const effectiveCourierName =
    activeCart.courierName.trim() ||
    couriers.find((c) => c.id === activeCart.shippingProviderId)?.nameEn ||
    '';
  const effectiveRecipientName =
    activeCart.recipientName.trim() || selectedCustomer?.nameEn || '';
  const effectiveRecipientPhone =
    activeCart.recipientPhone.trim() || selectedCustomer?.phone || '';
  const codMissingFields =
    isCod &&
    (!effectiveCourierName ||
      !effectiveRecipientPhone ||
      (!activeCart.customerId && !effectiveRecipientName));

  const effectiveWaybillProviderId =
    activeCart.waybillShippingProviderId || activeCart.shippingProviderId;
  const waybillProvider = couriers.find((c) => c.id === effectiveWaybillProviderId) ?? null;
  const effectiveWaybillPattern =
    waybillProvider?.awbPattern ??
    (waybillProvider?.code.toUpperCase() === 'JTE' ? '^J[0-9]{10,15}$' : null);
  const normalizedInlineAwb = normalizeAwbNumber(activeCart.waybillAwbNumber);
  const inlineAwbPatternInvalid =
    isCod &&
    activeCart.inlineWaybillEnabled &&
    Boolean(effectiveWaybillPattern) &&
    normalizedInlineAwb.length >= 4 &&
    !isValidAwbForProviderPattern(normalizedInlineAwb, effectiveWaybillPattern);
  const inlineWaybillInvalid =
    isCod &&
    activeCart.inlineWaybillEnabled &&
    (!effectiveWaybillProviderId ||
      normalizedInlineAwb.length < 4 ||
      inlineAwbPatternInvalid);

  const switchPaymentMode = (mode: 'STANDARD' | 'COD') => {
    onUpdateCart((cart) => {
      if (mode === 'COD') {
        const fallbackProviderId = cart.shippingProviderId || defaultCourierId;
        const pickedCourier = couriers.find((c) => c.id === fallbackProviderId);
        return {
          ...cart,
          paymentMode: 'COD',
          shippingProviderId: cart.shippingProviderId || fallbackProviderId,
          courierName:
            cart.courierName.trim() ||
            (pickedCourier
              ? locale === 'km'
                ? pickedCourier.nameKm || pickedCourier.nameEn
                : pickedCourier.nameEn
              : ''),
          recipientName:
            cart.recipientName.trim() ||
            (selectedCustomer
              ? locale === 'km'
                ? selectedCustomer.nameKm || selectedCustomer.nameEn
                : selectedCustomer.nameEn
              : ''),
          recipientPhone: cart.recipientPhone.trim() || selectedCustomer?.phone || '',
          recipientAddress:
            cart.recipientAddress.trim() ||
            (locale === 'km'
              ? selectedCustomer?.addressKm || selectedCustomer?.addressEn || ''
              : selectedCustomer?.addressEn || ''),
          recipientFbName:
            cart.recipientFbName.trim() || selectedCustomer?.facebookName || '',
          waybillShippingProviderId: cart.waybillShippingProviderId || fallbackProviderId,
          waybillCodAmountKhr:
            cart.waybillCodAmountKhr.trim() || String(roundKhr(cartTotals.totalKhr)),
          waybillShipDate: cart.waybillShipDate || new Date().toISOString().slice(0, 10),
        };
      }
      return {
        ...cart,
        paymentMode: 'STANDARD',
      };
    });
  };

  const handleToggleInlineWaybill = () => {
    const nextEnabled = !activeCart.inlineWaybillEnabled;
    onUpdateCart((cart) => {
      const nextProviderId =
        cart.waybillShippingProviderId || cart.shippingProviderId || defaultCourierId;
      return {
        ...cart,
        inlineWaybillEnabled: nextEnabled,
        waybillShippingProviderId: nextProviderId,
        waybillCodAmountKhr:
          cart.waybillCodAmountKhr.trim() || String(roundKhr(cartTotals.totalKhr)),
        waybillDeliveryFeeKhr: cart.waybillDeliveryFeeKhr.trim() || '0',
        waybillShipDate: cart.waybillShipDate || new Date().toISOString().slice(0, 10),
      };
    });
  };

  const handleInlineAiScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !accessToken || aiExtracting) return;
    setAiExtracting(true);
    setPhotoUploading(true);
    setAiScanError(null);
    setPhotoUploadError(null);
    try {
      const compressed = await compressWaybillPhotoForAi(file);
      setWaybillPreviewUrl(compressed.previewUrl);

      const [extractResult, uploadResult] = await Promise.allSettled([
        apiFetch<{
          ok: true;
          extractionId?: string;
          suggestedProviderId?: string | null;
          extracted: ExtractedWaybillDraft;
        }>('/api/shipments/extract-waybill', {
          method: 'POST',
          accessToken,
          locale,
          timeoutMs: 45_000,
          body: {
            imageBase64: compressed.imageBase64,
            mimeType: compressed.mimeType,
            shippingProviderId: effectiveWaybillProviderId || undefined,
          },
        }),
        uploadWaybillPhotoToPrivateStorage({
          compressed,
          accessToken,
          locale,
          originalFilename: file.name,
        }),
      ]);

      const uploadedFileId =
        uploadResult.status === 'fulfilled' ? uploadResult.value.fileId : null;
      if (uploadResult.status === 'rejected') {
        setPhotoUploadError(
          uploadResult.reason instanceof Error
            ? uploadResult.reason.message
            : messages.errors.INTERNAL_ERROR,
        );
      }

      if (extractResult.status === 'fulfilled') {
        const res = extractResult.value;
        const d = res.extracted;
        setAiConfidence(d.confidence ?? null);
        onUpdateCart((cart) => {
          const nextProviderId =
            res.suggestedProviderId ||
            cart.waybillShippingProviderId ||
            cart.shippingProviderId ||
            defaultCourierId;
          if (nextProviderId) saveRememberedCourierId(nextProviderId);
          const picked = couriers.find((c) => c.id === nextProviderId);
          return {
            ...cart,
            shippingProviderId: cart.shippingProviderId || nextProviderId,
            courierName:
              cart.courierName.trim() ||
              (picked ? (locale === 'km' ? picked.nameKm || picked.nameEn : picked.nameEn) : ''),
            recipientName: cart.recipientName.trim() || d.recipientNameWaybill || '',
            recipientPhone: cart.recipientPhone.trim() || d.recipientPhoneWaybill || '',
            recipientAddress: cart.recipientAddress.trim() || d.recipientAddressWaybill || '',
            waybillShippingProviderId: nextProviderId,
            waybillAwbNumber: d.awbNumber ? normalizeAwbNumber(d.awbNumber) : cart.waybillAwbNumber,
            waybillBarcodeTopAwb: d.barcodeTopAwb ? normalizeAwbNumber(d.barcodeTopAwb) : '',
            waybillBarcodeBottomAwb: d.barcodeBottomAwb
              ? normalizeAwbNumber(d.barcodeBottomAwb)
              : '',
            waybillShipDate:
              d.shipDate || cart.waybillShipDate || new Date().toISOString().slice(0, 10),
            waybillCodAmountKhr:
              d.codAmountKhr > 0
                ? String(Math.round(d.codAmountKhr))
                : cart.waybillCodAmountKhr || String(roundKhr(cartTotals.totalKhr)),
            waybillDeliveryFeeKhr: String(Math.max(0, Math.round(d.deliveryFeeKhr ?? 0))),
            waybillSource: 'AI',
            waybillExtractionId: res.extractionId ?? '',
            ...(uploadedFileId ? { waybillImageFileId: uploadedFileId } : {}),
          };
        });
      } else {
        if (uploadedFileId) {
          onUpdateCart((cart) => ({ ...cart, waybillImageFileId: uploadedFileId }));
        }
        setAiScanError(
          extractResult.reason instanceof Error
            ? extractResult.reason.message
            : messages.errors.INTERNAL_ERROR,
        );
      }
    } catch (err) {
      setAiScanError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setAiExtracting(false);
      setPhotoUploading(false);
    }
  };

  const handleInlinePhotoOnly = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !accessToken || photoUploading) return;
    setPhotoUploading(true);
    setPhotoUploadError(null);
    try {
      const compressed = await compressWaybillPhotoForAi(file);
      setWaybillPreviewUrl(compressed.previewUrl);
      const uploaded = await uploadWaybillPhotoToPrivateStorage({
        compressed,
        accessToken,
        locale,
        originalFilename: file.name,
      });
      onUpdateCart((cart) => ({
        ...cart,
        waybillImageFileId: uploaded.fileId,
      }));
    } catch (err) {
      setPhotoUploadError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setPhotoUploading(false);
    }
  };

  const setLineAmount = (lineId: string, nextAmount: string) => {
    onUpdateCart((cart) => ({
      ...cart,
      payments: cart.payments.map((x) =>
        x.id === lineId ? { ...x, amountOriginal: nextAmount } : x,
      ),
    }));
  };

  const handleExactRemaining = () => {
    if (!activeLine) return;
    const otherPaidUsd = activeCart.payments
      .filter((p) => p.id !== activeLine.id)
      .reduce((sum, p) => {
        const amt = Number(p.amountOriginal) || 0;
        if (amt <= 0) return sum;
        return sum + (p.currencyCode === 'KHR' ? amt / fxRate : amt);
      }, 0);
    const neededUsd = Math.max(0, roundUsd(cartTotals.totalUsd - otherPaidUsd));
    const value =
      activeLine.currencyCode === 'KHR'
        ? String(roundKhr(neededUsd * fxRate))
        : String(roundUsd(neededUsd));
    setLineAmount(activeLine.id, value);
  };

  const quickDenominations =
    activeLine?.currencyCode === 'KHR' ? KHR_QUICK_AMOUNTS : USD_QUICK_AMOUNTS;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={locale === 'km' ? 'ផ្ទាំងទូទាត់ប្រាក់' : 'Checkout Payment'}
      className="fixed inset-0 z-50 bg-slate-950/55 flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-[#E5E9ED] dark:border-slate-800 max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E5E9ED] dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#172B35] dark:text-slate-100">
              {locale === 'km' ? 'ទូទាត់ប្រាក់' : 'Complete Payment'}
            </h2>
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              {selectedCustomer
                ? `${selectedCustomer.customerCode} · ${
                    locale === 'km' ? selectedCustomer.nameKm : selectedCustomer.nameEn
                  }`
                : locale === 'km'
                  ? 'អតិថិជនទូទៅ'
                  : 'Walk-in Customer'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close payment modal"
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#172B35] hover:bg-[#F7F9FA] dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Payment Mode Toggle: Pay Now vs COD */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#F7F9FA] dark:bg-slate-800 border border-[#E5E9ED] dark:border-slate-700/60">
            <button
              type="button"
              onClick={() => switchPaymentMode('STANDARD')}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                !isCod
                  ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                  : 'text-[#64748B] dark:text-slate-300 hover:text-[#172B35] dark:hover:text-slate-100'
              }`}
            >
              <CreditCard className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'ទូទាត់ឥឡូវ' : 'Pay Now'}</span>
            </button>
            <button
              type="button"
              onClick={() => switchPaymentMode('COD')}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                isCod
                  ? 'bg-white dark:bg-slate-900 text-[#087F75] dark:text-teal-400 shadow-xs'
                  : 'text-[#64748B] dark:text-slate-300 hover:text-[#172B35] dark:hover:text-slate-100'
              }`}
            >
              <Truck className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'ទូទាត់ពេលដឹកដល់' : 'Cash on Delivery (COD)'}</span>
            </button>
          </div>

          {/* Amount Due Hero Strip */}
          <div className="p-4 rounded-xl bg-[#F7F9FA] dark:bg-slate-800/60 border border-[#E5E9ED] dark:border-slate-800 flex items-center justify-between gap-4 tabular-nums">
            <div>
              <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">
                {isCod
                  ? locale === 'km'
                    ? 'ទឹកប្រាក់ត្រូវប្រមូលពេលដឹកដល់'
                    : 'Amount Due on Delivery (COD)'
                  : locale === 'km'
                    ? 'ទឹកប្រាក់សរុបត្រូវបង់'
                    : 'Total Amount Due'}
              </p>
              <p className="text-2xl font-bold text-[#087F75] dark:text-teal-400 mt-0.5">
                {formatMoney(cartTotals.totalUsd, 'USD')}
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                {locale === 'km'
                  ? `១ ដុល្លារ = ${fxRate.toLocaleString()} ៛`
                  : `1 USD = ${fxRate.toLocaleString()} ៛`}
              </p>
              <p className="text-base font-semibold text-[#172B35] dark:text-slate-200 mt-0.5">
                {formatMoney(cartTotals.totalKhr, 'KHR')}
              </p>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {isCod ? (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300">
                {locale === 'km'
                  ? `បង់ $0 ឥឡូវ · វិក្កយបត្រនឹងរក្សាជាទូទាត់ពេលដឹកដល់ រហូតដល់ប្រមូលប្រាក់ ${formatMoney(cartTotals.totalUsd, 'USD')} បានសម្រេច។`
                  : `Pay $0 now · Invoice stays pending COD until ${formatMoney(cartTotals.totalUsd, 'USD')} is collected.`}
              </div>

              {couriers.length > 0 && couriers.length <= 5 && (
                <div className="space-y-1.5">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {locale === 'km' ? 'ជ្រើសក្រុមហ៊ុនដឹកជញ្ជូនរហ័ស' : 'Quick Courier Select'}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {couriers.map((c) => {
                      const active = activeCart.shippingProviderId === c.id;
                      const label = locale === 'km' ? c.nameKm || c.nameEn : c.nameEn;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            saveRememberedCourierId(c.id);
                            onUpdateCart((cart) => ({
                              ...cart,
                              shippingProviderId: c.id,
                              waybillShippingProviderId: c.id,
                              courierName: label,
                            }));
                          }}
                          className={`min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                            active
                              ? 'border-[#087F75] bg-[#087F75] text-white'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:border-[#087F75]'
                          }`}
                        >
                          {c.code} · {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {locale === 'km' ? 'ក្រុមហ៊ុនដឹកជញ្ជូន (បញ្ជី)' : 'Shipping Provider (Preset)'}
                  </span>
                  <select
                    value={activeCart.shippingProviderId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      if (nextId) saveRememberedCourierId(nextId);
                      const picked = couriers.find((c) => c.id === nextId);
                      onUpdateCart((cart) => ({
                        ...cart,
                        shippingProviderId: nextId,
                        waybillShippingProviderId:
                          nextId || cart.waybillShippingProviderId,
                        courierName: picked
                          ? locale === 'km'
                            ? picked.nameKm || picked.nameEn
                            : picked.nameEn
                          : cart.courierName,
                      }));
                    }}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="">
                      {locale === 'km'
                        ? '-- វាយឈ្មោះអ្នកដឹកដោយដៃ --'
                        : '-- Custom / Manual Courier --'}
                    </option>
                    {couriers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} · {locale === 'km' ? c.nameKm || c.nameEn : c.nameEn}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {locale === 'km' ? 'ឈ្មោះអ្នកដឹកជញ្ជូន *' : 'Courier / Rider Name *'}
                  </span>
                  <input
                    type="text"
                    value={activeCart.courierName}
                    onChange={(e) =>
                      onUpdateCart((cart) => ({ ...cart, courierName: e.target.value }))
                    }
                    placeholder={
                      locale === 'km' ? 'ឧ. ក្រុមហ៊ុនដឹកជញ្ជូន / អ្នកដឹកផ្ទាល់ខ្លួន...' : 'e.g. J&T / Virak Buntham...'
                    }
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {locale === 'km' ? 'ឈ្មោះអ្នកទទួល *' : 'Recipient Name *'}
                  </span>
                  <input
                    type="text"
                    value={activeCart.recipientName}
                    onChange={(e) =>
                      onUpdateCart((cart) => ({ ...cart, recipientName: e.target.value }))
                    }
                    placeholder={locale === 'km' ? 'ឈ្មោះអតិថិជនទទួលទំនិញ' : 'Customer / recipient name'}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {locale === 'km' ? 'លេខទូរស័ព្ទអ្នកទទួល *' : 'Recipient Phone *'}
                  </span>
                  <input
                    type="tel"
                    inputMode="tel"
                    value={activeCart.recipientPhone}
                    onChange={(e) =>
                      onUpdateCart((cart) => ({ ...cart, recipientPhone: e.target.value }))
                    }
                    placeholder="012 345 678"
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.recipientFbNameLabel}
                  </span>
                  <input
                    type="text"
                    value={activeCart.recipientFbName}
                    onChange={(e) =>
                      onUpdateCart((cart) => ({ ...cart, recipientFbName: e.target.value }))
                    }
                    placeholder={
                      locale === 'km' ? 'ឈ្មោះគណនីហ្វេសប៊ុក...' : 'Facebook profile name...'
                    }
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.recipientLocationLabel}
                  </span>
                  <input
                    type="text"
                    value={activeCart.recipientAddress}
                    onChange={(e) =>
                      onUpdateCart((cart) => ({ ...cart, recipientAddress: e.target.value }))
                    }
                    placeholder={
                      locale === 'km'
                        ? 'ខេត្ត/ក្រុង ផ្ទះលេខ ផ្លូវ...'
                        : 'Province / Street / Drop-off location...'
                    }
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>
              </div>

              {codMissingFields && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {locale === 'km'
                    ? 'សូមបំពេញឈ្មោះអ្នកដឹកជញ្ជូន ឈ្មោះអ្នកទទួល និងលេខទូរស័ព្ទ មុនបញ្ជាក់ការលក់ទូទាត់ពេលដឹកដល់។'
                    : 'Please provide courier name, recipient name, and phone number to confirm COD.'}
                </p>
              )}

              {/* Optional Collapsible Inline Delivery Waybill Section */}
              {canManageWaybills && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 overflow-hidden">
                  <input
                    ref={aiPhotoRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/*"
                    capture="environment"
                    onChange={(e) => void handleInlineAiScan(e)}
                    className="hidden"
                  />
                  <input
                    ref={manualPhotoRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/*"
                    capture="environment"
                    onChange={(e) => void handleInlinePhotoOnly(e)}
                    className="hidden"
                  />
                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={handleToggleInlineWaybill}
                      className="min-w-0 flex-1 flex items-center gap-2 text-left cursor-pointer hover:opacity-85 transition-opacity"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                          <ScanBarcode className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
                          <span className="truncate">{messages.phase5.inlineWaybillToggle}</span>
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-1">
                          {messages.phase5.inlineWaybillHint}
                        </p>
                      </div>
                      {activeCart.inlineWaybillEnabled ? (
                        <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                      )}
                    </button>
                    {!activeCart.inlineWaybillEnabled && (
                      <button
                        type="button"
                        disabled={aiExtracting || photoUploading}
                        onClick={() => {
                          if (!activeCart.inlineWaybillEnabled) {
                            handleToggleInlineWaybill();
                          }
                          aiPhotoRef.current?.click();
                        }}
                        className="min-h-[36px] px-2.5 py-1 rounded-lg bg-[#087F75] hover:bg-[#06685F] text-white text-[11px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60"
                      >
                        <Camera className="w-3.5 h-3.5 shrink-0" />
                        <span>{locale === 'km' ? 'ស្កេន' : 'Scan'}</span>
                      </button>
                    )}
                  </div>

                  {activeCart.inlineWaybillEnabled && (
                    <div className="px-3.5 pb-3.5 pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={aiExtracting || photoUploading}
                            onClick={() => aiPhotoRef.current?.click()}
                            className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                          >
                            {aiExtracting ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Camera className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {aiExtracting
                                ? messages.phase5.aiExtracting
                                : messages.phase5.aiScanWaybillBtn}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={aiExtracting || photoUploading}
                            onClick={() => manualPhotoRef.current?.click()}
                            className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 text-slate-700 dark:text-slate-200 text-xs font-medium cursor-pointer"
                          >
                            {photoUploading && !aiExtracting ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ImageUp className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {photoUploading && !aiExtracting
                                ? messages.phase5.waybillPhotoUploading
                                : activeCart.waybillImageFileId
                                  ? messages.phase5.waybillPhotoReplaceBtn
                                  : messages.phase5.waybillPhotoAttachBtn}
                            </span>
                          </button>
                        </div>
                        {aiConfidence !== null && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 dark:text-teal-300 tabular-nums">
                            <Sparkles className="w-3 h-3" />
                            <span>AI {Math.round(aiConfidence * 100)}%</span>
                          </span>
                        )}
                      </div>

                      {aiScanError && (
                        <p className="text-[11px] text-red-600 dark:text-red-400">{aiScanError}</p>
                      )}
                      {photoUploadError && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300">
                          {photoUploadError}
                        </p>
                      )}

                      {(waybillPreviewUrl || activeCart.waybillImageFileId) && (
                        <div className="flex items-center justify-between gap-3 p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {waybillPreviewUrl ? (
                              <button
                                type="button"
                                onClick={() => setZoomPhotoOpen(true)}
                                className="relative w-12 h-12 rounded-md overflow-hidden border border-slate-200 dark:border-slate-700 shrink-0 cursor-zoom-in group"
                                title={messages.phase5.waybillPhotoZoomHint}
                              >
                                <img
                                  src={waybillPreviewUrl}
                                  alt={messages.phase5.waybillPhotoLabel}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                />
                                <span className="absolute inset-0 bg-slate-950/30 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                  <ZoomIn className="w-3.5 h-3.5 text-white" />
                                </span>
                              </button>
                            ) : (
                              <div className="w-12 h-12 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                                <ImageUp className="w-4 h-4 text-slate-400" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="text-[11px] font-medium text-slate-800 dark:text-slate-200 truncate">
                                {messages.phase5.waybillPhotoLabel}
                              </p>
                              <p className="text-[10px] text-emerald-700 dark:text-emerald-400 truncate">
                                {photoUploading
                                  ? messages.phase5.waybillPhotoUploading
                                  : activeCart.waybillImageFileId
                                    ? messages.phase5.waybillPhotoZoomHint
                                    : messages.phase5.waybillPhotoNone}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setWaybillPreviewUrl(null);
                              setZoomPhotoOpen(false);
                              setPhotoUploadError(null);
                              onUpdateCart((cart) => ({ ...cart, waybillImageFileId: '' }));
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>{messages.phase5.waybillPhotoRemoveBtn}</span>
                          </button>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            {messages.phase5.courierProviderLabel} *
                          </span>
                          <select
                            value={effectiveWaybillProviderId}
                            onChange={(e) => {
                              const nextId = e.target.value;
                              if (nextId) saveRememberedCourierId(nextId);
                              const picked = couriers.find((c) => c.id === nextId);
                              onUpdateCart((cart) => ({
                                ...cart,
                                waybillShippingProviderId: nextId,
                                shippingProviderId: cart.shippingProviderId || nextId,
                                courierName:
                                  cart.courierName.trim() ||
                                  (picked
                                    ? locale === 'km'
                                      ? picked.nameKm || picked.nameEn
                                      : picked.nameEn
                                    : ''),
                              }));
                            }}
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                          >
                            <option value="">
                              {locale === 'km' ? '-- ជ្រើសក្រុមហ៊ុនដឹក --' : '-- Select courier --'}
                            </option>
                            {couriers.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.code} · {locale === 'km' ? c.nameKm || c.nameEn : c.nameEn}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            {messages.phase5.awbNumberLabel}
                          </span>
                          <input
                            type="text"
                            value={activeCart.waybillAwbNumber}
                            onChange={(e) =>
                              onUpdateCart((cart) => ({
                                ...cart,
                                waybillAwbNumber: e.target.value.toUpperCase(),
                              }))
                            }
                            placeholder="J01438165915"
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                          />
                          {inlineAwbPatternInvalid && (
                            <span className="block text-[11px] text-amber-600 dark:text-amber-400">
                              {locale === 'km'
                                ? `ទម្រង់លេខប័ណ្ណដឹកមិនត្រឹមត្រូវ (${effectiveWaybillPattern})`
                                : `AWB must match ${effectiveWaybillPattern}`}
                            </span>
                          )}
                        </label>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            {messages.phase5.codAmountKhrLabel}
                          </span>
                          <input
                            type="number"
                            min={0}
                            step="100"
                            value={activeCart.waybillCodAmountKhr}
                            onChange={(e) =>
                              onUpdateCart((cart) => ({
                                ...cart,
                                waybillCodAmountKhr: e.target.value,
                              }))
                            }
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                          />
                        </label>

                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            {messages.phase5.deliveryFeeKhrLabel}
                          </span>
                          <input
                            type="number"
                            min={0}
                            step="100"
                            value={activeCart.waybillDeliveryFeeKhr}
                            onChange={(e) =>
                              onUpdateCart((cart) => ({
                                ...cart,
                                waybillDeliveryFeeKhr: e.target.value,
                              }))
                            }
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                          />
                        </label>

                        <label className="block space-y-1">
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            {messages.phase5.shipDateLabel} *
                          </span>
                          <input
                            type="date"
                            value={activeCart.waybillShipDate}
                            onChange={(e) =>
                              onUpdateCart((cart) => ({
                                ...cart,
                                waybillShipDate: e.target.value,
                              }))
                            }
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                          />
                        </label>
                      </div>

                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          {locale === 'km' ? 'កំណត់ចំណាំប័ណ្ណដឹក' : 'Waybill Notes'}
                        </span>
                        <input
                          type="text"
                          value={activeCart.waybillNotes}
                          onChange={(e) =>
                            onUpdateCart((cart) => ({ ...cart, waybillNotes: e.target.value }))
                          }
                          placeholder={locale === 'km' ? 'មិនបង្ខំ...' : 'Optional...'}
                          className="w-full min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Payment Tender Lines */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#172B35] dark:text-slate-200">
                    {locale === 'km' ? 'វិធីសាស្ត្រទូទាត់' : 'Payment Tenders'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const newId = crypto.randomUUID();
                      onUpdateCart((cart) => ({
                        ...cart,
                        payments: [
                          ...cart.payments,
                          {
                            id: newId,
                            paymentMethod: 'ABA',
                            currencyCode: 'USD',
                            amountOriginal:
                              remainingUsd > 0.01 ? String(roundUsd(remainingUsd)) : '',
                            referenceNo: '',
                          },
                        ],
                      }));
                      setFocusedLineId(newId);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#087F75] dark:text-teal-400 hover:underline cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{locale === 'km' ? 'បន្ថែមវិធីបង់បំបែក' : 'Split Payment'}</span>
                  </button>
                </div>

                <div className="space-y-2.5">
                  {activeCart.payments.map((p) => {
                    const isFocused = activeLine?.id === p.id;
                    return (
                      <div
                        key={p.id}
                        onClick={() => setFocusedLineId(p.id)}
                        className={`p-3 rounded-xl border transition-colors space-y-2.5 ${
                          isFocused
                            ? 'border-[#087F75]/60 bg-[#087F75]/5 dark:bg-teal-950/20'
                            : 'border-[#E5E9ED] dark:border-slate-800 bg-white dark:bg-slate-950'
                        }`}
                      >
                        <div className="grid grid-cols-12 gap-2 items-center">
                          <select
                            aria-label={locale === 'km' ? 'វិធីទូទាត់' : 'Payment method'}
                            value={p.paymentMethod}
                            onChange={(e) =>
                              onUpdateCart((cart) => ({
                                ...cart,
                                payments: cart.payments.map((x) =>
                                  x.id === p.id
                                    ? {
                                        ...x,
                                        paymentMethod: e.target
                                          .value as CartPaymentLine['paymentMethod'],
                                      }
                                    : x,
                                ),
                              }))
                            }
                            className="col-span-4 min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium"
                          >
                            <option value="CASH">{locale === 'km' ? 'សាច់ប្រាក់' : 'CASH'}</option>
                            <option value="ABA">{locale === 'km' ? 'អេប៊ីអេ' : 'ABA'}</option>
                            <option value="BANK_TRANSFER">{locale === 'km' ? 'ផ្ទេរតាមធនាគារ' : 'BANK'}</option>
                            <option value="CARD">{locale === 'km' ? 'កាត' : 'CARD'}</option>
                          </select>

                          <select
                            aria-label={locale === 'km' ? 'រូបិយប័ណ្ណទូទាត់' : 'Tender currency'}
                            value={p.currencyCode}
                            onChange={(e) =>
                              onUpdateCart((cart) => ({
                                ...cart,
                                payments: cart.payments.map((x) =>
                                  x.id === p.id
                                    ? { ...x, currencyCode: e.target.value as CurrencyCode }
                                    : x,
                                ),
                              }))
                            }
                            className="col-span-3 min-h-[40px] px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium"
                          >
                            <option value="USD">{locale === 'km' ? 'ដុល្លារ ($)' : 'USD ($)'}</option>
                            <option value="KHR">{locale === 'km' ? 'រៀល (៛)' : 'KHR (៛)'}</option>
                          </select>

                          <input
                            type="number"
                            min={0}
                            step={p.currencyCode === 'KHR' ? '100' : '0.01'}
                            placeholder={p.currencyCode === 'KHR' ? '0' : '0.00'}
                            aria-label={locale === 'km' ? 'ចំនួនទឹកប្រាក់ទូទាត់' : 'Payment amount'}
                            value={p.amountOriginal}
                            onFocus={() => setFocusedLineId(p.id)}
                            onChange={(e) => setLineAmount(p.id, e.target.value)}
                            className={`${
                              activeCart.payments.length > 1 ? 'col-span-4' : 'col-span-5'
                            } min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-semibold text-right tabular-nums`}
                          />

                          {activeCart.payments.length > 1 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateCart((cart) => ({
                                  ...cart,
                                  payments: cart.payments.filter((x) => x.id !== p.id),
                                }));
                              }}
                              aria-label="Remove payment line"
                              className="col-span-1 min-h-[40px] inline-flex items-center justify-center text-slate-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        {p.paymentMethod !== 'CASH' && (
                          <input
                            type="text"
                            value={p.referenceNo}
                            onChange={(e) =>
                              onUpdateCart((cart) => ({
                                ...cart,
                                payments: cart.payments.map((x) =>
                                  x.id === p.id ? { ...x, referenceNo: e.target.value } : x,
                                ),
                              }))
                            }
                            placeholder={
                              locale === 'km'
                                ? 'លេខយោងប្រតិបត្តិការ (ស្រេចចិត្ត)...'
                                : 'Transaction / Reference No. (optional)...'
                            }
                            className="w-full min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Quick Cash / Exact Fill Bar */}
                {activeLine && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={handleExactRemaining}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#087F75]/10 dark:bg-teal-950/60 border border-[#087F75]/30 text-[#087F75] dark:text-teal-300 text-xs font-semibold hover:bg-[#087F75]/15 dark:hover:bg-teal-900/50 cursor-pointer whitespace-nowrap"
                    >
                      {locale === 'km' ? 'បង់គ្រប់ចំនួន' : 'Exact Total'}
                    </button>
                    {activeLine.paymentMethod === 'CASH' &&
                      quickDenominations.map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setLineAmount(activeLine.id, String(amt))}
                          className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-[#172B35] dark:text-slate-200 hover:border-[#087F75] tabular-nums cursor-pointer whitespace-nowrap"
                        >
                          {activeLine.currencyCode === 'KHR'
                            ? `${amt.toLocaleString()} ៛`
                            : `$${amt}`}
                        </button>
                      ))}
                  </div>
                )}
              </div>

              {/* Live Settlement & Change Summary */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs tabular-nums">
                <div className="flex justify-between text-slate-600 dark:text-slate-400">
                  <span>{locale === 'km' ? 'ប្រាក់ទទួលសរុប' : 'Total Tendered'}</span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {formatMoney(normalized.rawPaidUsd, 'USD')}
                  </span>
                </div>

                {normalized.changeUsd > 0.01 && normalized.ok && (
                  <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between gap-2 text-emerald-800 dark:text-emerald-300">
                    <span className="font-semibold">
                      {locale === 'km' ? 'ប្រាក់អាប់ជូនភ្ញៀវ' : 'Change Due'}
                    </span>
                    <div className="text-right">
                      <p className="text-sm font-bold">{formatMoney(normalized.changeUsd, 'USD')}</p>
                      <p className="text-[11px]">{formatMoney(normalized.changeKhr, 'KHR')}</p>
                    </div>
                  </div>
                )}

                {remainingUsd > 0.01 && (
                  <div className="flex justify-between text-amber-700 dark:text-amber-400 font-semibold">
                    <span>
                      {activeCart.customerId
                        ? locale === 'km'
                          ? 'នៅខ្វះ / ជំពាក់'
                          : 'Credit Balance'
                        : locale === 'km'
                          ? 'នៅខ្វះ'
                          : 'Remaining Due'}
                    </span>
                    <span>{formatMoney(remainingUsd, 'USD')}</span>
                  </div>
                )}

                {walkInCreditBlocked && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    {locale === 'km'
                      ? 'អតិថិជនទូទៅតម្រូវឱ្យបង់ប្រាក់គ្រប់ចំនួនមុនបញ្ចប់ការលក់។'
                      : 'Walk-in customers require full payment before checkout.'}
                  </p>
                )}

                {nonCashOverpaid && (
                  <p className="text-xs text-red-600 dark:text-red-400">
                    {locale === 'km'
                      ? 'ការទូទាត់តាមធនាគារ ឬកាត មិនអាចលើសពីចំនួនសរុបត្រូវបង់ទេ។'
                      : 'Non-cash tenders cannot exceed the invoice total.'}
                  </p>
                )}

                {missingCashSession && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex items-center justify-between gap-2 text-amber-800 dark:text-amber-300">
                    <span className="flex items-center gap-1.5">
                      <Wallet className="w-4 h-4 shrink-0" />
                      <span>
                        {locale === 'km'
                          ? 'តម្រូវឱ្យបើក ឬជ្រើសរើសវគ្គសាច់ប្រាក់សម្រាប់ការទូទាត់ជាសាច់ប្រាក់'
                          : 'An open cash session is required for CASH'}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={onOpenCashSessionModal}
                      className="px-2.5 py-1 rounded-lg bg-amber-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {locale === 'km' ? 'បើកវគ្គ' : 'Open Session'}
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-4 border-t border-[#E5E9ED] dark:border-slate-800 flex items-center justify-end gap-2.5 bg-[#F7F9FA]/80 dark:bg-slate-900">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-[#E5E9ED] dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold text-[#172B35] dark:text-slate-200 hover:bg-[#F7F9FA] dark:hover:bg-slate-800 cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={submitting || nonCashOverpaid || codMissingFields || inlineWaybillInvalid}
            onClick={onConfirmCheckout}
            className="min-h-[44px] flex-1 sm:flex-initial px-5 py-2.5 rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer whitespace-nowrap transition-colors"
          >
            {isCod ? <Truck className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
            <span>
              {submitting
                ? checkingLabel
                : isCod
                  ? locale === 'km'
                    ? 'បញ្ជាក់បង្កើតវិក្កយបត្រដឹកជញ្ជូន'
                    : 'Confirm COD Order'
                  : confirmLabel}
            </span>
          </button>
        </div>
      </div>

      {zoomPhotoOpen && waybillPreviewUrl && (
        <div
          onClick={() => setZoomPhotoOpen(false)}
          className="fixed inset-0 z-[60] bg-slate-950/85 flex items-center justify-center p-4 cursor-zoom-out"
        >
          <img
            src={waybillPreviewUrl}
            alt={messages.phase5.waybillPhotoLabel}
            referrerPolicy="no-referrer"
            className="max-w-full max-h-[90vh] object-contain rounded-lg shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}

