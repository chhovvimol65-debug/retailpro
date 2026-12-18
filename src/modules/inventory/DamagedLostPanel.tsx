import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Plus, RefreshCw, Wrench } from 'lucide-react';
import { Phase3SchemaNotice, usePhase3SchemaReady } from '@/src/components/common/Phase3SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  ProductRecord,
  VarianceReasonRecord,
  WarehouseLocationRecord,
} from '@/src/types/domain';

interface RepairRequestRow {
  id: string;
  quantity_pcs: number;
  status: string;
  requested_by: string;
  estimated_repair_cost_usd: number;
}

interface RecoveryRow {
  id: string;
  quantity_pcs: number;
  status: string;
  requested_by: string;
  restored_cost_usd_snapshot: number;
}

interface DamagedLostRow {
  id: string;
  record_number: string;
  record_type: 'DAMAGED' | 'LOST';
  quantity_pcs: number;
  recovered_pcs: number;
  failed_loss_pcs: number;
  unit_cost_usd_snapshot: number;
  status: string;
  inspection_notes: string | null;
  product_variants?: { sku?: string; products?: { name_en?: string; name_km?: string } | null } | null;
  warehouse_locations?: { location_code?: string } | null;
  repair_requests?: RepairRequestRow[];
  lost_stock_recoveries?: RecoveryRow[];
}

