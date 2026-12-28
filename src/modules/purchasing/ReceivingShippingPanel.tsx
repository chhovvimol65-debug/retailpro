import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  ActionConfirmDialog,
  type ConfirmActionSpec,
} from '@/src/components/common/ActionConfirmDialog';
import {
  CameraBarcodeScannerModal,
  type CameraBarcodeScanOutcome,
} from '@/src/components/common/CameraBarcodeScannerModal';
import { Phase4SchemaNotice, usePhase4SchemaReady } from '@/src/components/common/Phase4SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { playPosScanSound, unlockPosAudio } from '@/src/lib/utils/barcodeScanner';
import { formatMoney } from '@/src/lib/utils/currency';
import { resolveReceivingScanMatch } from '@/src/lib/utils/inventory';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  AdditionalChargeType,
  CostAllocationMethod,
  CurrencyCode,
  ShipmentDeliveryStatus,
  ShippingProviderRecord,
  ShippingResponsibility,
  WarehouseLocationRecord,
} from '@/src/types/domain';

interface PoOption {
  id: string;
  po_number: string;
  status: string;
  currency_code: CurrencyCode;
  suppliers?: { name_en?: string; name_km?: string } | null;
  items?: Array<{
    id: string;
    variant_id: string;
    ordered_qty_pcs: number;
    received_qty_pcs: number;
    unit_cost_usd: number;
    product_variants?: {
      sku?: string;
      products?: { name_en?: string; name_km?: string; barcode?: string | null } | null;
    } | null;
  }>;
}

interface ShipmentRow {
  id: string;
  purchase_order_id: string;
  tracking_number: string | null;
  expected_arrival_date: string | null;
  delivery_status: ShipmentDeliveryStatus;
  currency_code: CurrencyCode;
  total_charge_usd: number;
  responsibility: ShippingResponsibility;
  shop_share_pct: number;
  shop_share_usd: number;
  supplier_share_usd: number;
  allocation_method: CostAllocationMethod;
  paid_usd: number;
  purchase_orders?: { po_number?: string } | null;
  shipping_providers?: { code?: string; name_en?: string; name_km?: string } | null;
}

interface AdditionalChargeRow {
  id: string;
  purchase_order_id: string;
  charge_type: AdditionalChargeType;
  description: string;
  amount_usd: number;
  include_in_inventory_cost: boolean;
  allocation_method: CostAllocationMethod;
  allocated_to_receipts_usd: number;
  purchase_orders?: { po_number?: string } | null;
}

interface ReceiptRow {
  id: string;
  receipt_number: string;
  purchase_order_id: string;
  status: string;
  has_above_threshold_variance: boolean;
  received_by: string;
  created_at: string;
  purchase_orders?: { po_number?: string; suppliers?: { name_en?: string; name_km?: string } | null } | null;
  items?: Array<{
    id: string;
    variant_id: string;
    location_id: string;
    received_qty_pcs: number;
    returned_qty_pcs: number;
    po_unit_cost_usd: number;
    received_unit_cost_usd: number;
    allocated_shipping_usd: number;
    allocated_additional_usd: number;
    landed_unit_cost_usd: number;
    variance_pct: number;
    exceeds_threshold: boolean;
    product_variants?: { sku?: string; products?: { name_en?: string; name_km?: string } } | null;
    warehouse_locations?: { location_code?: string } | null;
  }>;
}

interface WacHistoryRow {
  id: string;
  purchase_cost_usd: number;
  shipping_cost_usd: number;
  additional_cost_usd: number;
  fx_rate_snapshot: number;
  allocated_unit_cost_usd: number;
  wac_before_usd: number;
  wac_after_usd: number;
  qty_before_pcs: number;
  qty_received_pcs: number;
  created_at: string;
  product_variants?: { sku?: string; products?: { name_en?: string; name_km?: string } } | null;
  purchase_receipts?: { receipt_number?: string } | null;
}

interface CostAdjustmentRow {
  id: string;
  adjustment_number: string;
  old_unit_cost_usd: number;
  new_unit_cost_usd: number;
  remaining_inventory_impact_usd: number;
  sold_cogs_impact_usd: number;
  reason: string;
  status: string;
  requested_by: string;
  product_variants?: { sku?: string } | null;
}

interface PurchaseReturnRow {
  id: string;
  return_number: string;
  reason: string;
  total_refund_usd: number;
  total_payable_reduction_usd: number;
  created_at: string;
  purchase_orders?: { po_number?: string } | null;
  purchase_receipts?: { receipt_number?: string } | null;
}

type RcvSubTab = 'receiving' | 'shipping' | 'charges' | 'wac' | 'returns';

