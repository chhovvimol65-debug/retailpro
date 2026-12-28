import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { ActionConfirmDialog, type ConfirmActionSpec } from '@/src/components/common/ActionConfirmDialog';
import {
  CameraBarcodeScannerModal,
  type CameraBarcodeScanOutcome,
} from '@/src/components/common/CameraBarcodeScannerModal';
import { Phase3SchemaNotice, usePhase3SchemaReady } from '@/src/components/common/Phase3SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import {
  summarizeInventoryAnomalies,
  type InventoryAnomalyCounts,
} from '@/src/lib/utils/inventory';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  InventoryBalanceRecord,
  ProductRecord,
  StockCondition,
  StockMovementRecord,
  VarianceReasonRecord,
  WarehouseLocationRecord,
} from '@/src/types/domain';

interface AdjustmentRecord {
  id: string;
  adjustment_number: string;
  adjustment_kind: string;
  status: string;
  total_shortage_usd: number;
  total_surplus_usd: number;
  notes: string | null;
  requested_by: string;
  created_at: string;
  user_profiles?: { email?: string } | null;
  stock_adjustment_items?: Array<{
    id: string;
    quantity_delta_pcs: number;
    stock_condition: string;
    product_variants?: { sku?: string } | null;
    warehouse_locations?: { location_code?: string } | null;
  }>;
}

type InvSubTab = 'balances' | 'locations' | 'adjustments' | 'movements';

