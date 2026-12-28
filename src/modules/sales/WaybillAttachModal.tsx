import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CameraOff,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Flashlight,
  FlashlightOff,
  ImageUp,
  Link2,
  Loader2,
  Play,
  ScanBarcode,
  Search,
  ShieldAlert,
  Sparkles,
  SwitchCamera,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import type { Messages } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { useCameraBarcodeScanner } from '@/src/lib/hooks/useCameraBarcodeScanner';
import { decodeBarcodeFromFile } from '@/src/lib/utils/barcodeScanner';
import { playPosScanSound, unlockPosAudio } from '@/src/lib/utils/posAudio';
import { formatMoney, roundKhr } from '@/src/lib/utils/currency';
import {
  deriveCourierDisplayStatus,
  getCourierAttentionReasonLabel,
  getCourierDisplayLabel,
} from '@/src/lib/utils/courierDisplayStatus';
import {
  computeExpectedCourierFeeKhr,
  computeNetPayoutKhr,
  DEFAULT_JT_FEE_RULE,
  isValidAwbForProviderPattern,
  normalizeAwbNumber,
  validateWaybillTripleCheck,
  type CourierFeeRuleParams,
} from '@/src/lib/utils/courierShipments';
import {
  fetchWaybillSignedReadUrl,
  uploadWaybillPhotoToPrivateStorage,
} from '@/src/lib/utils/waybillStorage';
import type {
  CourierFeePaymentType,
  CourierFeeRuleRecord,
  CourierShipmentRecord,
  ExtractedWaybillDraft,
  Locale,
  ShipmentReconciliationStatus,
  ShippingProviderRecord,
  WaybillCandidateSale,
  WaybillReviewStatus,
} from '@/src/types/domain';

export interface WaybillSaleSummary {
  id: string;
  invoice_number: string;
  status: string;
  customer_name_snapshot: string;
  customer_phone_snapshot: string | null;
  customer_address_snapshot: string | null;
  recipient_fb_name_snapshot?: string | null;
  fx_rate_snapshot: number;
  total_usd: number;
  total_khr: number;
  outstanding_usd?: number;
  delivery_status?: string | null;
  shipping_provider_id?: string | null;
}

interface WaybillAttachModalProps {
  isOpen: boolean;
  sale: WaybillSaleSummary | null;
  couriers: ShippingProviderRecord[];
  feeRules: CourierFeeRuleRecord[];
  initialShipment: CourierShipmentRecord | null;
  accessToken: string | null;
  locale: Locale;
  messages: Messages;
  isAdmin?: boolean;
  canApproveVariance?: boolean;
  onClose: () => void;
  onSaved: (shipment: CourierShipmentRecord) => void | Promise<void>;
}

const LAST_WAYBILL_PROVIDER_STORAGE_KEY = 'retailpro:last_waybill_provider';

export async function compressWaybillPhotoForAi(file: File): Promise<{
  previewUrl: string;
  imageBase64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
}> {
  const readAsDataUrl = () =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('Failed to read image file'));
      reader.readAsDataURL(file);
    });

  const dataUrl = await readAsDataUrl();
  const MAX_TARGET_DECODED_BYTES = 2_500_000;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = dataUrl;
    });

    const attempts = [
      { maxDim: 1200, quality: 0.78 },
      { maxDim: 1024, quality: 0.7 },
      { maxDim: 896, quality: 0.62 },
    ];
    let smallestCandidate: {
      previewUrl: string;
      imageBase64: string;
      mimeType: 'image/jpeg';
    } | null = null;

    for (const attempt of attempts) {
      const scale = Math.min(1, attempt.maxDim / Math.max(img.width || 1, img.height || 1));
      const width = Math.max(1, Math.round((img.width || 800) * scale));
      const height = Math.max(1, Math.round((img.height || 800) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.drawImage(img, 0, 0, width, height);
      const compressedDataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
      if (!compressedDataUrl.startsWith('data:image/')) {
        continue;
      }
      const commaIdx = compressedDataUrl.indexOf(',');
      const base64 = commaIdx !== -1 ? compressedDataUrl.slice(commaIdx + 1) : compressedDataUrl;
      smallestCandidate = {
        previewUrl: compressedDataUrl,
        imageBase64: base64,
        mimeType: 'image/jpeg',
      };
      const estimatedBytes = Math.floor(base64.length * 0.75);
      if (estimatedBytes <= MAX_TARGET_DECODED_BYTES) {
        return smallestCandidate;
      }
    }

    if (smallestCandidate) {
      return smallestCandidate;
    }
  } catch {
    // Fallback to raw data URL if canvas compression is unavailable
  }

  const mimeType: 'image/jpeg' | 'image/png' | 'image/webp' =
    file.type === 'image/png'
      ? 'image/png'
      : file.type === 'image/webp'
        ? 'image/webp'
        : 'image/jpeg';
  const commaIdx = dataUrl.indexOf(',');
  return {
    previewUrl: dataUrl,
    imageBase64: commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : dataUrl,
    mimeType,
  };
}