export function DamagedLostPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const schemaReady = usePhase3SchemaReady();

  const [records, setRecords] = useState<DamagedLostRow[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [locations, setLocations] = useState<WarehouseLocationRecord[]>([]);
  const [reasons, setReasons] = useState<VarianceReasonRecord[]>([]);

  const [showReport, setShowReport] = useState(false);
  const [recordType, setRecordType] = useState<'DAMAGED' | 'LOST'>('DAMAGED');
  const [variantId, setVariantId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [quantityPcs, setQuantityPcs] = useState(1);
  const [reasonId, setReasonId] = useState('');
  const [inspectionNotes, setInspectionNotes] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canAdjust = hasPermission('inventory.adjust');
  const canApprove = hasPermission('inventory.approve');
  const isAdmin = profile?.roleKey === 'admin';

  const loadData = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [dlRes, prodRes, locRes, rsnRes] = await Promise.all([
        apiFetch<{ ok: true; records: DamagedLostRow[] }>('/api/inventory/damaged-lost', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; products: ProductRecord[] }>('/api/products?page=1&pageSize=50', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; locations: WarehouseLocationRecord[] }>('/api/warehouse/locations', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; reasons: VarianceReasonRecord[] }>('/api/inventory/variance-reasons', {
          accessToken,
          locale,
        }),
      ]);
      setRecords(dlRes.records);
      setProducts(prodRes.products);
      setLocations(locRes.locations);
      setReasons(rsnRes.reasons);

      const firstVar = prodRes.products.flatMap((p) => p.variants ?? [])[0];
      if (!variantId && firstVar) setVariantId(firstVar.id);
      if (!locationId && locRes.locations[0]) setLocationId(locRes.locations[0].id);
      if (!reasonId && rsnRes.reasons[0]) setReasonId(rsnRes.reasons[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, locale, locationId, messages.errors.INTERNAL_ERROR, reasonId, variantId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const allVariants = products.flatMap((p) =>
    (p.variants ?? []).map((v) => ({
      ...v,
      productName: locale === 'km' ? p.nameKm : p.nameEn,
    })),
  );

  const handleReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: true; recordNumber: string }>('/api/inventory/damaged-lost', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          recordType,
          variantId,
          locationId,
          quantityPcs: Number(quantityPcs),
          reasonId,
          inspectionNotes,
        },
      });
      setShowReport(false);
      setInspectionNotes('');
      setNotice(
        locale === 'km'
          ? `បានកត់ត្រាឯកសារ ${res.recordNumber} រួចរាល់។`
          : `Recorded ${res.recordNumber}.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleRequestRepair = async (dl: DamagedLostRow) => {
    if (!accessToken) return;
    const remaining = dl.quantity_pcs - dl.recovered_pcs - dl.failed_loss_pcs;
    if (remaining <= 0) return;
    setError(null);
    try {
      await apiFetch(`/api/inventory/damaged-lost/${dl.id}/repair-requests`, {
        method: 'POST',
        accessToken,
        locale,
        body: { quantityPcs: remaining, estimatedRepairCostUsd: 0 },
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleApproveRepair = async (rrId: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch(`/api/inventory/repair-requests/${rrId}/approve`, {
        method: 'POST',
        accessToken,
        locale,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCompleteRepair = async (
    rrId: string,
    outcome: 'PASSED_INSPECTION' | 'FAILED_REPAIR',
  ) => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch(`/api/inventory/repair-requests/${rrId}/complete`, {
        method: 'POST',
        accessToken,
        locale,
        body: { outcome, actualRepairCostUsd: 0 },
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleRequestRecovery = async (dl: DamagedLostRow) => {
    if (!accessToken) return;
    const unrecovered = dl.quantity_pcs - dl.recovered_pcs;
    if (unrecovered <= 0) return;
    setError(null);
    try {
      await apiFetch(`/api/inventory/damaged-lost/${dl.id}/recoveries`, {
        method: 'POST',
        accessToken,
        locale,
        body: { quantityPcs: unrecovered },
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleApproveRecovery = async (recId: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch(`/api/inventory/recoveries/${recId}/approve`, {
        method: 'POST',
        accessToken,
        locale,
      });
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
            {messages.phase3.damagedLostTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.phase3.damagedLostSubtitle}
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
              onClick={() => setShowReport((p) => !p)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase3.reportDamagedLost}</span>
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

      {showReport && (
        <form
          onSubmit={handleReport}
          className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 items-end"
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</span>
            <select
              value={recordType}
              onChange={(e) => setRecordType(e.target.value as 'DAMAGED' | 'LOST')}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="DAMAGED">{locale === 'km' ? 'ខូចខាត' : 'Damaged'}</option>
              <option value="LOST">{locale === 'km' ? 'បាត់បង់' : 'Lost'}</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium">
              {locale === 'km' ? 'ប្រភេទរងទំនិញ' : 'Variant'}
            </span>
            <select
              required
              value={variantId}
              onChange={(e) => setVariantId(e.target.value)}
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

          <label className="block space-y-1">
            <span className="text-xs font-medium">
              {locale === 'km' ? 'ទីតាំងឃ្លាំង' : 'Location'}
            </span>
            <select
              required
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="">--</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.locationCode}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium">
              {locale === 'km' ? 'ចំនួន (ឯកតា)' : 'Quantity (PCS)'}
            </span>
            <input
              type="number"
              min={1}
              required
              value={quantityPcs}
              onChange={(e) => setQuantityPcs(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium">{locale === 'km' ? 'មូលហេតុ' : 'Reason'}</span>
            <select
              required
              value={reasonId}
              onChange={(e) => setReasonId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="">--</option>
              {reasons.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code} · {locale === 'km' ? r.nameKm : r.nameEn}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium">
              {locale === 'km' ? 'កំណត់ត្រាត្រួតពិនិត្យ' : 'Inspection Notes'}
            </span>
            <input
              value={inspectionNotes}
              onChange={(e) => setInspectionNotes(e.target.value)}
              placeholder={
                locale === 'km'
                  ? 'ឧ. ខូចខ្សែរ៉ូត បាត់ពីធ្នើរ...'
                  : 'Zipper defect, missing bin item...'
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </label>

          <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowReport(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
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
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3">
                  {locale === 'km' ? 'លេខឯកសារ · ប្រភេទ' : 'Record · Type'}
                </th>
                <th className="px-5 py-3">
                  {locale === 'km' ? 'ប្រភេទរង · ទីតាំង' : 'Variant · Location'}
                </th>
                <th className="px-5 py-3 text-right">
                  {locale === 'km' ? 'ចំនួន / ស្តារឡើងវិញ / ខាត' : 'Qty / Recovered / Loss'}
                </th>
                <th className="px-5 py-3">{messages.users.status}</th>
                <th className="px-5 py-3 text-right">{messages.users.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {records.map((rec) => {
                const pendingRepair = rec.repair_requests?.find(
                  (r) => r.status === 'REQUESTED' || r.status === 'APPROVED',
                );
                const pendingRecovery = rec.lost_stock_recoveries?.find(
                  (r) => r.status === 'REQUESTED',
                );
                const remaining = rec.quantity_pcs - rec.recovered_pcs - rec.failed_loss_pcs;

                return (
                  <tr key={rec.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3 text-xs">
                      <p className="font-mono font-semibold">{rec.record_number}</p>
                      <p
                        className={
                          rec.record_type === 'DAMAGED'
                            ? 'text-amber-700 dark:text-amber-400 font-medium'
                            : 'text-red-700 dark:text-red-400 font-medium'
                        }
                      >
                        {locale === 'km'
                          ? rec.record_type === 'DAMAGED'
                            ? 'ខូចខាត'
                            : 'បាត់បង់'
                          : rec.record_type}{' '}
                        · {formatMoney(rec.unit_cost_usd_snapshot, 'USD')}
                      </p>
                    </td>
                    <td className="px-5 py-3 text-xs">
                      <p className="font-mono">{rec.product_variants?.sku ?? '—'}</p>
                      <p className="text-[11px] text-slate-500">
                        {rec.warehouse_locations?.location_code ?? '—'}
                      </p>
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                      {rec.quantity_pcs} / {rec.recovered_pcs} / {rec.failed_loss_pcs}
                    </td>
                    <td className="px-5 py-3 text-xs font-medium">{rec.status}</td>
                    <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                      {rec.record_type === 'DAMAGED' &&
                        !pendingRepair &&
                        remaining > 0 &&
                        canAdjust && (
                          <button
                            type="button"
                            onClick={() => void handleRequestRepair(rec)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                          >
                            <Wrench className="w-3 h-3" />
                            <span>{messages.phase3.requestRepair}</span>
                          </button>
                        )}

                      {pendingRepair?.status === 'REQUESTED' && canApprove && (
                        <button
                          type="button"
                          disabled={!isAdmin && profile?.id === pendingRepair.requested_by}
                          onClick={() => void handleApproveRepair(pendingRepair.id)}
                          className="px-2.5 py-1 rounded bg-emerald-700 disabled:opacity-40 text-white text-xs cursor-pointer"
                        >
                          {messages.phase3.approve}
                        </button>
                      )}

                      {pendingRepair?.status === 'APPROVED' && canApprove && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              void handleCompleteRepair(pendingRepair.id, 'PASSED_INSPECTION')
                            }
                            className="px-2.5 py-1 rounded bg-emerald-700 text-white text-xs cursor-pointer"
                          >
                            {messages.phase3.passedInspection}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleCompleteRepair(pendingRepair.id, 'FAILED_REPAIR')
                            }
                            className="px-2.5 py-1 rounded border border-red-300 text-red-700 text-xs cursor-pointer"
                          >
                            {messages.phase3.failedRepair}
                          </button>
                        </>
                      )}

                      {rec.record_type === 'LOST' &&
                        !pendingRecovery &&
                        rec.quantity_pcs - rec.recovered_pcs > 0 &&
                        canAdjust && (
                          <button
                            type="button"
                            onClick={() => void handleRequestRecovery(rec)}
                            className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                          >
                            {messages.phase3.requestRecovery}
                          </button>
                        )}

                      {pendingRecovery && canApprove && (
                        <button
                          type="button"
                          disabled={!isAdmin && profile?.id === pendingRecovery.requested_by}
                          onClick={() => void handleApproveRecovery(pendingRecovery.id)}
                          className="px-2.5 py-1 rounded bg-emerald-700 disabled:opacity-40 text-white text-xs cursor-pointer"
                        >
                          {messages.phase3.approve}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}

              {!loading && records.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                    {locale === 'km'
                      ? 'មិនទាន់មានកំណត់ត្រាស្តុកខូចខាត ឬបាត់បង់នៅឡើយទេ។'
                      : 'No damaged or lost stock records yet.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