export function InventoryPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const schemaReady = usePhase3SchemaReady();

  const [subTab, setSubTab] = useState<InvSubTab>('balances');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [balances, setBalances] = useState<InventoryBalanceRecord[]>([]);
  const [locations, setLocations] = useState<WarehouseLocationRecord[]>([]);
  const [movements, setMovements] = useState<StockMovementRecord[]>([]);
  const [adjustments, setAdjustments] = useState<AdjustmentRecord[]>([]);
  const [reasons, setReasons] = useState<VarianceReasonRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);

  // Filters & Anomaly Summary
  const [search, setSearch] = useState('');
  const [conditionFilter, setConditionFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [alertFilter, setAlertFilter] = useState('');
  const [anomalyCounts, setAnomalyCounts] = useState<InventoryAnomalyCounts>({
    negativeCount: 0,
    outOfStockCount: 0,
    lowStockCount: 0,
    damagedOrLostCount: 0,
  });
  const [scannerTarget, setScannerTarget] = useState<'SEARCH' | 'ADJUSTMENT' | null>(null);
  const adjFormRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Adjustment Form
  const [showAdjForm, setShowAdjForm] = useState(false);
  const [adjKind, setAdjKind] = useState<'OPENING_STOCK' | 'MANUAL_ADJUSTMENT'>('OPENING_STOCK');
  const [adjReasonId, setAdjReasonId] = useState('');
  const [adjVariantId, setAdjVariantId] = useState('');
  const [adjLocationId, setAdjLocationId] = useState('');
  const [adjCondition, setAdjCondition] = useState<StockCondition>('AVAILABLE');
  const [adjDeltaPcs, setAdjDeltaPcs] = useState(10);
  const [adjUnitCost, setAdjUnitCost] = useState(0);
  const [adjNotes, setAdjNotes] = useState('');

  // Location Form
  const [showLocForm, setShowLocForm] = useState(false);
  const [editingLocId, setEditingLocId] = useState<string | null>(null);
  const [locCode, setLocCode] = useState('');
  const [locRack, setLocRack] = useState('R1');
  const [locShelf, setLocShelf] = useState('S1');
  const [locBin, setLocBin] = useState('B1');
  const [locMaxPcs, setLocMaxPcs] = useState('120');
  const [locMaxWeight, setLocMaxWeight] = useState('150');
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

  // Quick Variance Reason Form
  const [showReasonForm, setShowReasonForm] = useState(false);
  const [reasonCode, setReasonCode] = useState('OPENING_INIT');
  const [reasonNameEn, setReasonNameEn] = useState('Opening Stock Initialization');
  const [reasonNameKm, setReasonNameKm] = useState('ស្តុកបើកដំបូង');
  const [reasonCategory, setReasonCategory] = useState<
    'OPENING' | 'SHORTAGE' | 'SURPLUS' | 'DAMAGE' | 'LOSS' | 'RECOVERY'
  >('OPENING');
  const [reasonTreatment, setReasonTreatment] = useState<
    'EXPENSE_LOSS' | 'INVENTORY_ADJUSTMENT' | 'NO_FINANCIAL_POSTING'
  >('NO_FINANCIAL_POSTING');

  const canAdjust = hasPermission('inventory.adjust');
  const canApprove = hasPermission('inventory.approve');
  const canManageSettings = hasPermission('settings.manage');
  const canViewCost =
    hasPermission('reports.view') ||
    hasPermission('purchases.view') ||
    canApprove ||
    canAdjust;
  const isAdmin = profile?.roleKey === 'admin';

  const loadData = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const balQs = new URLSearchParams();
      if (search.trim()) balQs.set('search', search.trim());
      if (conditionFilter) balQs.set('condition', conditionFilter);
      if (locationFilter) balQs.set('locationId', locationFilter);
      if (alertFilter) balQs.set('alert', alertFilter);

      const [balRes, locRes, movRes, adjRes, rsnRes, prodRes] = await Promise.all([
        apiFetch<{ ok: true; balances: InventoryBalanceRecord[] }>(
          `/api/inventory/balances?${balQs.toString()}`,
          { accessToken, locale },
        ),
        apiFetch<{ ok: true; locations: WarehouseLocationRecord[] }>('/api/warehouse/locations', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; movements: StockMovementRecord[] }>(
          '/api/inventory/movements?page=1&pageSize=40',
          { accessToken, locale },
        ),
        apiFetch<{ ok: true; adjustments: AdjustmentRecord[] }>('/api/inventory/adjustments', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; reasons: VarianceReasonRecord[] }>('/api/inventory/variance-reasons', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; products: ProductRecord[] }>('/api/products?page=1&pageSize=50', {
          accessToken,
          locale,
        }),
      ]);

      setBalances(balRes.balances);
      if (!alertFilter && !conditionFilter && !locationFilter && !search.trim()) {
        setAnomalyCounts(summarizeInventoryAnomalies(balRes.balances));
      }
      setLocations(locRes.locations);
      setMovements(movRes.movements);
      setAdjustments(adjRes.adjustments);
      setReasons(rsnRes.reasons);
      setProducts(prodRes.products);

      const defaultLoc = locRes.locations.find((l) => l.isActive) ?? locRes.locations[0];
      if (!adjLocationId && defaultLoc) {
        setAdjLocationId(defaultLoc.id);
      }
      if (!adjReasonId && rsnRes.reasons[0]) {
        setAdjReasonId(rsnRes.reasons[0].id);
      }
      const firstVariant = prodRes.products.flatMap((p) => p.variants ?? [])[0];
      if (!adjVariantId && firstVariant) {
        setAdjVariantId(firstVariant.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    adjLocationId,
    adjReasonId,
    adjVariantId,
    alertFilter,
    conditionFilter,
    locale,
    locationFilter,
    messages.errors.INTERNAL_ERROR,
    search,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const allVariants = products.flatMap((p) =>
    (p.variants ?? []).map((v) => ({
      ...v,
      productName: locale === 'km' ? p.nameKm : p.nameEn,
      productBarcode: p.barcode ?? null,
    })),
  );

  const startQuickAdjustment = (b: InventoryBalanceRecord) => {
    const isNegative = b.quantityPcs < 0;
    const preferredReason =
      reasons.find((r) => r.category === (isNegative ? 'SURPLUS' : 'SHORTAGE')) ??
      reasons.find((r) => r.category === 'OPENING') ??
      reasons[0];
    setAdjKind('MANUAL_ADJUSTMENT');
    if (preferredReason) {
      setAdjReasonId(preferredReason.id);
    }
    setAdjVariantId(b.variantId);
    setAdjLocationId(b.locationId);
    setAdjCondition(b.stockCondition);
    setAdjDeltaPcs(isNegative ? Math.abs(b.quantityPcs) : 1);
    setAdjUnitCost(typeof b.wacUsdSnapshot === 'number' ? b.wacUsdSnapshot : 0);
    setAdjNotes(
      isNegative
        ? locale === 'km'
          ? `ដោះស្រាយស្តុកអវិជ្ជមាន (${b.quantityPcs} -> 0 PCS)`
          : `Resolve negative stock anomaly (${b.quantityPcs} -> 0 PCS)`
        : locale === 'km'
          ? `កែតម្រូវស្តុកពី ${b.locationCode}`
          : `Quick balance adjustment @ ${b.locationCode}`,
    );
    setShowAdjForm(true);
    setError(null);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        adjFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  const handleInventoryCameraScan = async (
    rawCode: string,
  ): Promise<CameraBarcodeScanOutcome> => {
    const trimmed = rawCode.trim();
    const norm = trimmed.toLowerCase();
    if (!norm) return { status: 'IGNORED' };

    if (scannerTarget === 'ADJUSTMENT') {
      const matched = allVariants.find(
        (v) =>
          v.sku.toLowerCase() === norm ||
          (v.productBarcode ?? '').trim().toLowerCase() === norm,
      );
      if (!matched) {
        return {
          status: 'NOT_FOUND',
          title:
            locale === 'km'
              ? 'រកមិនឃើញទំនិញក្នុងបញ្ជីកែតម្រូវ'
              : 'Variant not found for adjustment',
          subtitle: trimmed,
        };
      }
      setAdjVariantId(matched.id);
      if (matched.locationOverrideId) {
        setAdjLocationId(matched.locationOverrideId);
      }
      if (typeof matched.currentWacUsd === 'number' && matched.currentWacUsd > 0) {
        setAdjUnitCost(matched.currentWacUsd);
      }
      return {
        status: 'SUCCESS',
        title: matched.productName,
        subtitle: matched.sku,
      };
    }

    setSearch(trimmed);
    setSubTab('balances');
    setNotice(
      locale === 'km'
        ? `បានស្វែងរកស្តុកតាមបាកូដ៖ ${trimmed}`
        : `Filtered inventory by scanned code: ${trimmed}`,
    );
    return {
      status: 'SUCCESS',
      title: locale === 'km' ? 'រកឃើញបាកូដរួចរាល់' : 'Barcode captured',
      subtitle: trimmed,
    };
  };

  const handleCreateAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: true; adjustmentNumber: string; autoApproved?: boolean }>(
        '/api/inventory/adjustments',
        {
          method: 'POST',
          accessToken,
          locale,
          body: {
            adjustmentKind: adjKind,
            reasonId: adjReasonId,
            notes: adjNotes,
            autoSubmit: true,
            items: [
              {
                variantId: adjVariantId,
                locationId: adjLocationId,
                stockCondition: adjCondition,
                quantityDeltaPcs: Number(adjDeltaPcs),
                unitCostUsd: Number(adjUnitCost),
              },
            ],
          },
        },
      );
      setShowAdjForm(false);
      setAdjNotes('');
      setNotice(
        res.autoApproved
          ? locale === 'km'
            ? `បានកែតម្រូវ និងអនុម័តស្តុក ${res.adjustmentNumber} ដោយស្វ័យប្រវត្តិ`
            : `Adjustment ${res.adjustmentNumber} auto-approved & posted to stock.`
          : locale === 'km'
            ? `បានបង្កើតឯកសារកែតម្រូវស្តុក ${res.adjustmentNumber} (រង់ចាំការអនុម័ត)`
            : `Adjustment ${res.adjustmentNumber} submitted for approval.`,
      );
      setSubTab('adjustments');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestAdjustmentDecision = (
    adj: AdjustmentRecord,
    decision: 'approve' | 'reject',
  ) => {
    const lineNotes = (adj.stock_adjustment_items ?? []).map((it) => {
      const sign = it.quantity_delta_pcs > 0 ? `+${it.quantity_delta_pcs}` : `${it.quantity_delta_pcs}`;
      return `${it.product_variants?.sku ?? 'SKU'} @ ${it.warehouse_locations?.location_code ?? 'LOC'}: ${sign} PCS (${it.stock_condition})`;
    });
    const isApprove = decision === 'approve';
    setConfirmRequest({
      severity: isApprove ? 'info' : 'danger',
      title: isApprove
        ? locale === 'km'
          ? 'បញ្ជាក់ការអនុម័តកែតម្រូវស្តុក'
          : 'Confirm Stock Adjustment Approval'
        : locale === 'km'
          ? 'បញ្ជាក់ការបដិសេធកែតម្រូវស្តុក'
          : 'Confirm Stock Adjustment Rejection',
      targetLabel: adj.adjustment_number,
      targetMeta: `${adj.adjustment_kind} · ${adj.user_profiles?.email ?? '—'}`,
      description: isApprove
        ? locale === 'km'
          ? 'ការអនុម័តនឹងកត់ត្រាបរិមាណស្តុក និងចលនាស្តុកជាផ្លូវការ។'
          : 'Approving posts these stock deltas to WH-MAIN balances and creates immutable stock movements.'
        : locale === 'km'
          ? 'ការបដិសេធនឹងបញ្ឈប់ឯកសារកែតម្រូវនេះដោយមិនប៉ះពាល់ដល់ស្តុកឡើយ។'
          : 'Rejecting closes this adjustment request without altering warehouse stock balances.',
      impactNotes: lineNotes.length > 0 ? lineNotes : undefined,
      showReason: !isApprove,
      requireReason: !isApprove,
      minReasonLength: 3,
      confirmLabel: isApprove ? messages.phase3.approve : messages.phase3.reject,
      onConfirm: async (reason) => {
        if (!accessToken) return;
        setError(null);
        setNotice(null);
        try {
          if (isApprove) {
            await apiFetch(`/api/inventory/adjustments/${adj.id}/approve`, {
              method: 'POST',
              accessToken,
              locale,
            });
            setNotice(
              locale === 'km'
                ? `បានអនុម័ត និងកត់ត្រាស្តុក ${adj.adjustment_number} រួចរាល់។`
                : `Adjustment ${adj.adjustment_number} approved and posted.`,
            );
          } else {
            await apiFetch(`/api/inventory/adjustments/${adj.id}/reject`, {
              method: 'POST',
              accessToken,
              locale,
              body: { reason },
            });
            setNotice(
              locale === 'km'
                ? `បានបដិសេធ ${adj.adjustment_number}។`
                : `Adjustment ${adj.adjustment_number} rejected.`,
            );
          }
          await loadData();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const resetLocationForm = () => {
    setEditingLocId(null);
    setLocCode('');
    setLocRack('R1');
    setLocShelf('S1');
    setLocBin('B1');
    setLocMaxPcs('120');
    setLocMaxWeight('150');
    setShowLocForm(false);
  };

  const startEditLocation = (loc: WarehouseLocationRecord) => {
    setEditingLocId(loc.id);
    setLocCode(loc.locationCode);
    setLocRack(loc.rack);
    setLocShelf(loc.shelf);
    setLocBin(loc.bin);
    setLocMaxPcs(loc.maxPcsCapacity != null ? String(loc.maxPcsCapacity) : '');
    setLocMaxWeight(loc.maxWeightKg != null ? String(loc.maxWeightKg) : '');
    setShowLocForm(true);
  };

  const handleSaveLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const payload = {
        locationCode: locCode.trim().toUpperCase(),
        rack: locRack.trim().toUpperCase(),
        shelf: locShelf.trim().toUpperCase(),
        bin: locBin.trim().toUpperCase(),
        maxPcsCapacity: locMaxPcs ? Number(locMaxPcs) : null,
        maxWeightKg: locMaxWeight ? Number(locMaxWeight) : null,
      };
      if (editingLocId) {
        await apiFetch(`/api/warehouse/locations/${editingLocId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: payload,
        });
        setNotice(
          locale === 'km'
            ? `បានកែប្រែទីតាំងឃ្លាំង ${payload.locationCode}`
            : `Updated warehouse location ${payload.locationCode}.`,
        );
      } else {
        await apiFetch('/api/warehouse/locations', {
          method: 'POST',
          accessToken,
          locale,
          body: { ...payload, isActive: true },
        });
        setNotice(
          locale === 'km'
            ? `បានបង្កើតទីតាំងឃ្លាំង ${payload.locationCode}`
            : `Created warehouse location ${payload.locationCode}.`,
        );
      }
      resetLocationForm();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleLocation = (loc: WarehouseLocationRecord) => {
    const nextActive = !loc.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive ? messages.confirm.activateTitle : messages.confirm.deactivateTitle,
      targetLabel: loc.locationCode,
      targetMeta: `${loc.rack} / ${loc.shelf} / ${loc.bin}`,
      description: nextActive
        ? locale === 'km'
          ? 'ការបើកដំណើរការឡើងវិញនឹងអនុញ្ញាតឱ្យជ្រើសទីតាំងនេះក្នុងប្រតិបត្តិការស្តុក។'
          : 'Activating restores this rack/bin location for receiving and stock adjustments.'
        : locale === 'km'
          ? 'ការផ្អាកដំណើរការនឹងលាក់ទីតាំងនេះពីជម្រើសថ្មី ដោយរក្សាទុកប្រវត្តិចលនាស្តុកចាស់។'
          : 'Deactivating hides this location from new adjustments while preserving stock history.',
      showReason: true,
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        setNotice(null);
        try {
          await apiFetch(`/api/warehouse/locations/${loc.id}`, {
            method: 'PATCH',
            accessToken,
            locale,
            body: { isActive: nextActive },
          });
          setNotice(
            locale === 'km'
              ? `បានធ្វើបច្ចុប្បន្នភាពស្ថានភាពទីតាំង ${loc.locationCode}`
              : `Location ${loc.locationCode} ${nextActive ? 'activated' : 'deactivated'}.`,
          );
          await loadData();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const requestDeleteLocation = (loc: WarehouseLocationRecord) => {
    setConfirmRequest({
      severity: 'danger',
      title: messages.confirm.deleteTitle,
      targetLabel: loc.locationCode,
      targetMeta: `${loc.rack} / ${loc.shelf} / ${loc.bin}`,
      description:
        locale === 'km'
          ? 'ប្រព័ន្ធអនុញ្ញាតឱ្យលុបតែទីតាំងណាដែលមិនទាន់មានស្តុក ចលនាស្តុក ឬទំនិញភ្ជាប់ប៉ុណ្ណោះ។'
          : 'Warehouse locations can only be permanently deleted when no stock balances, movements, or product defaults reference them.',
      impactNotes: [
        locale === 'km'
          ? 'បើទីតាំងនេះធ្លាប់ប្រើរួចហើយ ប្រព័ន្ធនឹងបដិសេធការលុប ហើយអ្នកអាចប្រើ "ផ្អាកដំណើរការ" ជំនួសវិញ។'
          : 'If referenced by stock or movements, deletion will be safely blocked (use Deactivate instead).',
      ],
      requireReason: true,
      minReasonLength: 3,
      confirmLabel: messages.controls.delete,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        setNotice(null);
        try {
          await apiFetch(`/api/warehouse/locations/${loc.id}`, {
            method: 'DELETE',
            accessToken,
            locale,
          });
          setNotice(
            locale === 'km'
              ? `បានលុបទីតាំង ${loc.locationCode}`
              : `Deleted location ${loc.locationCode}.`,
          );
          await loadData();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const handleCreateReason = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: true; id: string }>('/api/inventory/variance-reasons', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          code: reasonCode.trim().toUpperCase(),
          nameEn: reasonNameEn.trim(),
          nameKm: reasonNameKm.trim(),
          category: reasonCategory,
          financialTreatment: reasonTreatment,
          requiresEvidence: false,
          isActive: true,
        },
      });
      setAdjReasonId(res.id);
      setShowReasonForm(false);
      setNotice(
        locale === 'km'
          ? 'បានបង្កើតហេតុផលកែតម្រូវស្តុករួចរាល់។'
          : 'Variance reason created.',
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase3.inventoryTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.phase3.inventorySubtitle}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>

          {canAdjust && (
            <button
              type="button"
              onClick={() => setShowAdjForm((prev) => !prev)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase3.openingStockBtn}</span>
            </button>
          )}
        </div>
      </div>

      <Phase3SchemaNotice schemaReady={schemaReady} />

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {showAdjForm && (
        <div ref={adjFormRef} className="space-y-4">
          <form
            onSubmit={handleCreateAdjustment}
            className="p-5 sm:p-6 rounded-xl bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800/70 shadow-sm space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold">{messages.phase3.openingStockBtn}</h2>
                <button
                  type="button"
                  onClick={() => setScannerTarget('ADJUSTMENT')}
                  className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1 rounded-lg border border-teal-300 dark:border-teal-700 bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 text-xs font-medium cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{locale === 'km' ? 'ស្កេនជ្រើសទំនិញ' : 'Scan Variant'}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setShowAdjForm(false)}
                className="text-xs text-slate-500 cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
            </div>

            {(locations.length === 0 || reasons.length === 0) && (
              <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-2">
                <p>
                  {locale === 'km'
                    ? 'មិនទាន់មានទិន្នន័យទីតាំងឃ្លាំង ឬមូលហេតុភាពខុសគ្នានៅក្នុងមូលដ្ឋានទិន្នន័យទេ។ សូមដំណើរការឯកសារ supabase/seed_phase3.sql នៅក្នុង Supabase SQL Editor ឬបង្កើតដោយផ្ទាល់ខាងក្រោម៖'
                    : 'No WH-MAIN locations or variance reasons found yet. Run supabase/seed_phase3.sql in Supabase SQL Editor or create them directly below (Admin):'}
                </p>
                {canManageSettings && (
                  <div className="flex flex-wrap gap-2">
                    {locations.length === 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSubTab('locations');
                          setShowLocForm(true);
                          setShowAdjForm(false);
                        }}
                        className="px-2.5 py-1 rounded bg-amber-700 hover:bg-amber-800 text-white text-[11px] font-medium cursor-pointer"
                      >
                        {locale === 'km' ? '+ បន្ថែមទីតាំងឃ្លាំង' : '+ Add WH-MAIN Location'}
                      </button>
                    )}
                    {reasons.length === 0 && (
                      <button
                        type="button"
                        onClick={() => setShowReasonForm(true)}
                        className="px-2.5 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-medium cursor-pointer"
                      >
                        {locale === 'km' ? '+ បន្ថែមមូលហេតុភាពខុសគ្នា' : '+ Add Variance Reason'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</span>
                <select
                  value={adjKind}
                  onChange={(e) =>
                    setAdjKind(e.target.value as 'OPENING_STOCK' | 'MANUAL_ADJUSTMENT')
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="OPENING_STOCK">
                    {locale === 'km' ? 'ស្តុកបើកដំបូង' : 'Opening Stock'}
                  </option>
                  <option value="MANUAL_ADJUSTMENT">
                    {locale === 'km' ? 'កែតម្រូវដោយដៃ' : 'Manual Adjustment'}
                  </option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ប្រភេទរងទំនិញ' : 'Variant'}
                </span>
                <select
                  required
                  value={adjVariantId}
                  onChange={(e) => setAdjVariantId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="">--</option>
                  {allVariants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.sku} · {v.productName}
                    </option>
                  ))}
                </select>
              </label>

              <div className="block space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'ទីតាំងឃ្លាំង' : 'Location (WH-MAIN)'}
                  </span>
                  {canManageSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        setSubTab('locations');
                        setShowLocForm(true);
                        setShowAdjForm(false);
                      }}
                      className="text-[11px] text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                    >
                      {locale === 'km' ? '+ បន្ថែម' : '+ Add'}
                    </button>
                  )}
                </div>
                <select
                  required
                  value={adjLocationId}
                  onChange={(e) => setAdjLocationId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="">--</option>
                  {locations
                    .filter((l) => l.isActive)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.locationCode}
                      </option>
                    ))}
                </select>
              </div>

              <div className="block space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">
                    {locale === 'km' ? 'មូលហេតុភាពខុសគ្នា' : 'Variance Reason'}
                  </span>
                  {canManageSettings && (
                    <button
                      type="button"
                      onClick={() => setShowReasonForm((prev) => !prev)}
                      className="text-[11px] text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                    >
                      {locale === 'km' ? '+ បន្ថែម' : '+ Add'}
                    </button>
                  )}
                </div>
                <select
                  required
                  value={adjReasonId}
                  onChange={(e) => setAdjReasonId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="">--</option>
                  {reasons.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.code} · {locale === 'km' ? r.nameKm : r.nameEn}
                    </option>
                  ))}
                </select>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ស្ថានភាពស្តុក' : 'Condition'}
                </span>
                <select
                  value={adjCondition}
                  onChange={(e) => setAdjCondition(e.target.value as StockCondition)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="AVAILABLE">{locale === 'km' ? 'អាចប្រើបាន' : 'Available'}</option>
                  <option value="DAMAGED">{locale === 'km' ? 'ខូចខាត' : 'Damaged'}</option>
                  <option value="LOST">{locale === 'km' ? 'បាត់បង់' : 'Lost'}</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'បម្រែបម្រួលចំនួន (+/-)' : 'Delta PCS (+/-)'}
                </span>
                <input
                  type="number"
                  required
                  value={adjDeltaPcs}
                  onChange={(e) => setAdjDeltaPcs(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ថ្លៃដើមឯកតា (ដុល្លារ)' : 'Unit Cost (USD)'}
                </span>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={adjUnitCost}
                  onChange={(e) => setAdjUnitCost(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'កំណត់សម្គាល់' : 'Notes'}
                </span>
                <input
                  value={adjNotes}
                  onChange={(e) => setAdjNotes(e.target.value)}
                  placeholder={locale === 'km' ? 'មូលហេតុ ឬការបញ្ជាក់...' : 'Reason / remark...'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
              >
                {messages.phase3.submit}
              </button>
            </div>
          </form>

          {showReasonForm && canManageSettings && (
            <form
              onSubmit={handleCreateReason}
              className="p-5 rounded-xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold">
                  {locale === 'km' ? 'បង្កើតមូលហេតុភាពខុសគ្នាថ្មី' : 'Create New Variance Reason'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowReasonForm(false)}
                  className="text-xs text-slate-500 cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                <input
                  required
                  value={reasonCode}
                  onChange={(e) => setReasonCode(e.target.value)}
                  placeholder="OPENING_INIT"
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono uppercase"
                />
                <input
                  required
                  value={reasonNameEn}
                  onChange={(e) => setReasonNameEn(e.target.value)}
                  placeholder={locale === 'km' ? 'ឈ្មោះ (ភាសាអង់គ្លេស)' : 'Name (English)'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <input
                  required
                  value={reasonNameKm}
                  onChange={(e) => setReasonNameKm(e.target.value)}
                  placeholder={locale === 'km' ? 'ឈ្មោះ (ភាសាខ្មែរ)' : 'Name (Khmer)'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <select
                  value={reasonCategory}
                  onChange={(e) =>
                    setReasonCategory(
                      e.target.value as
                        | 'OPENING'
                        | 'SHORTAGE'
                        | 'SURPLUS'
                        | 'DAMAGE'
                        | 'LOSS'
                        | 'RECOVERY',
                    )
                  }
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="OPENING">{locale === 'km' ? 'បើកស្តុកដំបូង' : 'OPENING'}</option>
                  <option value="SURPLUS">{locale === 'km' ? 'ស្តុកលើស' : 'SURPLUS'}</option>
                  <option value="SHORTAGE">{locale === 'km' ? 'ស្តុកខ្វះ' : 'SHORTAGE'}</option>
                  <option value="DAMAGE">{locale === 'km' ? 'ខូចខាត' : 'DAMAGE'}</option>
                  <option value="LOSS">{locale === 'km' ? 'បាត់បង់' : 'LOSS'}</option>
                  <option value="RECOVERY">{locale === 'km' ? 'ទទួលត្រឡប់' : 'RECOVERY'}</option>
                </select>
                <select
                  value={reasonTreatment}
                  onChange={(e) =>
                    setReasonTreatment(
                      e.target.value as
                        | 'EXPENSE_LOSS'
                        | 'INVENTORY_ADJUSTMENT'
                        | 'NO_FINANCIAL_POSTING',
                    )
                  }
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="NO_FINANCIAL_POSTING">
                    {locale === 'km' ? 'មិនកត់ត្រាគណនេយ្យ' : 'NO_FINANCIAL_POSTING'}
                  </option>
                  <option value="INVENTORY_ADJUSTMENT">
                    {locale === 'km' ? 'កែសម្រួលស្តុកទំនិញ' : 'INVENTORY_ADJUSTMENT'}
                  </option>
                  <option value="EXPENSE_LOSS">
                    {locale === 'km' ? 'ចំណាយខាតបង់' : 'EXPENSE_LOSS'}
                  </option>
                </select>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {messages.controls.create}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
        {(
          [
            ['balances', locale === 'km' ? 'សមតុល្យស្តុក' : 'Balances'],
            ['locations', locale === 'km' ? 'ទីតាំង និងចំណុះ' : 'WH-MAIN Locations'],
            ['adjustments', locale === 'km' ? 'ការកែតម្រូវស្តុក' : 'Adjustments'],
            ['movements', locale === 'km' ? 'ប្រវត្តិចលនាស្តុក' : 'Stock Movements'],
          ] as Array<[InvSubTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === key
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 'balances' && (
        <div className="space-y-4">
          {/* Anomaly & Stock Level Quick Strip */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setAlertFilter('');
                setConditionFilter('');
              }}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                alertFilter === '' && conditionFilter === ''
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {locale === 'km' ? 'ស្តុកទាំងអស់' : 'All Stock'}
            </button>

            <button
              type="button"
              onClick={() => {
                setConditionFilter('');
                setAlertFilter((prev) => (prev === 'NEGATIVE' ? '' : 'NEGATIVE'));
              }}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 tabular-nums cursor-pointer transition-colors ${
                alertFilter === 'NEGATIVE'
                  ? 'bg-rose-600 border-rose-600 text-white shadow-xs'
                  : anomalyCounts.negativeCount > 0
                    ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200 hover:bg-rose-100'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                {locale === 'km' ? 'ស្តុកអវិជ្ជមាន (< ០)' : 'Negative Anomaly'} ({anomalyCounts.negativeCount})
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setConditionFilter('');
                setAlertFilter((prev) => (prev === 'LOW' ? '' : 'LOW'));
              }}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium tabular-nums cursor-pointer transition-colors ${
                alertFilter === 'LOW'
                  ? 'bg-amber-600 border-amber-600 text-white'
                  : anomalyCounts.lowStockCount > 0
                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {locale === 'km' ? 'ស្តុកទាប' : 'Low Stock'} ({anomalyCounts.lowStockCount})
            </button>

            <button
              type="button"
              onClick={() => {
                setConditionFilter('');
                setAlertFilter((prev) => (prev === 'OUT' ? '' : 'OUT'));
              }}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium tabular-nums cursor-pointer transition-colors ${
                alertFilter === 'OUT'
                  ? 'bg-slate-700 border-slate-700 text-white'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {locale === 'km' ? 'អស់ស្តុក (០)' : 'Out of Stock'} ({anomalyCounts.outOfStockCount})
            </button>

            {anomalyCounts.damagedOrLostCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setAlertFilter('');
                  setConditionFilter((prev) => (prev === 'DAMAGED' ? '' : 'DAMAGED'));
                }}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium tabular-nums cursor-pointer transition-colors ${
                  conditionFilter === 'DAMAGED'
                    ? 'bg-amber-700 border-amber-700 text-white'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {locale === 'km' ? 'ខូចខាត/បាត់បង់' : 'Damaged/Lost'} ({anomalyCounts.damagedOrLostCount})
              </button>
            )}
          </div>

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-5 flex items-center gap-2">
                <div className="flex-1 flex items-center gap-2 px-3 min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950">
                  <Search className="w-4 h-4 text-slate-400 shrink-0" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={
                      locale === 'km'
                        ? 'ស្វែងរក SKU បាកូដ ឈ្មោះទំនិញ ឬទីតាំង...'
                        : 'SKU, Barcode, Product, Bin...'
                    }
                    className="w-full bg-transparent text-xs focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setScannerTarget('SEARCH')}
                  aria-label={locale === 'km' ? 'ស្កេនបាកូដស្វែងរក' : 'Scan barcode to search'}
                  title={locale === 'km' ? 'ស្កេនកាមេរ៉ា' : 'Camera scan'}
                  className="min-h-[40px] px-3 rounded-lg border border-teal-600/40 bg-teal-50 dark:bg-teal-950/40 hover:bg-teal-100 dark:hover:bg-teal-950/70 text-teal-800 dark:text-teal-300 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                >
                  <Camera className="w-4 h-4 shrink-0" />
                  <span className="hidden xs:inline sm:inline">
                    {locale === 'km' ? 'ស្កេន' : 'Scan'}
                  </span>
                </button>
              </div>
              <select
                value={conditionFilter}
                onChange={(e) => setConditionFilter(e.target.value)}
                className="sm:col-span-2 min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">{locale === 'km' ? 'គ្រប់ស្ថានភាពស្តុក' : 'All Conditions'}</option>
                <option value="AVAILABLE">{locale === 'km' ? 'អាចប្រើបាន' : 'Available'}</option>
                <option value="RETURN_PENDING">
                  {locale === 'km' ? 'រង់ចាំត្រឡប់ចូលស្តុក' : 'Return Pending'}
                </option>
                <option value="DAMAGED">{locale === 'km' ? 'ខូចខាត' : 'Damaged'}</option>
                <option value="LOST">{locale === 'km' ? 'បាត់បង់' : 'Lost'}</option>
              </select>
              <select
                value={locationFilter}
                onChange={(e) => setLocationFilter(e.target.value)}
                className="sm:col-span-2 min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">
                  {locale === 'km' ? 'គ្រប់ទីតាំងឃ្លាំង' : 'All Locations'}
                </option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.locationCode}
                  </option>
                ))}
              </select>
              <select
                value={alertFilter}
                onChange={(e) => setAlertFilter(e.target.value)}
                className="sm:col-span-3 min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">{locale === 'km' ? 'គ្រប់កម្រិតស្តុក' : 'All Stock Levels'}</option>
                <option value="NEGATIVE">
                  {locale === 'km' ? 'ស្តុកខុសប្រក្រតីអវិជ្ជមាន (< ០)' : 'Negative Stock Anomaly (< 0)'}
                </option>
                <option value="LOW">
                  {locale === 'km' ? 'ជូនដំណឹងស្តុកទាប (≤ អប្បបរមា)' : 'Low Stock Alert (≤ Min)'}
                </option>
                <option value="OUT">
                  {locale === 'km' ? 'អស់ស្តុក (០ ឯកតា)' : 'Out of Stock (0 PCS)'}
                </option>
              </select>
            </div>

            {/* Mobile Card List (md:hidden) */}
            <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
              {balances.map((b) => {
                const isNegative = b.quantityPcs < 0;
                const isOut = b.stockCondition === 'AVAILABLE' && b.quantityPcs === 0;
                const isLow =
                  b.stockCondition === 'AVAILABLE' &&
                  b.quantityPcs > 0 &&
                  b.quantityPcs <= b.minStockPcs;
                return (
                  <div
                    key={b.id}
                    className={`p-4 space-y-2.5 ${
                      isNegative ? 'bg-rose-50/70 dark:bg-rose-950/20' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
                            {b.variantSku}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                            {b.locationCode}
                          </span>
                          {isNegative && (
                            <span className="px-2 py-0.5 rounded bg-rose-600 text-white text-[11px] font-semibold">
                              {locale === 'km' ? 'ស្តុកអវិជ្ជមាន' : 'ANOMALY'}
                            </span>
                          )}
                          {isOut && (
                            <span className="px-2 py-0.5 rounded bg-slate-700 text-white text-[11px] font-semibold">
                              {locale === 'km' ? 'អស់ស្តុក' : 'OUT'}
                            </span>
                          )}
                          {isLow && (
                            <span className="px-2 py-0.5 rounded bg-amber-500 text-slate-950 text-[11px] font-semibold">
                              {locale === 'km' ? 'ស្តុកទាប' : 'LOW'}
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-medium text-slate-800 dark:text-slate-200 mt-0.5 truncate">
                          {locale === 'km' ? b.productNameKm : b.productNameEn}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {locale === 'km' ? b.colorNameKm : b.colorNameEn} / {b.sizeCode}
                          {b.productBarcode ? ` · ${b.productBarcode}` : ''}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p
                          className={`text-base font-mono font-bold tabular-nums ${
                            isNegative
                              ? 'text-rose-700 dark:text-rose-400'
                              : isOut
                                ? 'text-slate-500'
                                : isLow
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {b.quantityPcs}
                        </p>
                        <p className="text-[11px] text-slate-500">PCS</p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-2 text-[11px]">
                        <span
                          className={`font-semibold ${
                            b.stockCondition === 'AVAILABLE'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : b.stockCondition === 'DAMAGED'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {b.stockCondition}
                        </span>
                        {canViewCost && typeof b.wacUsdSnapshot === 'number' && (
                          <span className="text-slate-500 font-mono tabular-nums">
                            · WAC {formatMoney(b.wacUsdSnapshot, 'USD')}
                          </span>
                        )}
                      </div>

                      {canAdjust && (
                        <button
                          type="button"
                          onClick={() => startQuickAdjustment(b)}
                          className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                            isNegative
                              ? 'bg-rose-600 hover:bg-rose-700 text-white'
                              : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <Wrench className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {isNegative
                              ? locale === 'km'
                                ? 'ដោះស្រាយស្តុក'
                                : 'Fix Anomaly'
                              : locale === 'km'
                                ? 'កែតម្រូវ'
                                : 'Adjust'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {!loading && balances.length === 0 && (
                <div className="px-5 py-8 text-center text-xs text-slate-500">
                  {locale === 'km'
                    ? 'មិនទាន់មានសមតុល្យស្តុកនៅឡើយទេ។'
                    : 'No inventory balances found.'}
                </div>
              )}
            </div>

            {/* Desktop Table (hidden md:block) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">
                      {locale === 'km' ? 'ប្រភេទរង · ទំនិញ' : 'Variant · Product'}
                    </th>
                    <th className="px-5 py-3">{locale === 'km' ? 'ទីតាំង' : 'Location'}</th>
                    <th className="px-5 py-3">{locale === 'km' ? 'ស្ថានភាពស្តុក' : 'Condition'}</th>
                    <th className="px-5 py-3 text-right">
                      {locale === 'km' ? 'ចំនួន (ឯកតា)' : 'Qty (PCS)'}
                    </th>
                    {canViewCost && (
                      <th className="px-5 py-3 text-right">
                        {locale === 'km' ? 'ថ្លៃដើមមធ្យម (ដុល្លារ)' : 'WAC (USD)'}
                      </th>
                    )}
                    {canAdjust && (
                      <th className="px-5 py-3 text-right">{messages.users.actions}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {balances.map((b) => {
                    const isNegative = b.quantityPcs < 0;
                    const isOut = b.stockCondition === 'AVAILABLE' && b.quantityPcs === 0;
                    const isLow =
                      b.stockCondition === 'AVAILABLE' &&
                      b.quantityPcs > 0 &&
                      b.quantityPcs <= b.minStockPcs;
                    return (
                      <tr
                        key={b.id}
                        className={
                          isNegative
                            ? 'bg-rose-50/70 dark:bg-rose-950/20 hover:bg-rose-100/70 dark:hover:bg-rose-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }
                      >
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="font-mono text-xs font-semibold">{b.variantSku}</p>
                            {b.productBarcode && (
                              <span className="font-mono text-[11px] text-slate-400">
                                ({b.productBarcode})
                              </span>
                            )}
                            {isNegative && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-semibold">
                                {locale === 'km' ? 'ស្តុកអវិជ្ជមាន' : 'ANOMALY'}
                              </span>
                            )}
                            {isOut && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-700 text-white text-[10px] font-semibold">
                                {locale === 'km' ? 'អស់ស្តុក' : 'OUT'}
                              </span>
                            )}
                            {isLow && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[10px] font-semibold">
                                {locale === 'km' ? 'ស្តុកទាប' : 'LOW'}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500">
                            {locale === 'km' ? b.productNameKm : b.productNameEn} ·{' '}
                            {locale === 'km' ? b.colorNameKm : b.colorNameEn} / {b.sizeCode}
                          </p>
                        </td>
                        <td className="px-5 py-3 font-mono text-xs">{b.locationCode}</td>
                        <td className="px-5 py-3 text-xs font-medium">
                          <span
                            className={
                              b.stockCondition === 'AVAILABLE'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : b.stockCondition === 'DAMAGED'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-red-700 dark:text-red-400'
                            }
                          >
                            {b.stockCondition}
                          </span>
                        </td>
                        <td
                          className={`px-5 py-3 text-right font-mono text-xs font-semibold tabular-nums ${
                            isNegative
                              ? 'text-rose-700 dark:text-rose-400'
                              : isLow
                                ? 'text-amber-700 dark:text-amber-400'
                                : ''
                          }`}
                        >
                          {b.quantityPcs}
                        </td>
                        {canViewCost && (
                          <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                            {typeof b.wacUsdSnapshot === 'number'
                              ? formatMoney(b.wacUsdSnapshot, 'USD')
                              : '—'}
                          </td>
                        )}
                        {canAdjust && (
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => startQuickAdjustment(b)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                                isNegative
                                  ? 'bg-rose-600 hover:bg-rose-700 text-white'
                                  : 'border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              <Wrench className="w-3 h-3" />
                              <span>
                                {isNegative
                                  ? locale === 'km'
                                    ? 'ដោះស្រាយ'
                                    : 'Fix'
                                  : locale === 'km'
                                    ? 'កែតម្រូវ'
                                    : 'Adjust'}
                              </span>
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                  {!loading && balances.length === 0 && (
                    <tr>
                      <td
                        colSpan={(canViewCost ? 5 : 4) + (canAdjust ? 1 : 0)}
                        className="px-5 py-8 text-center text-xs text-slate-500"
                      >
                        {locale === 'km'
                          ? 'មិនទាន់មានសមតុល្យស្តុកនៅឡើយទេ។'
                          : 'No inventory balances found.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'locations' && (
        <div className="space-y-4">
          {canManageSettings && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  if (showLocForm) {
                    resetLocationForm();
                  } else {
                    setEditingLocId(null);
                    setShowLocForm(true);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {showLocForm
                    ? messages.controls.cancel
                    : locale === 'km'
                      ? 'បន្ថែមទីតាំងថ្មី'
                      : 'Add Rack/Shelf/Bin'}
                </span>
              </button>
            </div>
          )}

          {showLocForm && (
            <form
              onSubmit={(e) => void handleSaveLocation(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold">
                  {editingLocId
                    ? locale === 'km'
                      ? 'កែប្រែទីតាំងឃ្លាំង'
                      : 'Edit Warehouse Location'
                    : locale === 'km'
                      ? 'បន្ថែមទីតាំងឃ្លាំងថ្មី'
                      : 'New Warehouse Location'}
                </h3>
                <button
                  type="button"
                  onClick={resetLocationForm}
                  className="text-xs text-slate-500 cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-7 gap-3 items-end">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">
                    {locale === 'km' ? 'លេខកូដ' : 'Code'}
                  </span>
                  <input
                    required
                    value={locCode}
                    onChange={(e) => setLocCode(e.target.value)}
                    placeholder="R2-S1-B1"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono uppercase"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">
                    {locale === 'km' ? 'ជួរធ្នើរ' : 'Rack'}
                  </span>
                  <input
                    required
                    value={locRack}
                    onChange={(e) => setLocRack(e.target.value)}
                    placeholder={locale === 'km' ? 'ជួរធ្នើរ' : 'Rack'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs uppercase"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">
                    {locale === 'km' ? 'ជាន់ធ្នើរ' : 'Shelf'}
                  </span>
                  <input
                    required
                    value={locShelf}
                    onChange={(e) => setLocShelf(e.target.value)}
                    placeholder={locale === 'km' ? 'ជាន់ធ្នើរ' : 'Shelf'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs uppercase"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">
                    {locale === 'km' ? 'ប្រអប់' : 'Bin'}
                  </span>
                  <input
                    required
                    value={locBin}
                    onChange={(e) => setLocBin(e.target.value)}
                    placeholder={locale === 'km' ? 'ប្រអប់' : 'Bin'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs uppercase"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">
                    {locale === 'km' ? 'ចំណុះអតិបរមា' : 'Max PCS'}
                  </span>
                  <input
                    type="number"
                    min={1}
                    value={locMaxPcs}
                    onChange={(e) => setLocMaxPcs(e.target.value)}
                    placeholder={locale === 'km' ? 'ចំនួនអតិបរមា' : 'Max PCS'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">
                    {locale === 'km' ? 'ទម្ងន់អតិបរមា (គក)' : 'Max Kg'}
                  </span>
                  <input
                    type="number"
                    step="0.1"
                    min={0.1}
                    value={locMaxWeight}
                    onChange={(e) => setLocMaxWeight(e.target.value)}
                    placeholder={locale === 'km' ? 'ទម្ងន់អតិបរមា' : 'Max Kg'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
                <button
                  type="submit"
                  className="px-3 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                >
                  {editingLocId ? messages.controls.save : messages.controls.create}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">
                      {locale === 'km' ? 'លេខកូដទីតាំង' : 'Location Code'}
                    </th>
                    <th className="px-5 py-3">
                      {locale === 'km' ? 'ជួរ / ជាន់ / ប្រអប់' : 'Rack / Shelf / Bin'}
                    </th>
                    <th className="px-5 py-3 text-right">
                      {locale === 'km' ? 'ប្រើរួច / អតិបរមា' : 'Used / Max PCS'}
                    </th>
                    <th className="px-5 py-3 text-right">
                      {locale === 'km' ? 'ទម្ងន់ (គីឡូក្រាម)' : 'Weight (kg)'}
                    </th>
                    <th className="px-5 py-3 text-right">
                      {locale === 'km' ? 'ចំណុះ' : 'Capacity'}
                    </th>
                    <th className="px-5 py-3">{messages.users.status}</th>
                    {canManageSettings && (
                      <th className="px-5 py-3 text-right">{messages.users.actions}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {locations.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3 font-mono text-xs font-semibold">
                        {l.locationCode}
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        {l.rack} / {l.shelf} / {l.bin}
                      </td>
                      <td className="px-5 py-3 text-right text-xs tabular-nums">
                        {l.usedPcs ?? 0} / {l.maxPcsCapacity ?? '∞'}
                        {l.pcsPct != null ? ` (${l.pcsPct}%)` : ''}
                      </td>
                      <td className="px-5 py-3 text-right text-xs tabular-nums">
                        {l.usedWeightKg ?? 0} / {l.maxWeightKg ?? '∞'}
                      </td>
                      <td className="px-5 py-3 text-right text-xs font-medium">
                        <span
                          className={
                            l.capacityStatus === 'EXCEEDED'
                              ? 'text-red-700 dark:text-red-400'
                              : l.capacityStatus === 'WARNING'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                          }
                        >
                          {l.capacityStatus ?? 'OK'}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-xs font-medium">
                        <span
                          className={
                            l.isActive
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {l.isActive ? messages.status.active : messages.status.inactive}
                        </span>
                      </td>
                      {canManageSettings && (
                        <td className="px-5 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => startEditLocation(l)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>{messages.controls.edit}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => requestToggleLocation(l)}
                              className={`px-2 py-1 rounded border text-xs cursor-pointer ${
                                l.isActive
                                  ? 'border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                                  : 'border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {l.isActive ? messages.users.deactivate : messages.users.activate}
                            </button>
                            <button
                              type="button"
                              onClick={() => requestDeleteLocation(l)}
                              aria-label={`${messages.controls.delete} ${l.locationCode}`}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 dark:border-red-900 text-red-700 dark:text-red-400 text-xs hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>{messages.controls.delete}</span>
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'adjustments' && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">
                    {locale === 'km' ? 'លេខឯកសារ · ប្រភេទ' : 'Doc Number · Kind'}
                  </th>
                  <th className="px-5 py-3">{locale === 'km' ? 'បន្ទាត់ទំនិញ' : 'Lines'}</th>
                  <th className="px-5 py-3">{messages.users.status}</th>
                  <th className="px-5 py-3 text-right">{messages.users.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {adjustments.map((adj) => {
                  const isPending =
                    adj.status === 'PENDING_APPROVAL' || adj.status === 'DRAFT';
                  const isRequester = profile?.id === adj.requested_by;
                  return (
                    <tr key={adj.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3">
                        <p className="font-mono text-xs font-semibold">{adj.adjustment_number}</p>
                        <p className="text-[11px] text-slate-500">
                          {adj.adjustment_kind} · {adj.user_profiles?.email ?? '—'}
                        </p>
                      </td>
                      <td className="px-5 py-3 text-xs space-y-0.5 tabular-nums">
                        {(adj.stock_adjustment_items ?? []).map((it) => (
                          <p key={it.id}>
                            <span className="font-mono">{it.product_variants?.sku ?? ''}</span>{' '}
                            <span className="text-slate-500">
                              @ {it.warehouse_locations?.location_code ?? ''}
                            </span>{' '}
                            <strong>
                              {it.quantity_delta_pcs > 0
                                ? `+${it.quantity_delta_pcs}`
                                : it.quantity_delta_pcs}{' '}
                              PCS
                            </strong>
                          </p>
                        ))}
                      </td>
                      <td className="px-5 py-3 text-xs font-medium">{adj.status}</td>
                      <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                        {isPending && canApprove && (
                          <>
                            <button
                              type="button"
                              disabled={!isAdmin && isRequester}
                              title={
                                !isAdmin && isRequester
                                  ? messages.errors.SELF_APPROVAL_FORBIDDEN
                                  : messages.phase3.approve
                              }
                              onClick={() => requestAdjustmentDecision(adj, 'approve')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 disabled:opacity-40 text-white text-xs cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              <span>{messages.phase3.approve}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => requestAdjustmentDecision(adj, 'reject')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-300 text-red-700 text-xs cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                              <span>{messages.phase3.reject}</span>
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!loading && adjustments.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-5 py-8 text-center text-xs text-slate-500">
                      {locale === 'km'
                        ? 'មិនទាន់មានឯកសារកែតម្រូវស្តុកនៅឡើយទេ។'
                        : 'No stock adjustments recorded yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'movements' && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">
                    {locale === 'km' ? 'កាលបរិច្ឆេទ · ប្រភេទ' : 'Timestamp · Type'}
                  </th>
                  <th className="px-5 py-3">
                    {locale === 'km' ? 'ប្រភេទរង · ទីតាំង' : 'Variant · Location'}
                  </th>
                  <th className="px-5 py-3 text-right">
                    {locale === 'km' ? 'បម្រែបម្រួល' : 'Delta'}
                  </th>
                  <th className="px-5 py-3 text-right">
                    {locale === 'km' ? 'សមតុល្យបន្ទាប់' : 'Balance After'}
                  </th>
                  <th className="px-5 py-3">
                    {locale === 'km' ? 'យោង · អ្នកអនុវត្ត' : 'Ref · Actor'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {movements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3 text-xs">
                      <p className="font-mono font-medium">{m.movementType}</p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {new Date(m.createdAt).toLocaleString()}
                      </p>
                    </td>
                    <td className="px-5 py-3 text-xs">
                      <p className="font-mono">{m.variantSku}</p>
                      <p className="text-[11px] text-slate-500">
                        {m.locationCode} · {m.stockCondition}
                      </p>
                    </td>
                    <td
                      className={`px-5 py-3 text-right font-mono text-xs font-semibold tabular-nums ${
                        m.quantityDeltaPcs >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {m.quantityDeltaPcs > 0 ? `+${m.quantityDeltaPcs}` : m.quantityDeltaPcs}
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                      {m.balanceAfterPcs}
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-500">
                      <p className="font-mono">{m.referenceNumber ?? m.referenceType}</p>
                      <p className="text-[11px]">{m.actorEmail ?? '—'}</p>
                    </td>
                  </tr>
                ))}
                {!loading && movements.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                      {locale === 'km'
                        ? 'មិនទាន់មានប្រវត្តិចលនាស្តុកនៅឡើយទេ។'
                        : 'No stock movements recorded yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <CameraBarcodeScannerModal
        open={scannerTarget !== null}
        locale={locale}
        modeDefault="SINGLE"
        title={
          scannerTarget === 'ADJUSTMENT'
            ? locale === 'km'
              ? 'ស្កេនជ្រើសទំនិញសម្រាប់កែតម្រូវស្តុក'
              : 'Scan Variant for Stock Adjustment'
            : locale === 'km'
              ? 'ស្កេនបាកូដស្វែងរកស្តុក'
              : 'Scan Barcode to Lookup Stock'
        }
        onClose={() => setScannerTarget(null)}
        onSwitchToManualInput={() => {
          searchInputRef.current?.focus();
        }}
        onCodeScanned={handleInventoryCameraScan}
      />

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