export function WaybillAttachModal({
  isOpen,
  sale,
  couriers,
  feeRules,
  initialShipment,
  accessToken,
  locale,
  messages,
  isAdmin = false,
  canApproveVariance = false,
  onClose,
  onSaved,
}: WaybillAttachModalProps) {
  const isEditing = Boolean(initialShipment);
  const isSettled = initialShipment?.reconciliationStatus === 'SETTLED';

  const defaultProviderId = useMemo(() => {
    if (initialShipment?.shippingProviderId) return initialShipment.shippingProviderId;
    if (sale?.shipping_provider_id) return sale.shipping_provider_id;
    if (typeof window !== 'undefined') {
      try {
        const storedId = window.localStorage.getItem(LAST_WAYBILL_PROVIDER_STORAGE_KEY);
        if (storedId && couriers.some((c) => c.id === storedId)) {
          return storedId;
        }
      } catch {
        // Ignore storage read failures
      }
    }
    const jte = couriers.find((c) => c.code.toUpperCase() === 'JTE');
    return jte?.id ?? couriers[0]?.id ?? '';
  }, [couriers, initialShipment?.shippingProviderId, sale?.shipping_provider_id]);

  // 6 Core Fields
  const [awbNumber, setAwbNumber] = useState('');
  const [senderPhoneWaybill, setSenderPhoneWaybill] = useState('');
  const [recipientPhoneWaybill, setRecipientPhoneWaybill] = useState('');
  const [codAmountKhr, setCodAmountKhr] = useState('0');
  const [deliveryFeeKhr, setDeliveryFeeKhr] = useState('0');
  const [shipDate, setShipDate] = useState(() => new Date().toISOString().slice(0, 10));

  // Secondary / Advanced Courier Details
  const [shippingProviderId, setShippingProviderId] = useState('');
  const [barcodeTopAwb, setBarcodeTopAwb] = useState('');
  const [barcodeBottomAwb, setBarcodeBottomAwb] = useState('');
  const [waybillSortingCode, setWaybillSortingCode] = useState('');
  const [fbPageName, setFbPageName] = useState('');
  const [shippingFeePaymentType, setShippingFeePaymentType] =
    useState<CourierFeePaymentType>('PP_CASH');
  const [weightKg, setWeightKg] = useState('1');
  const [recipientNameWaybill, setRecipientNameWaybill] = useState('');
  const [recipientFbName, setRecipientFbName] = useState('');
  const [recipientAddressWaybill, setRecipientAddressWaybill] = useState('');
  const [deliveryBranch, setDeliveryBranch] = useState('');
  const [branchPhone, setBranchPhone] = useState('');
  const [courierFxRate, setCourierFxRate] = useState('');
  const [payoutDate, setPayoutDate] = useState('');
  const [reconciliationStatus, setReconciliationStatus] =
    useState<ShipmentReconciliationStatus>('UNRECONCILED');
  const [reviewStatus, setReviewStatus] = useState<WaybillReviewStatus>('APPROVED');
  const [selectedSaleId, setSelectedSaleId] = useState<string>('');
  const [overrideCodAmountReason, setOverrideCodAmountReason] = useState('');
  const [notes, setNotes] = useState('');

  // Photo AI + Dual-Barcode Scanner + Invoice Search UI state
  const [scannerExpanded, setScannerExpanded] = useState(false);
  const [scanTarget, setScanTarget] = useState<'top' | 'bottom'>('top');
  const [cameraActive, setCameraActive] = useState(false);
  const [usedScanner, setUsedScanner] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [aiExtracting, setAiExtracting] = useState(false);
  const [aiUsed, setAiUsed] = useState(false);
  const [extractionId, setExtractionId] = useState<string | null>(null);
  const [minAiConfidenceThreshold, setMinAiConfidenceThreshold] = useState(0.7);
  const [aiPreviewUrl, setAiPreviewUrl] = useState<string | null>(null);
  const [waybillImageFileId, setWaybillImageFileId] = useState<string | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoUploadError, setPhotoUploadError] = useState<string | null>(null);
  const [zoomPhotoOpen, setZoomPhotoOpen] = useState(false);
  const [dragOverPhoto, setDragOverPhoto] = useState(false);
  const [aiConfidence, setAiConfidence] = useState<number | null>(null);
  const [aiWarnings, setAiWarnings] = useState<string[]>([]);
  const [lastExtractAutoLinkEnabled, setLastExtractAutoLinkEnabled] = useState<boolean | null>(null);
  const [candidateSales, setCandidateSales] = useState<WaybillCandidateSale[]>([]);
  const [invoiceSearchTerm, setInvoiceSearchTerm] = useState('');
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [aiExtractedCodKhr, setAiExtractedCodKhr] = useState<number | null>(null);
  const [showMoreDetails, setShowMoreDetails] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const aiPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const manualPhotoInputRef = useRef<HTMLInputElement | null>(null);

  const stopCameraSafely = useCallback(() => {
    setCameraActive(false);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      void stopCameraSafely();
      return;
    }

    setError(null);
    setScanError(null);
    setScannerExpanded(false);
    setScanTarget('top');
    setAiExtracting(false);
    setAiPreviewUrl(null);
    setWaybillImageFileId(null);
    setPhotoUploading(false);
    setPhotoUploadError(null);
    setZoomPhotoOpen(false);
    setDragOverPhoto(false);
    setAiWarnings([]);
    setAiExtractedCodKhr(null);
    setLastExtractAutoLinkEnabled(null);
    setShowMoreDetails(false);
    setInvoiceSearchTerm('');
    setCandidateSales([]);

    if (initialShipment) {
      setShippingProviderId(initialShipment.shippingProviderId);
      setAwbNumber(initialShipment.awbNumber);
      setSenderPhoneWaybill(
        initialShipment.senderPhoneWaybill ?? initialShipment.senderInfoWaybill ?? '',
      );
      setBarcodeTopAwb(initialShipment.barcodeTopAwb ?? '');
      setBarcodeBottomAwb(initialShipment.barcodeBottomAwb ?? '');
      setWaybillSortingCode(initialShipment.waybillSortingCode ?? '');
      setFbPageName(initialShipment.fbPageName ?? '');
      setShipDate(initialShipment.shipDate || new Date().toISOString().slice(0, 10));
      setShippingFeePaymentType(initialShipment.shippingFeePaymentType);
      setDeliveryFeeKhr(String(Math.round(initialShipment.deliveryFeeKhr ?? 0)));
      setCodAmountKhr(String(Math.round(initialShipment.codAmountKhr ?? 0)));
      setWeightKg(
        initialShipment.weightKg !== null && initialShipment.weightKg !== undefined
          ? String(initialShipment.weightKg)
          : '',
      );
      setRecipientNameWaybill(initialShipment.recipientNameWaybill ?? '');
      setRecipientFbName(
        initialShipment.recipientFbName ??
          initialShipment.saleRecipientFbName ??
          sale?.recipient_fb_name_snapshot ??
          '',
      );
      setRecipientPhoneWaybill(initialShipment.recipientPhoneWaybill ?? '');
      setRecipientAddressWaybill(initialShipment.recipientAddressWaybill ?? '');
      setDeliveryBranch(initialShipment.deliveryBranch ?? '');
      setBranchPhone(initialShipment.branchPhone ?? '');
      setCourierFxRate(
        initialShipment.courierFxRate !== null && initialShipment.courierFxRate !== undefined
          ? String(initialShipment.courierFxRate)
          : '',
      );
      setPayoutDate(initialShipment.payoutDate ?? '');
      setReconciliationStatus(initialShipment.reconciliationStatus);
      setReviewStatus(initialShipment.reviewStatus ?? 'APPROVED');
      setSelectedSaleId(initialShipment.saleId ?? '');
      setOverrideCodAmountReason('');
      setNotes(initialShipment.notes ?? '');
      setUsedScanner(initialShipment.source === 'SCAN');
      setAiUsed(initialShipment.source === 'AI');
      setExtractionId(initialShipment.extractionId ?? null);
      setMinAiConfidenceThreshold(0.7);
      setAiConfidence(initialShipment.aiConfidence ?? null);
      setWaybillImageFileId(initialShipment.waybillImageFileId ?? null);
    } else {
      setShippingProviderId(defaultProviderId);
      setAwbNumber('');
      setSenderPhoneWaybill('');
      setBarcodeTopAwb('');
      setBarcodeBottomAwb('');
      setWaybillSortingCode('');
      setFbPageName('');
      setShipDate(new Date().toISOString().slice(0, 10));
      setShippingFeePaymentType('PP_CASH');
      setDeliveryFeeKhr('0');
      const suggestedCod =
        sale && sale.status === 'COD'
          ? String(
              sale.outstanding_usd !== undefined && sale.outstanding_usd !== null
                ? Math.round(
                    Math.max(0, Number(sale.outstanding_usd)) *
                      (Number(sale.fx_rate_snapshot) || 4100),
                  )
                : Number(sale.total_khr) > 0
                  ? Math.round(Number(sale.total_khr))
                  : roundKhr(Number(sale.total_usd) * (Number(sale.fx_rate_snapshot) || 4100)),
            )
          : '0';
      setCodAmountKhr(suggestedCod);
      setWeightKg('1');
      setRecipientNameWaybill(sale?.customer_name_snapshot ?? '');
      setRecipientFbName(sale?.recipient_fb_name_snapshot ?? '');
      setRecipientPhoneWaybill(sale?.customer_phone_snapshot ?? '');
      setRecipientAddressWaybill(sale?.customer_address_snapshot ?? '');
      setDeliveryBranch('');
      setBranchPhone('');
      setCourierFxRate('');
      setPayoutDate('');
      setReconciliationStatus('UNRECONCILED');
      setReviewStatus(sale ? 'LINKED' : 'APPROVED');
      setSelectedSaleId(sale?.id ?? '');
      setOverrideCodAmountReason('');
      setNotes('');
      setUsedScanner(false);
      setAiUsed(false);
      setExtractionId(null);
      setMinAiConfidenceThreshold(0.7);
      setAiConfidence(null);
      setWaybillImageFileId(null);
    }

    let cancelled = false;
    if (initialShipment?.waybillImageFileId && accessToken) {
      void (async () => {
        try {
          const signedUrl = await fetchWaybillSignedReadUrl({
            fileId: initialShipment.waybillImageFileId!,
            accessToken,
            locale,
          });
          if (!cancelled) {
            setAiPreviewUrl(signedUrl);
          }
        } catch {
          // Non-fatal if preview URL fetch fails
        }
      })();
    }

    if (!sale && !isSettled && accessToken) {
      void (async () => {
        setLoadingCandidates(true);
        try {
          const res = await apiFetch<{ ok: true; candidates: WaybillCandidateSale[] }>(
            '/api/shipments/match-candidates',
            { accessToken, locale },
          );
          if (!cancelled) {
            setCandidateSales(res.candidates ?? []);
          }
        } catch {
          // Non-fatal
        } finally {
          if (!cancelled) {
            setLoadingCandidates(false);
          }
        }
      })();
    }

    return () => {
      cancelled = true;
      void stopCameraSafely();
    };
  }, [accessToken, defaultProviderId, initialShipment, isOpen, isSettled, locale, sale]);

  const matchedFeeRule = useMemo(
    () => feeRules.find((r) => r.shippingProviderId === shippingProviderId && r.isActive) ?? null,
    [feeRules, shippingProviderId],
  );

  const activeFeeRule = useMemo<CourierFeeRuleParams>(() => {
    if (!matchedFeeRule) return DEFAULT_JT_FEE_RULE;
    return {
      feePct: matchedFeeRule.feePct,
      roundingStepKhr: matchedFeeRule.roundingStepKhr,
      roundingMode: matchedFeeRule.roundingMode,
      minFeeKhr: matchedFeeRule.minFeeKhr,
      maxFeeKhr: matchedFeeRule.maxFeeKhr,
    };
  }, [matchedFeeRule]);

  const activeToleranceKhr = matchedFeeRule?.toleranceKhr ?? 100;

  const selectedProvider = useMemo(
    () => couriers.find((c) => c.id === shippingProviderId) ?? null,
    [couriers, shippingProviderId],
  );
  const isJteProvider = (selectedProvider?.code ?? '').toUpperCase() === 'JTE';
  const effectiveAutoLinkEnabled = lastExtractAutoLinkEnabled ?? isJteProvider;

  const handleProviderChange = (nextProviderId: string) => {
    setShippingProviderId(nextProviderId);
    setLastExtractAutoLinkEnabled(null);
    if (!isEditing && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LAST_WAYBILL_PROVIDER_STORAGE_KEY, nextProviderId);
      } catch {
        // Ignore storage write failures
      }
    }
  };

  const numericCodKhr = Math.max(0, Number(codAmountKhr) || 0);
  const expectedSaleCodKhr = useMemo(() => {
    if (sale && sale.status === 'COD') {
      const fx = Number(sale.fx_rate_snapshot) || 4100;
      const usd =
        sale.outstanding_usd !== undefined && sale.outstanding_usd !== null
          ? Number(sale.outstanding_usd)
          : Number(sale.total_usd);
      return Math.round(Math.max(0, usd) * fx);
    }
    const cand = candidateSales.find((c) => c.saleId === selectedSaleId);
    if (cand) return Math.round(Math.max(0, cand.totalKhr));
    if (
      initialShipment?.saleId &&
      selectedSaleId === initialShipment.saleId &&
      initialShipment.saleOutstandingUsd !== undefined &&
      initialShipment.saleOutstandingUsd !== null
    ) {
      const fx =
        Number(initialShipment.saleFxRateSnapshot ?? initialShipment.retailproFxRateSnapshot) ||
        4100;
      return Math.round(Math.max(0, initialShipment.saleOutstandingUsd) * fx);
    }
    return null;
  }, [candidateSales, initialShipment, sale, selectedSaleId]);

  const codDiffersBeyondTolerance =
    isAdmin &&
    Boolean(sale?.id || selectedSaleId) &&
    expectedSaleCodKhr !== null &&
    Math.abs(Math.round(numericCodKhr) - expectedSaleCodKhr) > activeToleranceKhr &&
    (!isEditing ||
      Math.round(numericCodKhr) !== Math.round(initialShipment?.codAmountKhr ?? 0) ||
      selectedSaleId !== (initialShipment?.saleId ?? ''));

  const expectedFeeKhr = computeExpectedCourierFeeKhr(numericCodKhr, activeFeeRule);
  const netPayoutKhr = computeNetPayoutKhr(numericCodKhr, expectedFeeKhr);

  const tripleCheck = useMemo(
    () =>
      validateWaybillTripleCheck({
        awbNumber: awbNumber || barcodeTopAwb || barcodeBottomAwb,
        barcodeTopAwb,
        barcodeBottomAwb,
      }),
    [awbNumber, barcodeBottomAwb, barcodeTopAwb],
  );

  const applyScannedCode = useCallback(
    (rawText: string) => {
      const norm = normalizeAwbNumber(rawText);
      if (!norm) return;
      setUsedScanner(true);
      setScanError(null);
      if (scanTarget === 'top') {
        setBarcodeTopAwb(norm);
        if (!awbNumber.trim()) setAwbNumber(norm);
        if (!barcodeBottomAwb.trim()) setScanTarget('bottom');
      } else {
        setBarcodeBottomAwb(norm);
        if (!awbNumber.trim()) setAwbNumber(norm);
      }
    },
    [awbNumber, barcodeBottomAwb, scanTarget],
  );

  const {
    videoRef: scannerVideoRef,
    containerRef: scannerContainerRef,
    status: waybillCameraStatus,
    errorKind: waybillCameraErrorKind,
    torchSupported: waybillTorchSupported,
    torchOn: waybillTorchOn,
    resumePlayback: resumeWaybillPlayback,
    toggleTorch: toggleWaybillTorch,
    switchCamera: switchWaybillCamera,
  } = useCameraBarcodeScanner({
    active: isOpen && cameraActive,
    bandWidthRatio: 0.9,
    bandHeightRatio: 0.42,
    scanIntervalMs: 95,
    onDetected: (decodedText) => {
      playPosScanSound('SUCCESS', true);
      applyScannedCode(decodedText);
      stopCameraSafely();
    },
  });

  useEffect(() => {
    if (waybillCameraStatus !== 'ERROR') return;
    stopCameraSafely();
    if (waybillCameraErrorKind === 'INSECURE_CONTEXT') {
      setScanError(
        locale === 'km'
          ? 'កាមេរ៉ាតម្រូវឱ្យបើកតាម HTTPS ឬ localhost ទើបអាចដំណើរការបាន។'
          : 'Camera access requires a secure HTTPS or localhost connection.',
      );
    } else if (waybillCameraErrorKind === 'IN_USE') {
      setScanError(
        locale === 'km'
          ? 'កាមេរ៉ាកំពុងជាប់ប្រើដោយកម្មវិធីផ្សេង — សូមបិទហើយសាកល្បងម្តងទៀត ឬប្រើ "ស្កេនរូបថត"។'
          : 'Camera is in use by another app — close it and retry, or use "Scan Photo".',
      );
    } else {
      setScanError(
        locale === 'km'
          ? 'មិនអាចបើកកាមេរ៉ាផ្ទាល់បានទេ (ឬត្រូវបានបិទសិទ្ធិ) — សូមប្រើប៊ូតុង "ស្កេនរូបថត" ឬវាយបញ្ចូលដោយដៃ។'
          : 'Live camera unavailable or blocked by browser permissions — use "Scan Photo" or enter manually.',
      );
    }
  }, [locale, stopCameraSafely, waybillCameraErrorKind, waybillCameraStatus]);

  const handleStartCamera = () => {
    unlockPosAudio();
    setScanError(null);
    setShowMoreDetails(true);
    setScannerExpanded(true);
    setCameraActive(true);
  };

  const handleScanPhotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setScanError(null);
    setShowMoreDetails(true);
    setScannerExpanded(true);
    stopCameraSafely();
    try {
      const decoded = await decodeBarcodeFromFile(file);
      applyScannedCode(decoded);
    } catch {
      setScanError(
        locale === 'km'
          ? 'រកមិនឃើញបាកូដច្បាស់ក្នុងរូបថតនេះទេ។ សូមថតជិតបាកូដ ឬបញ្ចូលលេខប័ណ្ណដឹកដោយដៃ។'
          : 'Could not read a clear barcode from this photo. Try cropping closer to the barcode or enter AWB manually.',
      );
    }
  };

  const handleRefreshCandidates = async (override?: {
    search?: string;
    phone?: string;
    name?: string;
    codAmountKhr?: number;
    shipDate?: string;
  }) => {
    if (!accessToken) return;
    setLoadingCandidates(true);
    try {
      const qs = new URLSearchParams();
      const search = override?.search !== undefined ? override.search.trim() : invoiceSearchTerm.trim();
      const phone = override?.phone ?? recipientPhoneWaybill.trim();
      const name = override?.name ?? recipientNameWaybill.trim();
      const cod = override?.codAmountKhr ?? Math.max(0, Number(codAmountKhr) || 0);
      const sd = override?.shipDate ?? shipDate;
      if (search) qs.set('search', search);
      if (phone) qs.set('phone', phone);
      if (name) qs.set('name', name);
      if (cod > 0) qs.set('codAmountKhr', String(cod));
      if (sd) qs.set('shipDate', sd);

      const res = await apiFetch<{ ok: true; candidates: WaybillCandidateSale[] }>(
        `/api/shipments/match-candidates${qs.toString() ? `?${qs.toString()}` : ''}`,
        { accessToken, locale },
      );
      setCandidateSales(res.candidates ?? []);
    } catch {
      // Non-fatal: manual standalone entry still works
    } finally {
      setLoadingCandidates(false);
    }
  };

  const processAiPhotoFile = async (file: File) => {
    if (!accessToken) return;

    setError(null);
    setScanError(null);
    setPhotoUploadError(null);
    setAiExtracting(true);
    setPhotoUploading(true);
    try {
      await stopCameraSafely();
      const compressed = await compressWaybillPhotoForAi(file);
      setAiPreviewUrl(compressed.previewUrl);

      const targetSaleId = sale?.id ?? (selectedSaleId.trim() || null);
      const [extractResult, uploadResult] = await Promise.allSettled([
        apiFetch<{
          ok: true;
          extractionId?: string;
          minAiConfidenceThreshold?: number;
          extracted: ExtractedWaybillDraft;
          suggestedProviderId: string | null;
          suggestedProviderCode?: string | null;
          autoLinkEnabled?: boolean;
          candidateSales: WaybillCandidateSale[];
        }>('/api/shipments/extract-waybill', {
          method: 'POST',
          accessToken,
          locale,
          timeoutMs: 45_000,
          body: {
            imageBase64: compressed.imageBase64,
            mimeType: compressed.mimeType,
            shippingProviderId: shippingProviderId || undefined,
            providerCode: selectedProvider?.code || undefined,
          },
        }),
        uploadWaybillPhotoToPrivateStorage({
          compressed,
          accessToken,
          locale,
          entityId: targetSaleId,
          originalFilename: file.name,
        }),
      ]);

      if (uploadResult.status === 'fulfilled') {
        setWaybillImageFileId(uploadResult.value.fileId);
      } else {
        setPhotoUploadError(
          uploadResult.reason instanceof Error
            ? uploadResult.reason.message
            : messages.errors.INTERNAL_ERROR,
        );
      }

      if (extractResult.status !== 'fulfilled') {
        throw extractResult.reason;
      }

      const res = extractResult.value;
      const d = res.extracted;
      const threshold = res.minAiConfidenceThreshold ?? 0.7;
      setAiUsed(true);
      setExtractionId(res.extractionId ?? null);
      setMinAiConfidenceThreshold(threshold);
      setAiConfidence(d.confidence);
      setAiWarnings(d.warnings ?? []);
      setCandidateSales(res.candidateSales ?? []);
      const resolvedAutoLink =
        typeof res.autoLinkEnabled === 'boolean'
          ? res.autoLinkEnabled
          : (res.suggestedProviderCode ?? selectedProvider?.code ?? '').toUpperCase() === 'JTE';
      setLastExtractAutoLinkEnabled(resolvedAutoLink);

      if (res.suggestedProviderId && !isEditing) {
        setShippingProviderId(res.suggestedProviderId);
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(LAST_WAYBILL_PROVIDER_STORAGE_KEY, res.suggestedProviderId);
          } catch {
            // Ignore storage write failures
          }
        }
      }
      if (!isEditing) {
        if (d.awbNumber) setAwbNumber(d.awbNumber);
        if (d.barcodeTopAwb) setBarcodeTopAwb(d.barcodeTopAwb);
        if (d.barcodeBottomAwb) setBarcodeBottomAwb(d.barcodeBottomAwb);
      }
      if (d.senderPhoneWaybill) setSenderPhoneWaybill(d.senderPhoneWaybill);
      if (d.recipientPhoneWaybill) setRecipientPhoneWaybill(d.recipientPhoneWaybill);
      if (d.shipDate) setShipDate(d.shipDate);
      if (d.waybillSortingCode) setWaybillSortingCode(d.waybillSortingCode);
      setShippingFeePaymentType(d.shippingFeePaymentType);
      setAiExtractedCodKhr(Math.round(d.codAmountKhr ?? 0));
      if (!isSettled) {
        setDeliveryFeeKhr(String(Math.round(d.deliveryFeeKhr ?? 0)));
        if (isAdmin) {
          if (!sale || d.codAmountKhr > 0) {
            setCodAmountKhr(String(Math.round(d.codAmountKhr ?? 0)));
          }
        } else if (!sale && !selectedSaleId) {
          setCodAmountKhr(String(Math.round(d.codAmountKhr ?? 0)));
        }
      }
      if (d.weightKg !== null && d.weightKg !== undefined) {
        setWeightKg(String(d.weightKg));
      }
      if (d.recipientNameWaybill && !sale?.customer_name_snapshot) {
        setRecipientNameWaybill(d.recipientNameWaybill);
      } else if (d.recipientNameWaybill && !recipientNameWaybill.trim()) {
        setRecipientNameWaybill(d.recipientNameWaybill);
      }
      if (d.recipientAddressWaybill) setRecipientAddressWaybill(d.recipientAddressWaybill);
      if (d.deliveryBranch) setDeliveryBranch(d.deliveryBranch);
      if (d.branchPhone) setBranchPhone(d.branchPhone);
      if (d.courierFxRate) setCourierFxRate(String(d.courierFxRate));

      let autoMatchedSaleId = sale?.id ?? selectedSaleId;
      if (
        !sale &&
        !autoMatchedSaleId &&
        res.candidateSales?.length > 0 &&
        res.candidateSales[0]!.score >= 70
      ) {
        autoMatchedSaleId = res.candidateSales[0]!.saleId;
        setSelectedSaleId(autoMatchedSaleId);
        if (!isAdmin) {
          setCodAmountKhr(String(Math.round(Math.max(0, res.candidateSales[0]!.totalKhr))));
        }
      }

      const extractedTriple = validateWaybillTripleCheck({
        awbNumber: d.awbNumber,
        barcodeTopAwb: d.barcodeTopAwb,
        barcodeBottomAwb: d.barcodeBottomAwb,
      });
      const hasExtractedBarcodes = Boolean(
        extractedTriple.normalizedTop || extractedTriple.normalizedBottom,
      );
      if (!resolvedAutoLink) {
        setReviewStatus(d.confidence < threshold ? 'NEEDS_RESCAN' : 'DRAFT_AI');
      } else if (
        !hasExtractedBarcodes ||
        !extractedTriple.tripleCheckPassed ||
        d.confidence < threshold
      ) {
        setReviewStatus('NEEDS_RESCAN');
      } else if (autoMatchedSaleId) {
        setReviewStatus('LINKED');
      } else {
        setReviewStatus('DRAFT_AI');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setAiExtracting(false);
      setPhotoUploading(false);
    }
  };

  const handleManualPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !accessToken || photoUploading) return;
    setPhotoUploadError(null);
    setPhotoUploading(true);
    try {
      await stopCameraSafely();
      const compressed = await compressWaybillPhotoForAi(file);
      setAiPreviewUrl(compressed.previewUrl);
      const uploaded = await uploadWaybillPhotoToPrivateStorage({
        compressed,
        accessToken,
        locale,
        entityId: sale?.id ?? (selectedSaleId.trim() || null),
        originalFilename: file.name,
      });
      setWaybillImageFileId(uploaded.fileId);
    } catch (err) {
      setPhotoUploadError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setPhotoUploading(false);
    }
  };

  const handleAiPhotoExtract = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processAiPhotoFile(file);
  };

  const handlePhotoDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOverPhoto(false);
    if (aiExtracting || isSettled) return;
    const file = e.dataTransfer.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    await processAiPhotoFile(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);

    const normalizedAwb = normalizeAwbNumber(awbNumber);
    if (!normalizedAwb || normalizedAwb.length < 4) {
      setError(
        locale === 'km'
          ? 'សូមបញ្ចូលលេខបាកូដប័ណ្ណដឹកឱ្យបានត្រឹមត្រូវ។'
          : 'Please enter a valid barcode / AWB number.',
      );
      return;
    }

    const effectiveAwbPattern =
      selectedProvider?.awbPattern ??
      (selectedProvider?.code.toUpperCase() === 'JTE' ? '^J[0-9]{10,15}$' : null);

    if (!isValidAwbForProviderPattern(normalizedAwb, effectiveAwbPattern)) {
      setError(
        locale === 'km'
          ? `លេខបាកូដប័ណ្ណដឹកមិនត្រឹមត្រូវតាមទម្រង់កំណត់ (${effectiveAwbPattern}) សម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះទេ។`
          : `AWB number does not match the configured format (${effectiveAwbPattern}) for this courier.`,
      );
      return;
    }

    if (!tripleCheck.valid) {
      setError(messages.errors.WAYBILL_AWB_MISMATCH);
      return;
    }

    const effectiveSaleId = sale?.id ?? (selectedSaleId.trim() || null);
    if (!effectiveSaleId) {
      setError(messages.phase5.waybillLinkedInvoiceRequired);
      return;
    }

    setSubmitting(true);
    try {
      let savedShipment: CourierShipmentRecord;
      if (isEditing && initialShipment) {
        const payload: Record<string, unknown> = {
          waybillSortingCode: waybillSortingCode.trim() || null,
          fbPageName: fbPageName.trim() || null,
          shipDate,
          recipientNameWaybill: recipientNameWaybill.trim() || null,
          recipientPhoneWaybill: recipientPhoneWaybill.trim() || null,
          recipientAddressWaybill: recipientAddressWaybill.trim() || null,
          recipientFbName: recipientFbName.trim() || null,
          senderPhoneWaybill: senderPhoneWaybill.trim() || null,
          senderInfoWaybill: senderPhoneWaybill.trim() || initialShipment.senderInfoWaybill || null,
          deliveryBranch: deliveryBranch.trim() || null,
          branchPhone: branchPhone.trim() || null,
          shippingFeePaymentType,
          weightKg: weightKg.trim() === '' ? null : Number(weightKg),
          notes: notes.trim() || null,
        };
        if (isAdmin) {
          payload.reviewStatus = reviewStatus;
        }
        if (!isSettled) {
          payload.courierFxRate = courierFxRate.trim() === '' ? null : Number(courierFxRate);
          payload.payoutDate = payoutDate.trim() || null;
          if (isAdmin && reconciliationStatus !== initialShipment.reconciliationStatus) {
            payload.reconciliationStatus = reconciliationStatus;
          }
          payload.deliveryFeeKhr = Math.max(0, Math.round(Number(deliveryFeeKhr) || 0));
          const roundedCod = Math.max(0, Math.round(Number(codAmountKhr) || 0));
          if (
            isAdmin &&
            (roundedCod !== Math.round(initialShipment.codAmountKhr ?? 0) ||
              (!sale && effectiveSaleId !== (initialShipment.saleId ?? null)))
          ) {
            payload.codAmountKhr = roundedCod;
          }
          if (isAdmin && overrideCodAmountReason.trim()) {
            payload.overrideCodAmountReason = overrideCodAmountReason.trim();
          }
          if (!sale) {
            payload.saleId = effectiveSaleId;
          }
          if (waybillImageFileId !== (initialShipment.waybillImageFileId ?? null)) {
            payload.waybillImageFileId = waybillImageFileId;
          }
        }
        const res = await apiFetch<{ ok: true; shipment: CourierShipmentRecord }>(
          `/api/shipments/${initialShipment.id}`,
          {
            method: 'PATCH',
            accessToken,
            locale,
            body: payload,
          },
        );
        savedShipment = res.shipment;
      } else {
        const hasBarcodes = Boolean(barcodeTopAwb.trim() || barcodeBottomAwb.trim());
        const resolvedReviewStatus: WaybillReviewStatus = aiUsed
          ? !effectiveAutoLinkEnabled
            ? (aiConfidence ?? 0) < minAiConfidenceThreshold
              ? 'NEEDS_RESCAN'
              : 'DRAFT_AI'
            : !hasBarcodes ||
                !tripleCheck.tripleCheckPassed ||
                (aiConfidence ?? 0) < minAiConfidenceThreshold
              ? 'NEEDS_RESCAN'
              : 'LINKED'
          : usedScanner
            ? !effectiveAutoLinkEnabled
              ? 'DRAFT_AI'
              : !hasBarcodes || !tripleCheck.tripleCheckPassed
                ? 'NEEDS_RESCAN'
                : isAdmin && (reviewStatus === 'DRAFT_AI' || reviewStatus === 'NEEDS_RESCAN')
                  ? reviewStatus
                  : 'LINKED'
            : isAdmin && (reviewStatus === 'DRAFT_AI' || reviewStatus === 'NEEDS_RESCAN')
              ? reviewStatus
              : 'LINKED';

        const submittedCodAmountKhr =
          !isAdmin && expectedSaleCodKhr !== null
            ? expectedSaleCodKhr
            : Math.max(0, Math.round(Number(codAmountKhr) || 0));

        const res = await apiFetch<{ ok: true; shipment: CourierShipmentRecord }>('/api/shipments', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            shippingProviderId,
            awbPattern: effectiveAwbPattern,
            saleId: effectiveSaleId,
            awbNumber: normalizedAwb,
            barcodeTopAwb: barcodeTopAwb.trim() ? normalizeAwbNumber(barcodeTopAwb) : '',
            barcodeBottomAwb: barcodeBottomAwb.trim() ? normalizeAwbNumber(barcodeBottomAwb) : '',
            waybillSortingCode: waybillSortingCode.trim(),
            fbPageName: fbPageName.trim(),
            shipDate,
            shippingFeePaymentType,
            deliveryFeeKhr: Math.max(0, Math.round(Number(deliveryFeeKhr) || 0)),
            codAmountKhr: submittedCodAmountKhr,
            ...(isAdmin && overrideCodAmountReason.trim()
              ? { overrideCodAmountReason: overrideCodAmountReason.trim() }
              : {}),
            weightKg: weightKg.trim() === '' ? null : Number(weightKg),
            recipientNameWaybill: recipientNameWaybill.trim(),
            recipientPhoneWaybill: recipientPhoneWaybill.trim(),
            recipientAddressWaybill: recipientAddressWaybill.trim(),
            recipientFbName: recipientFbName.trim(),
            senderPhoneWaybill: senderPhoneWaybill.trim(),
            senderInfoWaybill: senderPhoneWaybill.trim(),
            deliveryBranch: deliveryBranch.trim(),
            branchPhone: branchPhone.trim(),
            courierFxRate: courierFxRate.trim() === '' ? null : Number(courierFxRate),
            payoutDate: payoutDate.trim() || null,
            reviewStatus: resolvedReviewStatus,
            source: aiUsed ? 'AI' : usedScanner ? 'SCAN' : 'MANUAL',
            ...(aiUsed && extractionId ? { extractionId } : {}),
            ...(waybillImageFileId ? { waybillImageFileId } : {}),
            notes: notes.trim(),
          },
        });
        savedShipment = res.shipment;
      }

      await stopCameraSafely();
      await onSaved(savedShipment);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRejectWaybill = async () => {
    if (!accessToken || !initialShipment || isSettled) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ ok: true; shipment: CourierShipmentRecord }>(
        `/api/shipments/${initialShipment.id}`,
        {
          method: 'PATCH',
          accessToken,
          locale,
          body: { reviewStatus: 'REJECTED' },
        },
      );
      await stopCameraSafely();
      await onSaved(res.shipment);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const canApprovePendingWaybill = Boolean(
    isEditing &&
      !isSettled &&
      initialShipment &&
      (canApproveVariance || isAdmin) &&
      (initialShipment.reviewStatus === 'DRAFT_AI' ||
        initialShipment.reviewStatus === 'NEEDS_RESCAN'),
  );

  const handleApproveWaybill = async () => {
    if (!accessToken || !initialShipment || isSettled || !canApprovePendingWaybill) return;
    setError(null);
    const effectiveSaleId = sale?.id ?? (selectedSaleId.trim() || null);
    if (!effectiveSaleId) {
      setError(messages.phase5.waybillLinkedInvoiceRequired);
      return;
    }
    setSubmitting(true);
    try {
      const nextReviewStatus: WaybillReviewStatus = 'LINKED';
      const payload: Record<string, unknown> = {
        reviewStatus: nextReviewStatus,
      };
      if (!sale && effectiveSaleId !== (initialShipment.saleId ?? null)) {
        payload.saleId = effectiveSaleId;
      }

      const res = await apiFetch<{ ok: true; shipment: CourierShipmentRecord }>(
        `/api/shipments/${initialShipment.id}`,
        {
          method: 'PATCH',
          accessToken,
          locale,
          body: payload,
        },
      );
      await stopCameraSafely();
      await onSaved(res.shipment);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const effectiveProviderPattern =
    selectedProvider?.awbPattern ??
    (selectedProvider?.code.toUpperCase() === 'JTE' ? '^J[0-9]{10,15}$' : null);
  const jtFormatWarn =
    Boolean(effectiveProviderPattern) &&
    awbNumber.trim().length >= 4 &&
    !isValidAwbForProviderPattern(awbNumber, effectiveProviderPattern);

  const previewSaleId = sale?.id ?? (selectedSaleId.trim() || null);
  const hasAnyBarcode = Boolean(barcodeTopAwb.trim() || barcodeBottomAwb.trim());
  const aiConfidenceMeetsThreshold =
    aiConfidence !== null && aiConfidence >= minAiConfidenceThreshold;
  const aiNeedsAttention =
    aiUsed &&
    (effectiveAutoLinkEnabled
      ? !hasAnyBarcode || !tripleCheck.tripleCheckPassed || !aiConfidenceMeetsThreshold
      : !aiConfidenceMeetsThreshold);
  const scannerNeedsAttention =
    !aiUsed &&
    usedScanner &&
    effectiveAutoLinkEnabled &&
    (!hasAnyBarcode || !tripleCheck.tripleCheckPassed);
  const predictedReviewStatus: WaybillReviewStatus = isEditing
    ? reviewStatus
    : aiNeedsAttention || scannerNeedsAttention
      ? 'NEEDS_RESCAN'
      : (aiUsed || usedScanner) && !effectiveAutoLinkEnabled
        ? 'DRAFT_AI'
        : aiUsed && !previewSaleId
          ? 'DRAFT_AI'
          : previewSaleId
            ? 'LINKED'
            : 'APPROVED';
  const derivedPreview = deriveCourierDisplayStatus({
    deliveryStatus: sale?.delivery_status ?? initialShipment?.saleDeliveryStatus ?? null,
    reviewStatus: predictedReviewStatus,
    reconciliationStatus: isEditing ? reconciliationStatus : 'UNRECONCILED',
    saleStatus: previewSaleId ? (sale?.status ?? initialShipment?.saleStatus ?? 'COD') : null,
    saleId: previewSaleId,
    codAmountKhr: numericCodKhr,
  });
  const derivedStatusText = getCourierDisplayLabel(derivedPreview, locale);
  const derivedReasonText = getCourierAttentionReasonLabel(derivedPreview, locale);
  const aiExtractedDiffersFromInvoice =
    !isAdmin &&
    aiExtractedCodKhr !== null &&
    expectedSaleCodKhr !== null &&
    Boolean(previewSaleId) &&
    Math.abs(aiExtractedCodKhr - expectedSaleCodKhr) > activeToleranceKhr;

  const selectedCandidate = candidateSales.find((c) => c.saleId === selectedSaleId) ?? null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 sm:p-4">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <ScanBarcode className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
              <span className="truncate">{messages.phase5.waybillModalTitle}</span>
            </h3>
            {sale ? (
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums truncate">
                {sale.invoice_number} · {sale.customer_name_snapshot} ·{' '}
                {formatMoney(Number(sale.total_usd), 'USD')}
              </p>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {locale === 'km'
                  ? 'ថត ឬផ្ទុកឡើងរូបប័ណ្ណដឹកជញ្ជូន ដើម្បីបំពេញ ៦ ចំណុចដោយស្វ័យប្រវត្តិ'
                  : 'Upload a waybill photo — AI auto-fills the 6 core fields for review'}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              void stopCameraSafely();
              onClose();
            }}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {isSettled && (
          <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-800 dark:text-emerald-300">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>
              {locale === 'km'
                ? 'ប័ណ្ណនេះត្រូវបានទូទាត់រួចហើយ — ទឹកប្រាក់ត្រូវប្រមូល និងថ្លៃសេវាមិនអាចកែប្រែបានទេ។'
                : 'This shipment is SETTLED — COD, fee amounts, and active status are locked.'}
            </span>
          </div>
        )}

        {/* Split Main Workspace: Left Photo Upload/AI | Right 6 Core Fields */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
          {/* Left Column: Photo Upload + Preview + AI Status */}
          {!isSettled && (
            <div className="md:col-span-5 space-y-2.5">
              {/* Courier Provider selector visible BEFORE photo scan */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-1.5">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {messages.phase5.courierProviderLabel} *
                  </span>
                  <select
                    required
                    disabled={isEditing}
                    value={shippingProviderId}
                    onChange={(e) => handleProviderChange(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs disabled:opacity-60"
                  >
                    {couriers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} · {locale === 'km' ? c.nameKm : c.nameEn}
                      </option>
                    ))}
                  </select>
                </label>
                {!effectiveAutoLinkEnabled && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    {locale === 'km'
                      ? 'ក្រុមហ៊ុនដឹកជញ្ជូននេះនឹងរក្សាទុកការស្កេន AI ជា DRAFT_AI ដើម្បីត្រួតពិនិត្យមុនភ្ជាប់ដោយស្វ័យប្រវត្តិ។'
                      : 'AI scans for this courier save as DRAFT_AI for verification rather than auto-linking.'}
                  </p>
                )}
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverPhoto(true);
                }}
                onDragLeave={() => setDragOverPhoto(false)}
                onDrop={(e) => void handlePhotoDrop(e)}
                className={`rounded-xl border transition-colors p-3.5 space-y-3 ${
                  dragOverPhoto
                    ? 'border-teal-500 bg-teal-50/70 dark:bg-teal-950/30'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    <span>{messages.phase5.aiScanWaybillBtn}</span>
                  </span>
                  {aiConfidence !== null && (
                    <span
                      className={`text-[11px] font-semibold tabular-nums ${
                        aiConfidence >= 0.8
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : aiConfidence >= 0.6
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {Math.round(aiConfidence * 100)}%
                    </span>
                  )}
                </div>

                {aiPreviewUrl ? (
                  <div className="relative group rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-900/5">
                    <img
                      src={aiPreviewUrl}
                      alt="Waybill preview"
                      referrerPolicy="no-referrer"
                      onClick={() => setZoomPhotoOpen(true)}
                      className="w-full h-44 object-contain bg-slate-100 dark:bg-slate-950 cursor-zoom-in"
                    />
                    <button
                      type="button"
                      onClick={() => setZoomPhotoOpen(true)}
                      className="absolute bottom-2 right-2 p-1.5 rounded-lg bg-slate-900/75 text-white text-[11px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                    {(aiExtracting || photoUploading) && (
                      <div className="absolute inset-0 bg-slate-950/55 flex flex-col items-center justify-center gap-2 text-white text-xs">
                        <Loader2 className="w-5 h-5 animate-spin" />
                        <span>
                          {aiExtracting
                            ? messages.phase5.aiExtracting
                            : messages.phase5.waybillPhotoUploading}
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={aiExtracting || photoUploading}
                    onClick={() => aiPhotoInputRef.current?.click()}
                    className="w-full py-7 px-3 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 hover:border-teal-500 dark:hover:border-teal-500 bg-white dark:bg-slate-900 flex flex-col items-center justify-center gap-2 text-center cursor-pointer transition-colors disabled:opacity-60"
                  >
                    {aiExtracting || photoUploading ? (
                      <Loader2 className="w-6 h-6 animate-spin text-teal-700 dark:text-teal-400" />
                    ) : (
                      <Upload className="w-6 h-6 text-teal-700 dark:text-teal-400" />
                    )}
                    <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                      {aiExtracting
                        ? messages.phase5.aiExtracting
                        : photoUploading
                          ? messages.phase5.waybillPhotoUploading
                          : locale === 'km'
                            ? 'ចុចផ្ទុកឡើង ឬអូសរូបប័ណ្ណមកទីនេះ'
                            : 'Click to upload or drop waybill photo'}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      JPG · PNG · WEBP
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={aiExtracting || photoUploading}
                  onClick={() => aiPhotoInputRef.current?.click()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {aiExtracting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Camera className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {aiExtracting
                      ? messages.phase5.aiExtracting
                      : aiPreviewUrl
                        ? locale === 'km'
                          ? 'ស្កេនរូបថ្មីម្តងទៀត'
                          : 'Re-scan Another Photo'
                        : messages.phase5.aiScanWaybillBtn}
                  </span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={aiExtracting || photoUploading}
                    onClick={() => manualPhotoInputRef.current?.click()}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 text-slate-700 dark:text-slate-200 text-[11px] font-medium cursor-pointer"
                  >
                    {photoUploading && !aiExtracting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ImageUp className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {photoUploading && !aiExtracting
                        ? messages.phase5.waybillPhotoUploading
                        : waybillImageFileId
                          ? messages.phase5.waybillPhotoReplaceBtn
                          : messages.phase5.waybillPhotoAttachBtn}
                    </span>
                  </button>
                  {(aiPreviewUrl || waybillImageFileId) && (
                    <button
                      type="button"
                      disabled={aiExtracting || photoUploading}
                      onClick={() => {
                        setAiPreviewUrl(null);
                        setWaybillImageFileId(null);
                        setZoomPhotoOpen(false);
                        setPhotoUploadError(null);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-[11px] font-medium cursor-pointer disabled:opacity-60"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{messages.phase5.waybillPhotoRemoveBtn}</span>
                    </button>
                  )}
                </div>
                <input
                  ref={aiPhotoInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/*"
                  capture="environment"
                  onChange={(e) => void handleAiPhotoExtract(e)}
                  className="hidden"
                />
                <input
                  ref={manualPhotoInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/*"
                  capture="environment"
                  onChange={(e) => void handleManualPhotoUpload(e)}
                  className="hidden"
                />

                {waybillImageFileId && (
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{messages.phase5.waybillPhotoLabel}</span>
                  </p>
                )}
                {photoUploadError && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    {photoUploadError}
                  </p>
                )}

                {aiExtracting && (
                  <div className="space-y-1.5 animate-pulse">
                    <div className="h-2.5 bg-slate-200 dark:bg-slate-800 rounded w-3/4" />
                    <div className="h-2.5 bg-slate-200 dark:bg-slate-800 rounded w-1/2" />
                  </div>
                )}

                {aiWarnings.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-[11px] text-amber-800 dark:text-amber-200 space-y-1">
                    <p className="font-semibold">{messages.phase5.aiWarningsTitle}</p>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {aiWarnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Right Column: 6 Core Fields */}
          <div className={`${isSettled ? 'md:col-span-12' : 'md:col-span-7'} space-y-3`}>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {messages.phase5.waybill6FieldsTitle}
                </h4>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {selectedProvider ? selectedProvider.code : 'JTE'}
                </span>
              </div>

              {/* 1. Barcode / AWB Number + 6. Ship Date */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.awbNumberLabel}
                  </span>
                  <input
                    required
                    disabled={isEditing}
                    value={awbNumber}
                    onChange={(e) => setAwbNumber(e.target.value.toUpperCase())}
                    placeholder={isJteProvider ? 'J01438165915' : 'AWB / Receipt No.'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs disabled:opacity-60"
                  />
                  {jtFormatWarn && (
                    <span className="block text-[11px] text-amber-600 dark:text-amber-400">
                      {locale === 'km'
                        ? `លេខប័ណ្ណដឹកត្រូវតែត្រូវតាមទម្រង់ ${effectiveProviderPattern}`
                        : `AWB must match ${effectiveProviderPattern}`}
                    </span>
                  )}
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.shipDateLabel} *
                  </span>
                  <input
                    type="date"
                    required
                    value={shipDate}
                    onChange={(e) => setShipDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
              </div>

              {/* 2. Sender Phone + 3. Recipient Phone */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.senderPhoneLabel}
                  </span>
                  <input
                    value={senderPhoneWaybill}
                    onChange={(e) => setSenderPhoneWaybill(e.target.value)}
                    placeholder="012 345 678"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.recipientPhoneLabel}
                  </span>
                  <input
                    value={recipientPhoneWaybill}
                    onChange={(e) => setRecipientPhoneWaybill(e.target.value)}
                    placeholder="092 741 806"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
              </div>

              {/* 4. COD Amount + 5. Service / Delivery Fee */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.codAmountKhrLabel}
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="100"
                    disabled={isSettled || (!isAdmin && Boolean(previewSaleId))}
                    value={codAmountKhr}
                    onChange={(e) => setCodAmountKhr(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums disabled:opacity-60"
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
                    disabled={isSettled}
                    value={deliveryFeeKhr}
                    onChange={(e) => setDeliveryFeeKhr(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums disabled:opacity-60"
                  />
                </label>
              </div>

              {/* Recipient Name & Facebook Name */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.recipientNameLabel}
                  </span>
                  <input
                    value={recipientNameWaybill}
                    onChange={(e) => setRecipientNameWaybill(e.target.value)}
                    placeholder={locale === 'km' ? 'ឈ្មោះអ្នកទទួល' : 'Recipient name'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {messages.phase5.recipientFbNameLabel}
                  </span>
                  <input
                    value={recipientFbName}
                    onChange={(e) => setRecipientFbName(e.target.value)}
                    placeholder={locale === 'km' ? 'ឈ្មោះគណនីសង្គមអ្នកទទួល' : 'Recipient FB name'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>
              </div>

              {aiExtractedDiffersFromInvoice && (
                <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-[11px] text-amber-800 dark:text-amber-200">
                  {locale === 'km'
                    ? `តម្លៃត្រូវប្រមូលដែលស្កេនបាន (${aiExtractedCodKhr?.toLocaleString()}៛) ខុសពីវិក្កយបត្រ (${(expectedSaleCodKhr ?? 0).toLocaleString()}៛) — សូមផ្ទៀងផ្ទាត់ថាបានជ្រើសវិក្កយបត្រត្រឹមត្រូវ។`
                    : `AI read ${aiExtractedCodKhr?.toLocaleString()} KHR COD on label vs invoice ${(expectedSaleCodKhr ?? 0).toLocaleString()} KHR — verify the linked invoice.`}
                </div>
              )}

              {isAdmin && codDiffersBeyondTolerance && !isSettled && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/25 p-2.5 space-y-1.5">
                  <p className="text-[11px] font-medium text-amber-800 dark:text-amber-200">
                    {locale === 'km'
                      ? `ទឹកប្រាក់ត្រូវប្រមូល (${Math.round(numericCodKhr).toLocaleString()}៛) ខុសពីវិក្កយបត្រ (${(expectedSaleCodKhr ?? 0).toLocaleString()}៛) — ត្រូវការមូលហេតុ`
                      : `COD (${Math.round(numericCodKhr).toLocaleString()} KHR) differs from invoice (${(expectedSaleCodKhr ?? 0).toLocaleString()} KHR) — override reason required`}
                  </p>
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={300}
                    value={overrideCodAmountReason}
                    onChange={(e) => setOverrideCodAmountReason(e.target.value)}
                    placeholder={
                      locale === 'km'
                        ? 'មូលហេតុកែប្រែទឹកប្រាក់ត្រូវប្រមូល...'
                        : 'Reason for overriding invoice COD amount...'
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-950 text-xs"
                  />
                </div>
              )}
            </div>

            {/* Compact Fee & Derived Status Summary Strip */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
              <div className="flex items-center gap-2 min-w-0">
                {derivedPreview.status === 'NEEDS_ATTENTION' ? (
                  <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                )}
                <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                  {messages.phase5.waybillSingleStatusLabel}: {derivedStatusText}
                  {derivedPreview.status === 'NEEDS_ATTENTION' && derivedReasonText
                    ? ` · ${derivedReasonText}`
                    : ''}
                </span>
              </div>
              <div className="text-slate-600 dark:text-slate-400">
                <span>
                  {locale === 'km' ? 'សេវា 1%' : 'Fee 1%'}: {expectedFeeKhr.toLocaleString()}៛
                </span>
                {' · '}
                <span className="font-semibold text-teal-700 dark:text-teal-300">
                  {locale === 'km' ? 'សុទ្ធ' : 'Net'}: {netPayoutKhr.toLocaleString()}៛
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* COD Invoice Picker (when modal opened standalone / without pre-selected sale) */}
        {!sale && !isSettled && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                <span>{messages.phase5.candidateInvoicesTitle} *</span>
              </span>
              {!selectedSaleId && (
                <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                  {messages.phase5.waybillLinkedInvoiceRequired}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  value={invoiceSearchTerm}
                  onChange={(e) => setInvoiceSearchTerm(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleRefreshCandidates({ search: invoiceSearchTerm });
                    }
                  }}
                  placeholder={messages.phase5.searchCodInvoicePlaceholder}
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
              </div>
              <button
                type="button"
                disabled={loadingCandidates}
                onClick={() => void handleRefreshCandidates({ search: invoiceSearchTerm })}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer disabled:opacity-60"
              >
                {loadingCandidates
                  ? messages.controls.checking
                  : locale === 'km'
                    ? 'ស្វែងរកវិក្កយបត្រ'
                    : 'Find Invoice'}
              </button>
            </div>

            {selectedSaleId && (
              <p className="text-[11px] text-teal-700 dark:text-teal-300 font-medium tabular-nums">
                {messages.phase5.linkedInvoiceLabel}:{' '}
                {selectedCandidate
                  ? `${selectedCandidate.invoiceNumber} · ${selectedCandidate.customerName || (locale === 'km' ? 'អតិថិជនទូទៅ' : 'Walk-in')}`
                  : initialShipment?.invoiceNumber ?? selectedSaleId}
              </p>
            )}

            {candidateSales.length > 0 ? (
              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {candidateSales.map((cand) => {
                  const isSelected = selectedSaleId === cand.saleId;
                  return (
                    <button
                      key={cand.saleId}
                      type="button"
                      onClick={() => {
                        setSelectedSaleId(cand.saleId);
                        if (!isAdmin) {
                          setCodAmountKhr(String(Math.round(Math.max(0, cand.totalKhr))));
                        }
                        if (!recipientPhoneWaybill.trim() && cand.customerPhone) {
                          setRecipientPhoneWaybill(cand.customerPhone);
                        }
                        if (!recipientNameWaybill.trim() && cand.customerName) {
                          setRecipientNameWaybill(cand.customerName);
                        }
                        if (!aiUsed || (!aiNeedsAttention && !scannerNeedsAttention)) {
                          setReviewStatus('LINKED');
                        }
                      }}
                      className={`w-full text-left px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        isSelected
                          ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/40 text-teal-900 dark:text-teal-100'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="font-mono font-semibold truncate">
                          {cand.invoiceNumber} · {cand.customerName || (locale === 'km' ? 'អតិថិជនទូទៅ' : 'Walk-in')}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                          {cand.customerPhone || '—'} · {Math.round(cand.totalKhr).toLocaleString()}៛ (
                          {formatMoney(cand.totalUsd, 'USD')})
                        </p>
                      </div>
                      <span className="text-[11px] font-semibold text-teal-700 dark:text-teal-300 shrink-0 tabular-nums">
                        {cand.score > 0 ? `${cand.score}%` : locale === 'km' ? 'ជ្រើស' : 'Select'}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {messages.phase5.noCandidateMatches}
              </p>
            )}
          </div>
        )}

        {/* Collapsed Advanced Courier Details Accordion */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
          <button
            type="button"
            onClick={() => setShowMoreDetails((prev) => !prev)}
            className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
          >
            <span>{messages.phase5.advancedCourierDetailsToggle}</span>
            {showMoreDetails ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </button>

          {showMoreDetails && (
            <div className="px-3.5 pb-3.5 pt-2 space-y-3 border-t border-slate-200 dark:border-slate-800">
              {/* Fee Payment Type (provider selector shown above photo scanner) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <span className="text-xs font-medium block text-slate-600 dark:text-slate-400">
                    {messages.phase5.courierProviderLabel}
                  </span>
                  <div className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-300">
                    {selectedProvider
                      ? `${selectedProvider.code} · ${locale === 'km' ? selectedProvider.nameKm : selectedProvider.nameEn}`
                      : '—'}
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.phase5.feePaymentTypeLabel}</span>
                  <select
                    value={shippingFeePaymentType}
                    onChange={(e) =>
                      setShippingFeePaymentType(e.target.value as CourierFeePaymentType)
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="PP_CASH">
                      {locale === 'km' ? 'អ្នកផ្ញើបង់ជាសាច់ប្រាក់មុន' : 'PP_CASH (Sender Prepaid Cash)'}
                    </option>
                    <option value="PP_PM">
                      {locale === 'km' ? 'អ្នកផ្ញើបង់តាមគណនីប្រចាំខែ' : 'PP_PM (Sender Monthly Account)'}
                    </option>
                    <option value="CC_CASH">
                      {locale === 'km' ? 'អ្នកទទួលបង់ថ្លៃដឹកពេលទទួល' : 'CC_CASH (Recipient Collect Fee)'}
                    </option>
                    <option value="OTHER">
                      {locale === 'km' ? 'ផ្សេងៗ' : 'OTHER'}
                    </option>
                  </select>
                </label>
              </div>

              {/* Dual-Barcode Verification Tools */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setScannerExpanded((prev) => !prev)}
                    className="text-xs font-semibold text-teal-700 dark:text-teal-400 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ScanBarcode className="w-3.5 h-3.5" />
                    <span>{messages.phase5.scanBarcodeTitle}</span>
                  </button>

                  {!isEditing && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setScanTarget('top')}
                        className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer border ${
                          scanTarget === 'top'
                            ? 'bg-teal-700 text-white border-teal-700'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {messages.phase5.scanTargetTop}
                      </button>
                      <button
                        type="button"
                        onClick={() => setScanTarget('bottom')}
                        className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer border ${
                          scanTarget === 'bottom'
                            ? 'bg-teal-700 text-white border-teal-700'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {messages.phase5.scanTargetBottom}
                      </button>
                      {cameraActive ? (
                        <button
                          type="button"
                          onClick={stopCameraSafely}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-700 text-white text-[11px] font-medium cursor-pointer"
                        >
                          <CameraOff className="w-3 h-3" />
                          <span>{messages.phase5.scanCameraStop}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleStartCamera}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 dark:bg-slate-700 text-white text-[11px] font-medium cursor-pointer"
                        >
                          <Camera className="w-3 h-3" />
                          <span>{messages.phase5.scanCameraStart}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-[11px] font-medium cursor-pointer"
                      >
                        <ImageUp className="w-3 h-3" />
                        <span>{messages.phase5.scanImageBtn}</span>
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={(e) => void handleScanPhotoFile(e)}
                        className="hidden"
                      />
                    </div>
                  )}
                </div>

                {cameraActive && (
                  <div
                    ref={scannerContainerRef}
                    className="relative w-full h-52 sm:h-60 overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700 bg-black flex items-center justify-center"
                  >
                    <video
                      ref={scannerVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover"
                    />

                    {waybillCameraStatus === 'ACTIVE' && (
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-4">
                        <div className="relative w-[88%] max-w-[300px] h-24 rounded-lg border border-teal-400/80 shadow-[0_0_0_9999px_rgba(2,6,23,0.42)]">
                          <span className="absolute inset-x-2 top-1/2 -translate-y-1/2 h-0.5 bg-teal-400/85 motion-safe:animate-pulse" />
                        </div>
                      </div>
                    )}

                    {waybillCameraStatus === 'STARTING' && (
                      <div className="absolute inset-0 bg-slate-950/90 flex flex-col items-center justify-center gap-2 text-white text-xs">
                        <Loader2 className="w-5 h-5 animate-spin text-teal-400" />
                        <span>{locale === 'km' ? 'កំពុងបើកកាមេរ៉ា...' : 'Starting camera...'}</span>
                      </div>
                    )}

                    {waybillCameraStatus === 'NEEDS_PLAY' && (
                      <div className="absolute inset-0 bg-slate-950/90 flex flex-col items-center justify-center gap-2 p-4 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            unlockPosAudio();
                            void resumeWaybillPlayback();
                          }}
                          className="min-h-[40px] px-4 py-2 rounded-lg bg-[#087F75] hover:bg-[#06685F] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>
                            {locale === 'km' ? 'ចុចដើម្បីបើករូបភាពកាមេរ៉ា' : 'Tap to Start Camera Video'}
                          </span>
                        </button>
                      </div>
                    )}

                    <div className="absolute top-2 right-2 z-10 flex items-center gap-1.5">
                      {waybillTorchSupported && (
                        <button
                          type="button"
                          onClick={() => void toggleWaybillTorch()}
                          aria-label={locale === 'km' ? 'បើក/បិទភ្លើងហ្វ្លាស' : 'Toggle flashlight'}
                          className={`min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-lg border cursor-pointer ${
                            waybillTorchOn
                              ? 'bg-amber-500 border-amber-400 text-slate-950'
                              : 'bg-black/60 border-white/20 text-white'
                          }`}
                        >
                          {waybillTorchOn ? (
                            <Flashlight className="w-3.5 h-3.5" />
                          ) : (
                            <FlashlightOff className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={switchWaybillCamera}
                        aria-label={locale === 'km' ? 'ប្តូរកាមេរ៉ា' : 'Switch camera'}
                        className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-lg bg-black/60 border border-white/20 text-white cursor-pointer"
                      >
                        <SwitchCamera className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {scanError && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">{scanError}</p>
                )}

                {(scannerExpanded || !isEditing || barcodeTopAwb || barcodeBottomAwb) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                        {messages.phase5.scanTargetTop}
                      </span>
                      <input
                        value={barcodeTopAwb}
                        disabled={isEditing}
                        onChange={(e) => {
                          const val = e.target.value;
                          setBarcodeTopAwb(val);
                          if (!awbNumber.trim() && val.trim()) {
                            setAwbNumber(normalizeAwbNumber(val));
                          }
                        }}
                        placeholder={isJteProvider ? 'J01438165915' : 'AWB / Receipt No.'}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs disabled:opacity-60"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                        {messages.phase5.scanTargetBottom}
                      </span>
                      <input
                        value={barcodeBottomAwb}
                        disabled={isEditing}
                        onChange={(e) => {
                          const val = e.target.value;
                          setBarcodeBottomAwb(val);
                          if (!awbNumber.trim() && val.trim()) {
                            setAwbNumber(normalizeAwbNumber(val));
                          }
                        }}
                        placeholder={isJteProvider ? 'J01438165915' : 'AWB / Receipt No.'}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs disabled:opacity-60"
                      />
                    </label>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.phase5.billNoLabel}</span>
                  <input
                    value={waybillSortingCode}
                    onChange={(e) => setWaybillSortingCode(e.target.value.toUpperCase())}
                    placeholder="A21-185-203"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.phase5.fbPageLabel}</span>
                  <input
                    value={fbPageName}
                    onChange={(e) => setFbPageName(e.target.value)}
                    placeholder="RetailPro Official Page"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.phase5.branchLabel}</span>
                  <input
                    value={deliveryBranch}
                    onChange={(e) => setDeliveryBranch(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.phase5.branchPhoneLabel}</span>
                  <input
                    value={branchPhone}
                    onChange={(e) => setBranchPhone(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.phase5.weightKgLabel}</span>
                  <input
                    type="number"
                    min={0}
                    step="0.1"
                    value={weightKg}
                    onChange={(e) => setWeightKg(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.phase5.courierFxRateLabel}</span>
                  <input
                    type="number"
                    min={1000}
                    step="1"
                    value={courierFxRate}
                    onChange={(e) => setCourierFxRate(e.target.value)}
                    placeholder="4100"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">{messages.phase5.payoutDateLabel}</span>
                  <input
                    type="date"
                    value={payoutDate}
                    onChange={(e) => setPayoutDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'កំណត់ចំណាំ' : 'Notes'}
                  </span>
                  <input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </label>
              </div>
            </div>
          )}
        </div>

        {isAdmin && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium">{messages.phase5.reviewStatusLabel}</span>
              <select
                disabled={isSettled}
                value={reviewStatus}
                onChange={(e) => setReviewStatus(e.target.value as WaybillReviewStatus)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs disabled:opacity-60"
              >
                <option value="LINKED">{locale === 'km' ? 'បានភ្ជាប់វិក្កយបត្រ' : 'LINKED'}</option>
                <option value="APPROVED">{locale === 'km' ? 'បានអនុម័ត' : 'APPROVED'}</option>
                <option value="DRAFT_AI">{locale === 'km' ? 'ព្រាងស្វ័យប្រវត្តិ' : 'DRAFT_AI'}</option>
                <option value="NEEDS_RESCAN">{locale === 'km' ? 'ត្រូវស្កេនម្តងទៀត' : 'NEEDS_RESCAN'}</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ស្ថានភាពផ្ទៀងផ្ទាត់' : 'Reconciliation Status'}
              </span>
              <select
                disabled={!isEditing || isSettled}
                value={isEditing ? reconciliationStatus : 'UNRECONCILED'}
                onChange={(e) =>
                  setReconciliationStatus(e.target.value as ShipmentReconciliationStatus)
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs disabled:opacity-60"
              >
                <option value="UNRECONCILED">{locale === 'km' ? 'មិនទាន់ផ្ទៀងផ្ទាត់' : 'UNRECONCILED'}</option>
                <option value="VARIANCE_FLAGGED">{locale === 'km' ? 'មានភាពខុសគ្នា' : 'VARIANCE_FLAGGED'}</option>
                <option value="MATCHED">{locale === 'km' ? 'ត្រូវគ្នា' : 'MATCHED'}</option>
                <option value="DISPUTED">{locale === 'km' ? 'កំពុងតវ៉ា' : 'DISPUTED'}</option>
                {isSettled && (
                  <option value="SETTLED">{locale === 'km' ? 'ទូទាត់រួច' : 'SETTLED'}</option>
                )}
              </select>
            </label>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div>
            {isEditing && !isSettled && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleRejectWaybill()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-200 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium cursor-pointer disabled:opacity-60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{locale === 'km' ? 'ផ្តាច់ប័ណ្ណនេះ' : 'Detach / Reject Waybill'}</span>
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void stopCameraSafely();
                onClose();
              }}
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
            {canApprovePendingWaybill && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleApproveWaybill()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-700 hover:bg-indigo-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{messages.phase5.approveWaybillBtn}</span>
              </button>
            )}
            <button
              type="submit"
              disabled={submitting || !tripleCheck.valid || !shippingProviderId}
              className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
            >
              {submitting ? messages.controls.checking : messages.controls.save}
            </button>
          </div>
        </div>
      </form>

      {/* Photo Zoom Lightbox */}
      {zoomPhotoOpen && aiPreviewUrl && (
        <div
          onClick={() => setZoomPhotoOpen(false)}
          className="fixed inset-0 z-[60] bg-slate-950/85 flex items-center justify-center p-4 cursor-zoom-out"
        >
          <img
            src={aiPreviewUrl}
            alt="Waybill full preview"
            referrerPolicy="no-referrer"
            className="max-w-full max-h-[90vh] object-contain rounded-lg shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}