export function ReceivingShippingPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const schemaReady = usePhase4SchemaReady();

  const [subTab, setSubTab] = useState<RcvSubTab>('receiving');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [orders, setOrders] = useState<PoOption[]>([]);
  const [locations, setLocations] = useState<WarehouseLocationRecord[]>([]);
  const [allProviders, setAllProviders] = useState<ShippingProviderRecord[]>([]);
  const [providers, setProviders] = useState<ShippingProviderRecord[]>([]);
  const [shipments, setShipments] = useState<ShipmentRow[]>([]);
  const [charges, setCharges] = useState<AdditionalChargeRow[]>([]);
  const [receipts, setReceipts] = useState<ReceiptRow[]>([]);
  const [wacHistory, setWacHistory] = useState<WacHistoryRow[]>([]);
  const [costAdjustments, setCostAdjustments] = useState<CostAdjustmentRow[]>([]);
  const [returns, setReturns] = useState<PurchaseReturnRow[]>([]);

  // Receive Goods Form
  const [showReceiveForm, setShowReceiveForm] = useState(false);
  const [rcvPoId, setRcvPoId] = useState('');
  const [rcvNotes, setRcvNotes] = useState('');
  const [rcvShipmentIds, setRcvShipmentIds] = useState<string[]>([]);
  const [rcvChargeIds, setRcvChargeIds] = useState<string[]>([]);
  const [rcvScanCode, setRcvScanCode] = useState('');
  const [rcvScannerOpen, setRcvScannerOpen] = useState(false);
  const [rcvLastScannedItemId, setRcvLastScannedItemId] = useState<string | null>(null);
  const rcvScanInputRef = useRef<HTMLInputElement | null>(null);
  const [rcvLines, setRcvLines] = useState<
    Array<{
      purchaseOrderItemId: string;
      sku: string;
      barcode: string | null;
      productNameEn: string;
      productNameKm: string;
      remainingQty: number;
      locationId: string;
      receivedQtyPcs: number;
      receivedUnitCostUsd: number;
    }>
  >([]);
  const rcvLinesRef = useRef(rcvLines);
  rcvLinesRef.current = rcvLines;

  // Shipment Form & Payment
  const [showShipmentForm, setShowShipmentForm] = useState(false);
  const [shPoId, setShPoId] = useState('');
  const [shProviderId, setShProviderId] = useState('');
  const [shTracking, setShTracking] = useState('');
  const [shArrival, setShArrival] = useState('');
  const [shCurrency, setShCurrency] = useState<CurrencyCode>('USD');
  const [shCharge, setShCharge] = useState('25');
  const [shResp, setShResp] = useState<ShippingResponsibility>('SHOP');
  const [shShopPct, setShShopPct] = useState('50');
  const [shAlloc, setShAlloc] = useState<CostAllocationMethod>('BY_QTY');

  const [payShipmentId, setPayShipmentId] = useState<string | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payCurrency, setPayCurrency] = useState<CurrencyCode>('USD');

  // Additional Charge Form
  const [showChargeForm, setShowChargeForm] = useState(false);
  const [chPoId, setChPoId] = useState('');
  const [chType, setChType] = useState<AdditionalChargeType>('HANDLING');
  const [chDesc, setChDesc] = useState('');
  const [chCurrency, setChCurrency] = useState<CurrencyCode>('USD');
  const [chAmount, setChAmount] = useState('15');
  const [chInclude, setChInclude] = useState(true);
  const [chAlloc, setChAlloc] = useState<CostAllocationMethod>('BY_QTY');

  // Post-Receipt Cost Adjustment Form
  const [showCostAdjForm, setShowCostAdjForm] = useState(false);
  const [adjReceiptItemId, setAdjReceiptItemId] = useState('');
  const [adjNewCostUsd, setAdjNewCostUsd] = useState('');
  const [adjReason, setAdjReason] = useState('');

  // Purchase Return Form
  const [showReturnForm, setShowReturnForm] = useState(false);
  const [retReceiptId, setRetReceiptId] = useState('');
  const [retItemId, setRetItemId] = useState('');
  const [retQty, setRetQty] = useState('1');
  const [retCondition, setRetCondition] = useState<'AVAILABLE' | 'DAMAGED'>('AVAILABLE');
  const [retRefundUsd, setRetRefundUsd] = useState('0');
  const [retPayableRedUsd, setRetPayableRedUsd] = useState('0');
  const [retReason, setRetReason] = useState('');

  // Shipping Providers Manager
  const [showProvidersMgr, setShowProvidersMgr] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [provCode, setProvCode] = useState('');
  const [provNameEn, setProvNameEn] = useState('');
  const [provNameKm, setProvNameKm] = useState('');
  const [provPhone, setProvPhone] = useState('');
  const [provAwbPattern, setProvAwbPattern] = useState('');

  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

  const canCreate = hasPermission('purchases.create');
  const canApprove = hasPermission('purchases.approve');
  const isAdmin = profile?.roleKey === 'admin';
  const canPayShipping =
    hasPermission('payments.supplier.create') ||
    hasPermission('purchases.approve') ||
    hasPermission('expenses.approve');

  const loadAll = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [poRes, locRes, provRes, shRes, chRes, recRes, wacRes, adjRes, retRes] =
        await Promise.all([
          apiFetch<{ ok: true; purchaseOrders: PoOption[] }>('/api/purchase-orders', { accessToken, locale }),
          apiFetch<{ ok: true; locations: WarehouseLocationRecord[] }>('/api/warehouse/locations', { accessToken, locale }),
          apiFetch<{ ok: true; providers: ShippingProviderRecord[] }>('/api/shipping-providers', { accessToken, locale }),
          apiFetch<{ ok: true; shipments: ShipmentRow[] }>('/api/purchase-shipments', { accessToken, locale }),
          apiFetch<{ ok: true; charges: AdditionalChargeRow[] }>('/api/purchase-additional-charges', { accessToken, locale }),
          apiFetch<{ ok: true; receipts: ReceiptRow[] }>('/api/purchase-receipts', { accessToken, locale }),
          apiFetch<{ ok: true; history: WacHistoryRow[] }>('/api/wac-history', { accessToken, locale }),
          apiFetch<{ ok: true; adjustments: CostAdjustmentRow[] }>('/api/post-cost-adjustments', { accessToken, locale }),
          apiFetch<{ ok: true; returns: PurchaseReturnRow[] }>('/api/purchase-returns', { accessToken, locale }),
        ]);

      setOrders(poRes.purchaseOrders);
      setLocations(locRes.locations.filter((l) => l.isActive));
      setAllProviders(provRes.providers);
      setProviders(provRes.providers.filter((p) => p.isActive));
      setShipments(shRes.shipments);
      setCharges(chRes.charges);
      setReceipts(recRes.receipts);
      setWacHistory(wacRes.history);
      setCostAdjustments(adjRes.adjustments);
      setReturns(retRes.returns);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSelectRcvPo = (poId: string) => {
    setRcvPoId(poId);
    setRcvLastScannedItemId(null);
    setRcvScanCode('');
    const po = orders.find((o) => o.id === poId);
    const defaultLoc = locations[0]?.id ?? '';
    if (!po) {
      setRcvLines([]);
      return;
    }
    const openLines = (po.items ?? [])
      .map((it) => ({
        purchaseOrderItemId: it.id,
        sku: it.product_variants?.sku ?? it.variant_id,
        barcode: it.product_variants?.products?.barcode ?? null,
        productNameEn: it.product_variants?.products?.name_en ?? '',
        productNameKm: it.product_variants?.products?.name_km ?? '',
        remainingQty: it.ordered_qty_pcs - it.received_qty_pcs,
        locationId: defaultLoc,
        receivedQtyPcs: it.ordered_qty_pcs - it.received_qty_pcs,
        receivedUnitCostUsd: Number(it.unit_cost_usd),
      }))
      .filter((l) => l.remainingQty > 0);
    setRcvLines(openLines);
    setRcvShipmentIds(shipments.filter((s) => s.purchase_order_id === poId).map((s) => s.id));
    setRcvChargeIds(
      charges
        .filter((c) => c.purchase_order_id === poId && c.include_in_inventory_cost)
        .map((c) => c.id),
    );
  };

  const rcvSummary = useMemo(() => {
    let totalRemaining = 0;
    let totalScanned = 0;
    for (const line of rcvLines) {
      totalRemaining += line.remainingQty;
      totalScanned += line.receivedQtyPcs;
    }
    return { totalRemaining, totalScanned };
  }, [rcvLines]);

  const handleScanReceivingCode = useCallback(
    async (
      rawCode: string,
      options: { fromCamera?: boolean } = {},
    ): Promise<CameraBarcodeScanOutcome> => {
      const trimmed = rawCode.trim();
      if (!trimmed) return { status: 'IGNORED' };
      const currentLines = rcvLinesRef.current;
      if (currentLines.length === 0) return { status: 'IGNORED' };

      const match = resolveReceivingScanMatch(currentLines, trimmed);
      if (match.kind === 'NOT_FOUND') {
        if (!options.fromCamera) {
          playPosScanSound('WARN', true);
          setError(
            locale === 'km'
              ? `រកមិនឃើញទំនិញសម្រាប់លេខកូដ "${trimmed}" ក្នុងបញ្ជាទិញនេះទេ។`
              : `No open PO line matching "${trimmed}".`,
          );
        }
        return {
          status: 'NOT_FOUND',
          title:
            locale === 'km'
              ? 'ទំនិញនេះមិនស្ថិតក្នុងបញ្ជាទិញ (PO) នេះទេ'
              : 'Item not in this PO',
          subtitle: trimmed,
        };
      }

      const line = match.line;
      const productName =
        (locale === 'km' ? line.productNameKm : line.productNameEn) || line.sku;

      if (match.atCapacity) {
        setRcvLastScannedItemId(line.purchaseOrderItemId);
        if (!options.fromCamera) {
          playPosScanSound('WARN', true);
          setNotice(
            locale === 'km'
              ? `${line.sku} បានទទួលគ្រប់ចំនួននៅសល់ (${line.remainingQty} ឯកតា) រួចហើយ។`
              : `${line.sku} has already reached full remaining quantity (${line.remainingQty} PCS).`,
          );
        }
        return {
          status: 'WARN',
          title:
            locale === 'km'
              ? 'ទទួលគ្រប់ចំនួនតាម PO រួចហើយ'
              : 'Reached PO remaining qty',
          subtitle: `${line.sku} · ${line.receivedQtyPcs}/${line.remainingQty} PCS`,
        };
      }

      const nextQty = Math.min(line.remainingQty, line.receivedQtyPcs + 1);
      setRcvLines((prev) =>
        prev.map((row) =>
          row.purchaseOrderItemId === line.purchaseOrderItemId
            ? { ...row, receivedQtyPcs: Math.min(row.remainingQty, row.receivedQtyPcs + 1) }
            : row,
        ),
      );
      setRcvLastScannedItemId(line.purchaseOrderItemId);
      setError(null);

      if (!options.fromCamera) {
        playPosScanSound('SUCCESS', true);
        setNotice(
          locale === 'km'
            ? `បានស្កេនទទួល +1៖ ${productName} (${line.sku}) → ${nextQty}/${line.remainingQty} ឯកតា`
            : `Scanned +1: ${productName} (${line.sku}) → ${nextQty}/${line.remainingQty} PCS`,
        );
      }

      return {
        status: 'SUCCESS',
        title: productName,
        subtitle: `${line.sku} · ${nextQty} / ${line.remainingQty} PCS`,
      };
    },
    [locale],
  );

  const handleSubmitReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const payloadLines = rcvLines
        .filter((l) => l.receivedQtyPcs > 0)
        .map((l) => ({
          purchaseOrderItemId: l.purchaseOrderItemId,
          locationId: l.locationId,
          receivedQtyPcs: l.receivedQtyPcs,
          receivedUnitCostUsd: l.receivedUnitCostUsd,
        }));
      const res = await apiFetch<{
        ok: true;
        hasAboveThreshold: boolean;
        autoApprovedVariance?: boolean;
      }>('/api/purchase-receipts', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          purchaseOrderId: rcvPoId,
          notes: rcvNotes.trim(),
          shipmentIds: rcvShipmentIds,
          additionalChargeIds: rcvChargeIds,
          items: payloadLines,
        },
      });
      setShowReceiveForm(false);
      setNotice(
        res.autoApprovedVariance
          ? locale === 'km'
            ? 'បានបញ្ជាក់ការទទួលទំនិញ និងធ្វើបច្ចុប្បន្នភាពស្តុក និងថ្លៃដើមមធ្យមរួចរាល់'
            : 'Receipt confirmed (Admin auto-approved cost variance) and inventory + WAC updated'
          : res.hasAboveThreshold
            ? locale === 'km'
              ? 'បានកត់ត្រាប័ណ្ណទទួល និងផ្អាករង់ចាំការអនុម័តគម្លាតថ្លៃដើម'
              : 'Receipt recorded and held for Manager/Admin cost variance approval'
            : locale === 'km'
              ? 'បានបញ្ជាក់ការទទួលទំនិញ និងធ្វើបច្ចុប្បន្នភាពស្តុក និងថ្លៃដើមមធ្យមរួចរាល់'
              : 'Receipt confirmed and inventory + WAC updated',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestReceiptVarianceDecision = (
    rec: ReceiptRow,
    action: 'approve-variance' | 'reject-variance',
  ) => {
    const isApprove = action === 'approve-variance';
    setConfirmRequest({
      severity: isApprove ? 'info' : 'danger',
      title: isApprove
        ? locale === 'km'
          ? 'អនុម័តគម្លាតថ្លៃដើមទទួលទំនិញ'
          : 'Approve Receipt Cost Variance'
        : locale === 'km'
          ? 'បដិសេធការទទួលទំនិញ'
          : 'Reject Receipt Variance Hold',
      targetLabel: rec.receipt_number,
      targetMeta: rec.purchase_orders?.po_number ?? undefined,
      description: isApprove
        ? locale === 'km'
          ? 'ការអនុម័តនឹងបញ្ចូលទំនិញទៅក្នុងស្តុក និងគណនាថ្លៃដើមមធ្យមថ្មីជាផ្លូវការ។'
          : 'Approving confirms the receipt, posts stock to inventory, and updates WAC.'
        : locale === 'km'
          ? 'ការបដិសេធនឹងផ្លាស់ប្តូរស្ថានភាពប័ណ្ណទទួលទៅជាបដិសេធ ដោយមិនបញ្ចូលស្តុកឡើយ។'
          : 'Rejecting marks this pending receipt as REJECTED without updating inventory.',
      requireReason: !isApprove,
      minReasonLength: 3,
      confirmLabel: isApprove ? messages.phase3.approve : messages.phase3.reject,
      onConfirm: async (reason) => {
        if (!accessToken) return;
        setError(null);
        try {
          await apiFetch(`/api/purchase-receipts/${rec.id}/${action}`, {
            method: 'POST',
            accessToken,
            locale,
            body: reason ? { reason } : {},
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

  const handleCreateShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch('/api/purchase-shipments', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          purchaseOrderId: shPoId,
          shippingProviderId: shProviderId,
          trackingNumber: shTracking.trim(),
          expectedArrivalDate: shArrival || null,
          currencyCode: shCurrency,
          totalCharge: Number(shCharge),
          responsibility: shResp,
          shopSharePct: shResp === 'SHARED' ? Number(shShopPct) : undefined,
          allocationMethod: shAlloc,
        },
      });
      setShowShipmentForm(false);
      setShTracking('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handlePayShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !payShipmentId) return;
    setError(null);
    try {
      await apiFetch(`/api/purchase-shipments/${payShipmentId}/payments`, {
        method: 'POST',
        accessToken,
        locale,
        body: {
          currencyCode: payCurrency,
          amount: Number(payAmount),
          paymentMethod: 'CASH',
        },
      });
      setPayShipmentId(null);
      setPayAmount('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCreateCharge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch('/api/purchase-additional-charges', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          purchaseOrderId: chPoId,
          chargeType: chType,
          description: chDesc.trim(),
          currencyCode: chCurrency,
          amount: Number(chAmount),
          includeInInventoryCost: chInclude,
          allocationMethod: chAlloc,
        },
      });
      setShowChargeForm(false);
      setChDesc('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCreateCostAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    try {
      const res = await apiFetch<{ ok: true; autoApproved?: boolean }>('/api/post-cost-adjustments', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          receiptItemId: adjReceiptItemId,
          newUnitCostUsd: Number(adjNewCostUsd),
          reason: adjReason.trim(),
        },
      });
      setShowCostAdjForm(false);
      setAdjReason('');
      setNotice(
        res.autoApproved
          ? locale === 'km'
            ? 'បានអនុម័តការកែតម្រូវថ្លៃដើមក្រោយទទួល និងអនុវត្តលើស្តុក និងបំណុលអ្នកផ្គត់ផ្គង់រួចរាល់។'
            : 'Post-receipt cost adjustment auto-approved and applied to WAC & supplier ledger.'
          : locale === 'km'
            ? 'បានដាក់ស្នើការកែតម្រូវថ្លៃដើមក្រោយទទួលរង់ចាំការអនុម័ត។'
            : 'Post-receipt cost adjustment submitted for approval.',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestCostAdjDecision = (adj: CostAdjustmentRow, action: 'approve' | 'reject') => {
    const isApprove = action === 'approve';
    setConfirmRequest({
      severity: isApprove ? 'info' : 'danger',
      title: isApprove
        ? locale === 'km'
          ? 'អនុម័តការកែតម្រូវថ្លៃដើមក្រោយទទួល'
          : 'Approve Post-Receipt Cost Adjustment'
        : locale === 'km'
          ? 'បដិសេធការកែតម្រូវថ្លៃដើម'
          : 'Reject Cost Adjustment',
      targetLabel: adj.adjustment_number,
      targetMeta: `${adj.product_variants?.sku ?? ''} · ${formatMoney(Number(adj.old_unit_cost_usd), 'USD')} → ${formatMoney(Number(adj.new_unit_cost_usd), 'USD')}`,
      description: isApprove
        ? locale === 'km'
          ? 'ការអនុម័តនឹងកែតម្រូវតម្លៃស្តុកដែលនៅសល់ ថ្លៃដើមលក់ និងបំណុលអ្នកផ្គត់ផ្គង់។'
          : 'Approving updates remaining inventory WAC valuation, sold COGS adjustment, and supplier payable.'
        : locale === 'km'
          ? 'ការបដិសេធនឹងរក្សាថ្លៃដើមចាស់ដដែល។'
          : 'Rejecting keeps existing receipt cost and inventory valuation unchanged.',
      impactNotes: [
        locale === 'km'
          ? `ផលប៉ះពាល់លើស្តុកនៅសល់៖ ${formatMoney(Number(adj.remaining_inventory_impact_usd), 'USD')}`
          : `Remaining Inventory Impact: ${formatMoney(Number(adj.remaining_inventory_impact_usd), 'USD')}`,
        locale === 'km'
          ? `ផលប៉ះពាល់លើតម្លៃដើមលក់រួច៖ ${formatMoney(Number(adj.sold_cogs_impact_usd), 'USD')}`
          : `Sold COGS Impact: ${formatMoney(Number(adj.sold_cogs_impact_usd), 'USD')}`,
      ],
      requireReason: !isApprove,
      minReasonLength: 3,
      confirmLabel: isApprove ? messages.phase3.approve : messages.phase3.reject,
      onConfirm: async (reason) => {
        if (!accessToken) return;
        setError(null);
        try {
          await apiFetch(`/api/post-cost-adjustments/${adj.id}/${action}`, {
            method: 'POST',
            accessToken,
            locale,
            body: reason ? { reason } : {},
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

  const resetProviderForm = () => {
    setEditingProviderId(null);
    setProvCode('');
    setProvNameEn('');
    setProvNameKm('');
    setProvPhone('');
    setProvAwbPattern('');
  };

  const openEditProvider = (prov: ShippingProviderRecord) => {
    setEditingProviderId(prov.id);
    setProvCode(prov.code);
    setProvNameEn(prov.nameEn);
    setProvNameKm(prov.nameKm);
    setProvPhone(prov.phone ?? '');
    setProvAwbPattern(prov.awbPattern ?? '');
    setShowProvidersMgr(true);
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      if (editingProviderId) {
        await apiFetch(`/api/shipping-providers/${editingProviderId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            nameEn: provNameEn.trim(),
            nameKm: provNameKm.trim(),
            phone: provPhone.trim(),
            awbPattern: provAwbPattern.trim(),
          },
        });
        setNotice(locale === 'km' ? 'បានកែប្រែក្រុមហ៊ុនដឹកជញ្ជូន' : 'Shipping provider updated.');
      } else {
        await apiFetch('/api/shipping-providers', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            code: provCode.trim().toUpperCase(),
            nameEn: provNameEn.trim(),
            nameKm: provNameKm.trim(),
            phone: provPhone.trim(),
            awbPattern: provAwbPattern.trim(),
            isActive: true,
          },
        });
        setNotice(locale === 'km' ? 'បានបន្ថែមក្រុមហ៊ុនដឹកជញ្ជូន' : 'Shipping provider created.');
      }
      resetProviderForm();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleProvider = (prov: ShippingProviderRecord) => {
    const nextActive = !prov.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការក្រុមហ៊ុនដឹកជញ្ជូន'
          : 'Reactivate Shipping Provider'
        : locale === 'km'
          ? 'បិទដំណើរការក្រុមហ៊ុនដឹកជញ្ជូន'
          : 'Deactivate Shipping Provider',
      targetLabel: prov.code,
      targetMeta: locale === 'km' ? prov.nameKm : prov.nameEn,
      description: nextActive
        ? locale === 'km'
          ? 'ក្រុមហ៊ុនដឹកជញ្ជូននេះនឹងបង្ហាញក្នុងបញ្ជីជ្រើសរើសសម្រាប់ការដឹកជញ្ជូន និងការទូទាត់ពេលដឹកឡើងវិញ។'
          : 'This carrier will reappear in shipment and POS COD carrier selectors.'
        : locale === 'km'
          ? 'ការបិទដំណើរការនឹងដកចេញពីជម្រើសថ្មី ប៉ុន្តែរក្សាទុកប្រវត្តិដឹកជញ្ជូន និងបណ្ណដឹកជញ្ជូនចាស់ទាំងអស់។'
          : 'Deactivating hides this carrier from new orders while preserving historical shipments and waybills.',
      showReason: !nextActive,
      confirmLabel: nextActive ? messages.status.active : messages.status.inactive,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        try {
          await apiFetch(`/api/shipping-providers/${prov.id}`, {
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

  const handleCreateReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch('/api/purchase-returns', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          receiptId: retReceiptId,
          reason: retReason.trim(),
          items: [
            {
              receiptItemId: retItemId,
              stockCondition: retCondition,
              quantityPcs: Number(retQty),
              refundUsd: Number(retRefundUsd),
              payableReductionUsd: Number(retPayableRedUsd),
            },
          ],
        },
      });
      setShowReturnForm(false);
      setRetReason('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const receivableOrders = orders.filter((o) => ['APPROVED', 'PARTIALLY_RECEIVED'].includes(o.status));
  const confirmedReceipts = receipts.filter((r) => r.status === 'CONFIRMED');
  const confirmedReceiptItems = confirmedReceipts.flatMap((r) =>
    (r.items ?? []).map((it) => ({
      ...it,
      receiptNumber: r.receipt_number,
      poNumber: r.purchase_orders?.po_number ?? '',
    })),
  );

  return (
    <div className="space-y-6">
      <Phase4SchemaNotice schemaReady={schemaReady} />

      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase4.receivingTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {messages.phase4.receivingSubtitle}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
          {subTab === 'receiving' && canCreate && (
            <button
              type="button"
              onClick={() => setShowReceiveForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase4.newReceipt}</span>
            </button>
          )}
          {subTab === 'shipping' && canCreate && (
            <button
              type="button"
              onClick={() => setShowShipmentForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase4.newShipment}</span>
            </button>
          )}
          {subTab === 'charges' && canCreate && (
            <button
              type="button"
              onClick={() => setShowChargeForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase4.newCharge}</span>
            </button>
          )}
          {subTab === 'wac' && canCreate && (
            <button
              type="button"
              onClick={() => setShowCostAdjForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{locale === 'km' ? 'កែតម្រូវថ្លៃដើមក្រោយទទួល' : 'Post-Receipt Adjustment'}</span>
            </button>
          )}
          {subTab === 'returns' && canCreate && (
            <button
              type="button"
              onClick={() => setShowReturnForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase4.newReturn}</span>
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 dark:border-slate-800 pb-2">
        {(
          [
            { id: 'receiving', label: locale === 'km' ? 'ការទទួលទំនិញ' : 'Purchase Receiving' },
            { id: 'shipping', label: locale === 'km' ? 'ដឹកជញ្ជូន និងការទូទាត់' : 'Shipping & Payments' },
            { id: 'charges', label: locale === 'km' ? 'ចំណាយបន្ថែម' : 'Additional Charges' },
            { id: 'wac', label: locale === 'km' ? 'ប្រវត្តិថ្លៃដើមមធ្យម និងកែតម្រូវថ្លៃ' : 'WAC History & Cost Adj' },
            { id: 'returns', label: locale === 'km' ? 'ប្រគល់ទំនិញត្រឡប់' : 'Purchase Returns' },
          ] as Array<{ id: RcvSubTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer ${
              subTab === tab.id
                ? 'bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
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

      {/* 1. RECEIVING */}
      {subTab === 'receiving' && (
        <div className="space-y-5">
          {showReceiveForm && (
            <form
              onSubmit={(e) => void handleSubmitReceipt(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">{messages.phase4.newReceipt}</h2>
                <button type="button" onClick={() => setShowReceiveForm(false)} className="p-1 text-slate-500">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  required
                  value={rcvPoId}
                  onChange={(e) => handleSelectRcvPo(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="">
                    {locale === 'km' ? 'ជ្រើសរើសប័ណ្ណបញ្ជាទិញបើក...' : 'Select open Purchase Order...'}
                  </option>
                  {receivableOrders.map((po) => (
                    <option key={po.id} value={po.id}>
                      {po.po_number} · {locale === 'km' ? po.suppliers?.name_km : po.suppliers?.name_en} ({po.status})
                    </option>
                  ))}
                </select>
                <input
                  value={rcvNotes}
                  onChange={(e) => setRcvNotes(e.target.value)}
                  placeholder={locale === 'km' ? 'កំណត់សម្គាល់ការទទួល...' : 'Receiving notes...'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              {/* Scan-to-Receive Toolbar (shown when a PO has open lines) */}
              {rcvLines.length > 0 && (
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 tabular-nums">
                      {locale === 'km'
                        ? `ទំនិញត្រៀមទទួល៖ ${rcvSummary.totalScanned} / ${rcvSummary.totalRemaining} ឯកតា`
                        : `Receiving Progress: ${rcvSummary.totalScanned} / ${rcvSummary.totalRemaining} PCS`}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setRcvLines((prev) => prev.map((row) => ({ ...row, receivedQtyPcs: 0 })));
                          setRcvLastScannedItemId(null);
                        }}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium inline-flex items-center gap-1 cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>
                          {locale === 'km' ? 'ចាប់ផ្តើមពី ០ (ស្កេន)' : 'Reset to 0 (Scan Mode)'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setRcvLines((prev) =>
                            prev.map((row) => ({ ...row, receivedQtyPcs: row.remainingQty })),
                          )
                        }
                        className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        {locale === 'km' ? 'បំពេញទាំងអស់' : 'Fill Remaining'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          unlockPosAudio();
                          setRcvScannerOpen(true);
                        }}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#087F75] hover:bg-[#06685F] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>{locale === 'km' ? 'ស្កេនកាមេរ៉ាទទួលទំនិញ' : 'Camera Scan'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      ref={rcvScanInputRef}
                      value={rcvScanCode}
                      onChange={(e) => setRcvScanCode(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          const code = rcvScanCode;
                          setRcvScanCode('');
                          void handleScanReceivingCode(code);
                        }
                      }}
                      placeholder={
                        locale === 'km'
                          ? 'ស្កេន ឬវាយ SKU / បាកូដ រួចចុច Enter ដើម្បីទទួល +1...'
                          : 'Scan or enter SKU / Barcode then press Enter (+1)...'
                      }
                      className="flex-1 min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const code = rcvScanCode;
                        setRcvScanCode('');
                        void handleScanReceivingCode(code);
                      }}
                      className="min-h-[40px] px-3.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold shrink-0 cursor-pointer"
                    >
                      +1
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2.5">
                {rcvLines.map((line, idx) => {
                  const isHighlighted = rcvLastScannedItemId === line.purchaseOrderItemId;
                  const isFull = line.receivedQtyPcs === line.remainingQty;
                  const productLabel =
                    (locale === 'km' ? line.productNameKm : line.productNameEn) || '';

                  return (
                    <div
                      key={line.purchaseOrderItemId}
                      className={`p-3 rounded-xl border text-xs grid grid-cols-1 lg:grid-cols-12 gap-3 items-center transition-colors ${
                        isHighlighted
                          ? 'border-teal-500 bg-teal-50/70 dark:bg-teal-950/30'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40'
                      }`}
                    >
                      <div className="lg:col-span-4 min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                            {line.sku}
                          </span>
                          {line.barcode && (
                            <span className="font-mono text-[11px] text-slate-400">
                              ({line.barcode})
                            </span>
                          )}
                          {isHighlighted && (
                            <span className="px-1.5 py-0.5 rounded bg-teal-600 text-white text-[10px] font-semibold">
                              {locale === 'km' ? 'ទើបស្កេន' : 'SCANNED'}
                            </span>
                          )}
                          {isFull && line.receivedQtyPcs > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-semibold">
                              {locale === 'km' ? 'គ្រប់ចំនួន' : 'FULL'}
                            </span>
                          )}
                        </div>
                        {productLabel && (
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                            {productLabel}
                          </p>
                        )}
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          {locale === 'km' ? 'នៅសល់ត្រូវទទួល៖' : 'Remaining PO:'}{' '}
                          <span className="font-mono font-semibold">{line.remainingQty}</span>{' '}
                          {locale === 'km' ? 'ឯកតា' : 'PCS'}
                        </p>
                      </div>

                      <div className="lg:col-span-3">
                        <label className="block space-y-1">
                          <span className="lg:hidden text-[11px] text-slate-500">
                            {locale === 'km' ? 'ទីតាំងទុកក្នុងឃ្លាំង' : 'Putaway Location'}
                          </span>
                          <select
                            required
                            value={line.locationId}
                            onChange={(e) =>
                              setRcvLines((prev) =>
                                prev.map((row, i) =>
                                  i === idx ? { ...row, locationId: e.target.value } : row,
                                ),
                              )
                            }
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                          >
                            {locations.map((loc) => (
                              <option key={loc.id} value={loc.id}>
                                {loc.locationCode}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className="lg:col-span-3">
                        <span className="lg:hidden block text-[11px] text-slate-500 mb-1">
                          {locale === 'km' ? 'ចំនួនទទួល (ឯកតា)' : 'Receive Qty (PCS)'}
                        </span>
                        <div className="inline-flex items-center gap-1.5 w-full lg:w-auto">
                          <button
                            type="button"
                            aria-label={locale === 'km' ? 'ដក ១' : 'Decrease qty'}
                            onClick={() =>
                              setRcvLines((prev) =>
                                prev.map((row, i) =>
                                  i === idx
                                    ? { ...row, receivedQtyPcs: Math.max(0, row.receivedQtyPcs - 1) }
                                    : row,
                                ),
                              )
                            }
                            className="min-w-[38px] min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 inline-flex items-center justify-center cursor-pointer"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            min={0}
                            max={line.remainingQty}
                            value={line.receivedQtyPcs}
                            onChange={(e) =>
                              setRcvLines((prev) =>
                                prev.map((row, i) =>
                                  i === idx
                                    ? {
                                        ...row,
                                        receivedQtyPcs: Math.min(
                                          row.remainingQty,
                                          Math.max(0, Number(e.target.value) || 0),
                                        ),
                                      }
                                    : row,
                                ),
                              )
                            }
                            className="w-20 min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center font-mono font-semibold tabular-nums"
                          />
                          <button
                            type="button"
                            aria-label={locale === 'km' ? 'បន្ថែម ១' : 'Increase qty'}
                            onClick={() =>
                              setRcvLines((prev) =>
                                prev.map((row, i) =>
                                  i === idx
                                    ? {
                                        ...row,
                                        receivedQtyPcs: Math.min(
                                          row.remainingQty,
                                          row.receivedQtyPcs + 1,
                                        ),
                                      }
                                    : row,
                                ),
                              )
                            }
                            className="min-w-[38px] min-h-[38px] rounded-lg bg-teal-700 hover:bg-teal-800 text-white inline-flex items-center justify-center cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="lg:col-span-2">
                        <label className="block space-y-1">
                          <span className="lg:hidden text-[11px] text-slate-500">
                            {locale === 'km' ? 'ថ្លៃដើមឯកតា (ដុល្លារ)' : 'Unit Cost (USD)'}
                          </span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={line.receivedUnitCostUsd}
                            onChange={(e) =>
                              setRcvLines((prev) =>
                                prev.map((row, i) =>
                                  i === idx
                                    ? { ...row, receivedUnitCostUsd: Number(e.target.value) || 0 }
                                    : row,
                                ),
                              )
                            }
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-right font-mono tabular-nums"
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowReceiveForm(false)}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  disabled={rcvLines.length === 0 || rcvSummary.totalScanned <= 0}
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                >
                  {messages.controls.save}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខទទួល' : 'Receipt #'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខបញ្ជាទិញ' : 'PO #'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ទំនិញ និងថ្លៃដើមសរុប' : 'Items & Landed Cost'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {receipts.map((rec) => (
                    <tr key={rec.id}>
                      <td className="px-4 py-3 font-mono text-xs font-semibold">{rec.receipt_number}</td>
                      <td className="px-4 py-3 font-mono text-xs">{rec.purchase_orders?.po_number ?? '—'}</td>
                      <td className="px-4 py-3 text-xs font-medium">{rec.status}</td>
                      <td className="px-4 py-3 text-xs space-y-1">
                        {(rec.items ?? []).map((it) => (
                          <div key={it.id} className="tabular-nums">
                            <span className="font-mono">{it.product_variants?.sku}</span> · {it.received_qty_pcs}{' '}
                            {locale === 'km' ? 'ឯកតា' : 'PCS'} @{' '}
                            {formatMoney(Number(it.landed_unit_cost_usd), 'USD')} ({locale === 'km' ? 'ដឹកជញ្ជូន៖' : 'Ship:'}{' '}
                            {formatMoney(Number(it.allocated_shipping_usd), 'USD')})
                          </div>
                        ))}
                      </td>
                      <td className="px-4 py-3 text-right text-xs">
                        {rec.status === 'PENDING_VARIANCE_APPROVAL' &&
                          canApprove &&
                          (rec.received_by !== profile?.id || isAdmin) && (
                            <div className="inline-flex gap-2">
                              <button
                                type="button"
                                onClick={() => requestReceiptVarianceDecision(rec, 'approve-variance')}
                                className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>{messages.phase3.approve}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => requestReceiptVarianceDecision(rec, 'reject-variance')}
                                className="text-red-600 hover:underline cursor-pointer"
                              >
                                {messages.phase3.reject}
                              </button>
                            </div>
                          )}
                      </td>
                    </tr>
                  ))}
                  {receipts.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                        {locale === 'km' ? 'មិនទាន់មានកំណត់ត្រាទទួលទំនិញទេ' : 'No receiving records yet'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 2. SHIPPING & PAYMENTS */}
      {subTab === 'shipping' && (
        <div className="space-y-5">
          {showShipmentForm && (
            <form
              onSubmit={(e) => void handleCreateShipment(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select
                  required
                  value={shPoId}
                  onChange={(e) => setShPoId(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="">{locale === 'km' ? 'ជ្រើសរើសប័ណ្ណបញ្ជាទិញ...' : 'Select PO...'}</option>
                  {orders.map((po) => (
                    <option key={po.id} value={po.id}>
                      {po.po_number}
                    </option>
                  ))}
                </select>
                <select
                  required
                  value={shProviderId}
                  onChange={(e) => setShProviderId(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="">
                    {locale === 'km' ? 'ជ្រើសរើសក្រុមហ៊ុនដឹកជញ្ជូន...' : 'Select Shipping Provider...'}
                  </option>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {locale === 'km' ? p.nameKm : p.nameEn}
                    </option>
                  ))}
                </select>
                <input
                  value={shTracking}
                  onChange={(e) => setShTracking(e.target.value)}
                  placeholder={locale === 'km' ? 'លេខតាមដាន' : 'Tracking #'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <input
                  type="date"
                  value={shArrival}
                  onChange={(e) => setShArrival(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <select
                  value={shCurrency}
                  onChange={(e) => setShCurrency(e.target.value as CurrencyCode)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="USD">{locale === 'km' ? 'ដុល្លារ' : 'USD'}</option>
                  <option value="KHR">{locale === 'km' ? 'រៀល' : 'KHR'}</option>
                </select>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={shCharge}
                  onChange={(e) => setShCharge(e.target.value)}
                  placeholder={locale === 'km' ? 'ថ្លៃដឹកសរុប' : 'Total Charge'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
                <select
                  value={shResp}
                  onChange={(e) => setShResp(e.target.value as ShippingResponsibility)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="SHOP">{locale === 'km' ? 'ហាង (១០០% ហាង)' : 'SHOP (100% Shop)'}</option>
                  <option value="SUPPLIER">
                    {locale === 'km' ? 'អ្នកផ្គត់ផ្គង់ (០% ចូលថ្លៃស្តុក)' : 'SUPPLIER (0% Inventory Cost)'}
                  </option>
                  <option value="SHARED">{locale === 'km' ? 'ចែករំលែក (% ចំណែក)' : 'SHARED (% Split)'}</option>
                </select>
                {shResp === 'SHARED' && (
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={shShopPct}
                    onChange={(e) => setShShopPct(e.target.value)}
                    placeholder={locale === 'km' ? 'ភាគរយហាងទទួលខុសត្រូវ (%)' : 'Shop Share %'}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                  />
                )}
                <select
                  value={shAlloc}
                  onChange={(e) => setShAlloc(e.target.value as CostAllocationMethod)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="BY_QTY">
                    {locale === 'km' ? 'បែងចែកតាមបរិមាណ (ឯកតា)' : 'Allocate by Quantity (PCS)'}
                  </option>
                  <option value="BY_VALUE">
                    {locale === 'km' ? 'បែងចែកតាមតម្លៃទិញ' : 'Allocate by Purchase Value'}
                  </option>
                  <option value="BY_WEIGHT">
                    {locale === 'km' ? 'បែងចែកតាមទម្ងន់ (គីឡូក្រាម)' : 'Allocate by Weight (KG)'}
                  </option>
                </select>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowShipmentForm(false)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.controls.save}
                </button>
              </div>
            </form>
          )}

          {payShipmentId && (
            <form
              onSubmit={(e) => void handlePayShipment(e)}
              className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-teal-500 flex flex-wrap items-center gap-3"
            >
              <span className="text-xs font-semibold">
                {locale === 'km' ? 'កត់ត្រាការទូទាត់ថ្លៃដឹកជញ្ជូន៖' : 'Record Shipping Payment:'}
              </span>
              <select
                value={payCurrency}
                onChange={(e) => setPayCurrency(e.target.value as CurrencyCode)}
                className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="USD">{locale === 'km' ? 'ដុល្លារ' : 'USD'}</option>
                <option value="KHR">{locale === 'km' ? 'រៀល' : 'KHR'}</option>
              </select>
              <input
                type="number"
                step="0.01"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                placeholder={locale === 'km' ? 'ចំនួនទឹកប្រាក់' : 'Amount'}
                className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
              <button type="submit" className="px-3 py-1.5 rounded bg-teal-700 text-white text-xs cursor-pointer">
                {messages.controls.save}
              </button>
              <button
                type="button"
                onClick={() => setPayShipmentId(null)}
                className="px-3 py-1.5 rounded border text-xs cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'បញ្ជាទិញ / ក្រុមហ៊ុនដឹក' : 'PO # / Provider'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ទំនួលខុសត្រូវ / វិធីសាស្ត្រ' : 'Responsibility / Method'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'ចំណែកហាង' : 'Shop Share'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'បានបង់' : 'Paid'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'នៅសល់' : 'Outstanding'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Action'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {shipments.map((sh) => {
                    const outstanding = Math.max(0, Number(sh.shop_share_usd) - Number(sh.paid_usd));
                    return (
                      <tr key={sh.id}>
                        <td className="px-4 py-3 text-xs">
                          <p className="font-mono font-semibold">{sh.purchase_orders?.po_number}</p>
                          <p className="text-slate-500">
                            {locale === 'km' ? sh.shipping_providers?.name_km : sh.shipping_providers?.name_en}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-xs">{sh.delivery_status}</td>
                        <td className="px-4 py-3 text-xs">
                          {sh.responsibility} ({sh.shop_share_pct}%) · {sh.allocation_method}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-xs">
                          {formatMoney(Number(sh.shop_share_usd), 'USD')}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-xs text-emerald-700 dark:text-emerald-400">
                          {formatMoney(Number(sh.paid_usd), 'USD')}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold text-amber-700 dark:text-amber-400">
                          {formatMoney(outstanding, 'USD')}
                        </td>
                        <td className="px-4 py-3 text-right text-xs">
                          {outstanding > 0.001 && canPayShipping && (
                            <button
                              type="button"
                              onClick={() => {
                                setPayShipmentId(sh.id);
                                setPayAmount(String(outstanding.toFixed(2)));
                              }}
                              className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              {locale === 'km' ? 'បង់ប្រាក់' : 'Pay'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {shipments.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                        {locale === 'km' ? 'មិនទាន់មានកំណត់ត្រាដឹកជញ្ជូនទេ' : 'No shipments recorded'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {canCreate && (
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold">
                  {locale === 'km' ? 'គ្រប់គ្រងក្រុមហ៊ុនដឹកជញ្ជូន' : 'Shipping Providers & Carriers'} ({allProviders.length})
                </span>
                <button
                  type="button"
                  onClick={() => setShowProvidersMgr((v) => !v)}
                  className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                >
                  {showProvidersMgr
                    ? locale === 'km'
                      ? 'លាក់'
                      : 'Hide'
                    : locale === 'km'
                      ? 'គ្រប់គ្រង / កែប្រែ'
                      : 'Manage / Edit'}
                </button>
              </div>
              {showProvidersMgr && (
                <div className="p-4 space-y-4">
                  <form
                    onSubmit={(e) => void handleSaveProvider(e)}
                    className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-end text-xs"
                  >
                    <input
                      required
                      disabled={Boolean(editingProviderId)}
                      value={provCode}
                      onChange={(e) => setProvCode(e.target.value)}
                      placeholder={locale === 'km' ? 'កូដក្រុមហ៊ុន' : 'Code (VET, JNT)'}
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono uppercase disabled:opacity-60"
                    />
                    <input
                      required
                      value={provNameEn}
                      onChange={(e) => setProvNameEn(e.target.value)}
                      placeholder={locale === 'km' ? 'ឈ្មោះ (ភាសាអង់គ្លេស)' : 'Name (EN)'}
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <input
                      required
                      value={provNameKm}
                      onChange={(e) => setProvNameKm(e.target.value)}
                      placeholder={locale === 'km' ? 'ឈ្មោះ (ភាសាខ្មែរ)' : 'Name (KM)'}
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <input
                      value={provPhone}
                      onChange={(e) => setProvPhone(e.target.value)}
                      placeholder={locale === 'km' ? 'ទូរស័ព្ទ' : 'Phone'}
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <input
                      value={provAwbPattern}
                      onChange={(e) => setProvAwbPattern(e.target.value)}
                      placeholder={locale === 'km' ? 'លំនាំលេខបណ្ណដឹក (ជាជម្រើស)' : 'AWB Regex (optional)'}
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                    />
                    <div className="flex gap-1.5 justify-end">
                      {editingProviderId && (
                        <button
                          type="button"
                          onClick={resetProviderForm}
                          className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
                        >
                          {messages.controls.cancel}
                        </button>
                      )}
                      <button
                        type="submit"
                        className="px-3 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-medium cursor-pointer whitespace-nowrap"
                      >
                        {editingProviderId ? messages.controls.save : messages.controls.create}
                      </button>
                    </div>
                  </form>

                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                        <tr>
                          <th className="px-3 py-2">{locale === 'km' ? 'កូដ' : 'Code'}</th>
                          <th className="px-3 py-2">{locale === 'km' ? 'ឈ្មោះ' : 'Name'}</th>
                          <th className="px-3 py-2">{locale === 'km' ? 'ទូរស័ព្ទ' : 'Phone'}</th>
                          <th className="px-3 py-2">{locale === 'km' ? 'លំនាំលេខបណ្ណ' : 'AWB Pattern'}</th>
                          <th className="px-3 py-2">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                          <th className="px-3 py-2 text-right">{messages.controls.actions}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {allProviders.map((prov) => (
                          <tr key={prov.id}>
                            <td className="px-3 py-2 font-mono font-semibold">{prov.code}</td>
                            <td className="px-3 py-2">
                              {locale === 'km' ? prov.nameKm : prov.nameEn}
                            </td>
                            <td className="px-3 py-2">{prov.phone ?? '—'}</td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                              {prov.awbPattern ?? '—'}
                            </td>
                            <td className="px-3 py-2 font-medium">
                              <span
                                className={
                                  prov.isActive
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-slate-500'
                                }
                              >
                                {prov.isActive ? messages.status.active : messages.status.inactive}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => openEditProvider(prov)}
                                  className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" />
                                  <span>{messages.controls.edit}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => requestToggleProvider(prov)}
                                  className={`hover:underline cursor-pointer ${
                                    prov.isActive
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-emerald-700 dark:text-emerald-400'
                                  }`}
                                >
                                  {prov.isActive ? messages.controls.deactivate : messages.controls.activate}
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
            </div>
          )}
        </div>
      )}

      {/* 3. ADDITIONAL CHARGES */}
      {subTab === 'charges' && (
        <div className="space-y-5">
          {showChargeForm && (
            <form
              onSubmit={(e) => void handleCreateCharge(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select
                  required
                  value={chPoId}
                  onChange={(e) => setChPoId(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="">{locale === 'km' ? 'ជ្រើសរើសប័ណ្ណបញ្ជាទិញ...' : 'Select PO...'}</option>
                  {orders.map((po) => (
                    <option key={po.id} value={po.id}>
                      {po.po_number}
                    </option>
                  ))}
                </select>
                <select
                  value={chType}
                  onChange={(e) => setChType(e.target.value as AdditionalChargeType)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="PACKAGING">{locale === 'km' ? 'វេចខ្ចប់' : 'PACKAGING'}</option>
                  <option value="LOADING">{locale === 'km' ? 'លើកដាក់ឡើង' : 'LOADING'}</option>
                  <option value="UNLOADING">{locale === 'km' ? 'លើកដាក់ចុះ' : 'UNLOADING'}</option>
                  <option value="HANDLING">{locale === 'km' ? 'ចាត់ចែងទំនិញ' : 'HANDLING'}</option>
                  <option value="OTHER">{locale === 'km' ? 'ផ្សេងៗ' : 'OTHER'}</option>
                </select>
                <input
                  required
                  value={chDesc}
                  onChange={(e) => setChDesc(e.target.value)}
                  placeholder={locale === 'km' ? 'ការពិពណ៌នា (មិនស្ទួនក្នុងបញ្ជាទិញតែមួយ)' : 'Description (unique per PO)'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <select
                  value={chCurrency}
                  onChange={(e) => setChCurrency(e.target.value as CurrencyCode)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="USD">{locale === 'km' ? 'ដុល្លារ' : 'USD'}</option>
                  <option value="KHR">{locale === 'km' ? 'រៀល' : 'KHR'}</option>
                </select>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={chAmount}
                  onChange={(e) => setChAmount(e.target.value)}
                  placeholder={locale === 'km' ? 'ចំនួនទឹកប្រាក់' : 'Amount'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
                <select
                  value={chAlloc}
                  onChange={(e) => setChAlloc(e.target.value as CostAllocationMethod)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="BY_QTY">{locale === 'km' ? 'តាមបរិមាណ' : 'BY_QTY'}</option>
                  <option value="BY_VALUE">{locale === 'km' ? 'តាមតម្លៃ' : 'BY_VALUE'}</option>
                  <option value="BY_WEIGHT">{locale === 'km' ? 'តាមទម្ងន់' : 'BY_WEIGHT'}</option>
                </select>
              </div>
              <label className="inline-flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={chInclude}
                  onChange={(e) => setChInclude(e.target.checked)}
                />
                <span>{locale === 'km' ? 'រាប់បញ្ចូលក្នុងថ្លៃដើមស្តុក' : 'Include in Inventory Cost (WAC)'}</span>
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowChargeForm(false)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.controls.save}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខបញ្ជាទិញ' : 'PO #'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ការពិពណ៌នា' : 'Description'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ថ្លៃដើមស្តុក' : 'Inventory Cost'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'វិធីសាស្ត្រ' : 'Method'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'ទឹកប្រាក់ (ដុល្លារ)' : 'Amount (USD)'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {charges.map((ch) => (
                    <tr key={ch.id}>
                      <td className="px-4 py-3 font-mono text-xs">{ch.purchase_orders?.po_number}</td>
                      <td className="px-4 py-3 text-xs">{ch.charge_type}</td>
                      <td className="px-4 py-3 text-xs">{ch.description}</td>
                      <td className="px-4 py-3 text-xs">
                        {locale === 'km'
                          ? ch.include_in_inventory_cost
                            ? 'រាប់បញ្ចូល'
                            : 'មិនរាប់បញ្ចូល'
                          : ch.include_in_inventory_cost
                            ? 'Included'
                            : 'Excluded'}
                      </td>
                      <td className="px-4 py-3 text-xs">{ch.allocation_method}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold">
                        {formatMoney(Number(ch.amount_usd), 'USD')}
                      </td>
                    </tr>
                  ))}
                  {charges.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                        {locale === 'km' ? 'មិនទាន់មានចំណាយបន្ថែមទេ' : 'No additional charges recorded'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 4. WAC HISTORY & POST-RECEIPT COST ADJUSTMENTS */}
      {subTab === 'wac' && (
        <div className="space-y-6">
          {showCostAdjForm && (
            <form
              onSubmit={(e) => void handleCreateCostAdjustment(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select
                  required
                  value={adjReceiptItemId}
                  onChange={(e) => setAdjReceiptItemId(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="">
                    {locale === 'km' ? 'ជ្រើសរើសមុខទំនិញទទួលរួច...' : 'Select confirmed receipt item...'}
                  </option>
                  {confirmedReceiptItems.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.receiptNumber} · {it.product_variants?.sku} ({locale === 'km' ? 'ថ្លៃចាស់៖' : 'Old:'}{' '}
                      {formatMoney(Number(it.received_unit_cost_usd), 'USD')})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  required
                  value={adjNewCostUsd}
                  onChange={(e) => setAdjNewCostUsd(e.target.value)}
                  placeholder={locale === 'km' ? 'ថ្លៃដើមឯកតាថ្មី (ដុល្លារ)' : 'New Unit Cost USD'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
                <input
                  required
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder={locale === 'km' ? 'មូលហេតុនៃការកែតម្រូវថ្លៃដើម' : 'Reason for post-receipt adjustment'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCostAdjForm(false)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.phase3.submit}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
              {locale === 'km' ? 'សំណើកែតម្រូវថ្លៃដើមក្រោយទទួលទំនិញ' : 'Post-Receipt Cost Adjustments'}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">{locale === 'km' ? 'លេខកែតម្រូវ' : 'Adj #'}</th>
                    <th className="px-4 py-2.5">{locale === 'km' ? 'លេខកូដទំនិញ' : 'SKU'}</th>
                    <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'ចាស់ → ថ្មី' : 'Old → New'}</th>
                    <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'ផលប៉ះពាល់ស្តុកនៅសល់' : 'Remaining Inv Impact'}</th>
                    <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'ផលប៉ះពាល់តម្លៃដើមលក់រួច' : 'Sold COGS Impact'}</th>
                    <th className="px-4 py-2.5">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                    <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Action'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {costAdjustments.map((adj) => (
                    <tr key={adj.id}>
                      <td className="px-4 py-2.5 font-mono">{adj.adjustment_number}</td>
                      <td className="px-4 py-2.5 font-mono">{adj.product_variants?.sku}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        {formatMoney(Number(adj.old_unit_cost_usd), 'USD')} →{' '}
                        {formatMoney(Number(adj.new_unit_cost_usd), 'USD')}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        {formatMoney(Number(adj.remaining_inventory_impact_usd), 'USD')}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        {formatMoney(Number(adj.sold_cogs_impact_usd), 'USD')}
                      </td>
                      <td className="px-4 py-2.5">{adj.status}</td>
                      <td className="px-4 py-2.5 text-right">
                        {adj.status === 'PENDING_APPROVAL' &&
                          canApprove &&
                          (adj.requested_by !== profile?.id || isAdmin) && (
                            <span className="inline-flex gap-2">
                              <button
                                type="button"
                                onClick={() => requestCostAdjDecision(adj, 'approve')}
                                className="text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                              >
                                {messages.phase3.approve}
                              </button>
                              <button
                                type="button"
                                onClick={() => requestCostAdjDecision(adj, 'reject')}
                                className="text-red-600 hover:underline cursor-pointer"
                              >
                                {messages.phase3.reject}
                              </button>
                            </span>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
              {locale === 'km' ? 'ប្រវត្តិគណនាថ្លៃដើមមធ្យម' : 'Immutable Variant WAC History'}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">{locale === 'km' ? 'លេខកូដទំនិញ' : 'SKU'}</th>
                    <th className="px-4 py-2.5">{locale === 'km' ? 'លេខទទួល' : 'Receipt #'}</th>
                    <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'ទិញ / ដឹកជញ្ជូន / បន្ថែម' : 'Purchase / Ship / Add'}</th>
                    <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'ថ្លៃដើមឯកតាសរុប' : 'Landed Unit'}</th>
                    <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'ថ្លៃមធ្យមមុន → ក្រោយ' : 'WAC Before → After'}</th>
                    <th className="px-4 py-2.5 text-right">{locale === 'km' ? 'អត្រាប្តូរប្រាក់' : 'FX'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {wacHistory.map((h) => (
                    <tr key={h.id}>
                      <td className="px-4 py-2.5 font-mono">{h.product_variants?.sku}</td>
                      <td className="px-4 py-2.5 font-mono">{h.purchase_receipts?.receipt_number ?? 'ADJ'}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        {formatMoney(Number(h.purchase_cost_usd), 'USD')} /{' '}
                        {formatMoney(Number(h.shipping_cost_usd), 'USD')} /{' '}
                        {formatMoney(Number(h.additional_cost_usd), 'USD')}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        {formatMoney(Number(h.allocated_unit_cost_usd), 'USD')}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-semibold">
                        {formatMoney(Number(h.wac_before_usd), 'USD')} →{' '}
                        {formatMoney(Number(h.wac_after_usd), 'USD')}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        {Number(h.fx_rate_snapshot)}
                      </td>
                    </tr>
                  ))}
                  {wacHistory.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                        {locale === 'km' ? 'មិនទាន់មានប្រវត្តិថ្លៃដើមមធ្យមទេ' : 'No WAC snapshots yet'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 5. PURCHASE RETURNS */}
      {subTab === 'returns' && (
        <div className="space-y-5">
          {showReturnForm && (
            <form
              onSubmit={(e) => void handleCreateReturn(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select
                  required
                  value={retReceiptId}
                  onChange={(e) => {
                    setRetReceiptId(e.target.value);
                    setRetItemId('');
                  }}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="">
                    {locale === 'km' ? 'ជ្រើសរើសប័ណ្ណទទួលទំនិញរួច...' : 'Select Confirmed Receipt...'}
                  </option>
                  {confirmedReceipts.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.receipt_number} · {r.purchase_orders?.po_number}
                    </option>
                  ))}
                </select>
                <select
                  required
                  value={retItemId}
                  onChange={(e) => setRetItemId(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="">
                    {locale === 'km' ? 'ជ្រើសរើសមុខទំនិញទទួល...' : 'Select Receipt Item...'}
                  </option>
                  {(confirmedReceipts.find((r) => r.id === retReceiptId)?.items ?? [])
                    .filter((it) => it.received_qty_pcs - it.returned_qty_pcs > 0)
                    .map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.product_variants?.sku} ({locale === 'km' ? 'អាចប្រគល់បាន៖' : 'Eligible:'}{' '}
                        {it.received_qty_pcs - it.returned_qty_pcs} {locale === 'km' ? 'ឯកតា' : 'PCS'})
                      </option>
                    ))}
                </select>
                <input
                  type="number"
                  min={1}
                  required
                  value={retQty}
                  onChange={(e) => setRetQty(e.target.value)}
                  placeholder={locale === 'km' ? 'ចំនួនប្រគល់ត្រឡប់ (ឯកតា)' : 'Return Qty PCS'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
                <select
                  value={retCondition}
                  onChange={(e) => setRetCondition(e.target.value as 'AVAILABLE' | 'DAMAGED')}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="AVAILABLE">{locale === 'km' ? 'ប្រើប្រាស់បាន' : 'AVAILABLE'}</option>
                  <option value="DAMAGED">{locale === 'km' ? 'ខូចខាត' : 'DAMAGED'}</option>
                </select>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={retRefundUsd}
                  onChange={(e) => setRetRefundUsd(e.target.value)}
                  placeholder={locale === 'km' ? 'ប្រាក់សងវិញពីអ្នកផ្គត់ផ្គង់ (ដុល្លារ)' : 'Supplier Refund USD'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={retPayableRedUsd}
                  onChange={(e) => setRetPayableRedUsd(e.target.value)}
                  placeholder={locale === 'km' ? 'កាត់បន្ថយបំណុលត្រូវបង់ (ដុល្លារ)' : 'Payable Reduction USD'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
              </div>
              <input
                required
                value={retReason}
                onChange={(e) => setRetReason(e.target.value)}
                placeholder={locale === 'km' ? 'មូលហេតុនៃការប្រគល់ត្រឡប់...' : 'Return Reason...'}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowReturnForm(false)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.controls.save}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខប្រគល់ត្រឡប់' : 'Return #'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'បញ្ជាទិញ / ការទទួល' : 'PO / Receipt'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'មូលហេតុ' : 'Reason'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'ប្រាក់សងវិញ' : 'Refund'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'កាត់បន្ថយបំណុលត្រូវបង់' : 'Payable Reduction'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {returns.map((ret) => (
                    <tr key={ret.id}>
                      <td className="px-4 py-3 font-mono text-xs font-semibold">{ret.return_number}</td>
                      <td className="px-4 py-3 font-mono text-xs">
                        {ret.purchase_orders?.po_number} · {ret.purchase_receipts?.receipt_number}
                      </td>
                      <td className="px-4 py-3 text-xs">{ret.reason}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs">
                        {formatMoney(Number(ret.total_refund_usd), 'USD')}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                        {formatMoney(Number(ret.total_payable_reduction_usd), 'USD')}
                      </td>
                    </tr>
                  ))}
                  {returns.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                        {locale === 'km' ? 'មិនទាន់មានការប្រគល់ទំនិញត្រឡប់ទេ' : 'No purchase returns yet'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <CameraBarcodeScannerModal
        open={rcvScannerOpen}
        locale={locale}
        title={
          locale === 'km'
            ? 'ស្កេនបាកូដទទួលទំនិញចូលឃ្លាំង'
            : 'Scan-to-Receive Warehouse Goods'
        }
        subtitle={orders.find((o) => o.id === rcvPoId)?.po_number}
        summaryText={
          locale === 'km'
            ? `បានស្កេន ${rcvSummary.totalScanned} / ${rcvSummary.totalRemaining} ឯកតា`
            : `${rcvSummary.totalScanned} / ${rcvSummary.totalRemaining} PCS ready`
        }
        onClose={() => setRcvScannerOpen(false)}
        onSwitchToManualInput={() => {
          rcvScanInputRef.current?.focus();
        }}
        onCodeScanned={(code) => handleScanReceivingCode(code, { fromCamera: true })}
      />

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
