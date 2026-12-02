import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, ClipboardCheck, Plus, RefreshCw } from 'lucide-react';
import { Phase3SchemaNotice, usePhase3SchemaReady } from '@/src/components/common/Phase3SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  CategoryRecord,
  CountConcurrencyMode,
  CountScopeType,
  WarehouseLocationRecord,
} from '@/src/types/domain';

interface StockCountSessionSummary {
  id: string;
  session_number: string;
  title_en: string;
  title_km: string;
  scope_type: CountScopeType;
  concurrency_mode: CountConcurrencyMode;
  is_blind: boolean;
  status: string;
  created_by: string;
  created_at: string;
  user_profiles?: { email?: string } | null;
}

interface StockCountItemView {
  id: string;
  variantSku: string;
  productNameEn: string;
  productNameKm: string;
  locationCode: string;
  snapshotSystemPcs: number | null;
  subsequentMovementPcs: number | null;
  reconciledSystemPcs: number | null;
  countedPcs: number | null;
  recountPcs: number | null;
  recountCount: number;
  variancePcs: number | null;
}

export function StockCountPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, profile, hasPermission } = useAuth();
  const schemaReady = usePhase3SchemaReady();

  const [sessions, setSessions] = useState<StockCountSessionSummary[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [locations, setLocations] = useState<WarehouseLocationRecord[]>([]);

  const [selectedSession, setSelectedSession] = useState<StockCountSessionSummary | null>(null);
  const [items, setItems] = useState<StockCountItemView[]>([]);
  const [blindMasked, setBlindMasked] = useState(false);
  const [draftCounts, setDraftCounts] = useState<Record<string, string>>({});

  const [showCreate, setShowCreate] = useState(false);
  const [titleEn, setTitleEn] = useState('Monthly Cycle Count');
  const [titleKm, setTitleKm] = useState('ការរាប់ស្តុកប្រចាំខែ');
  const [scopeType, setScopeType] = useState<CountScopeType>('FULL');
  const [concurrencyMode, setConcurrencyMode] =
    useState<CountConcurrencyMode>('TRACK_MOVEMENTS');
  const [isBlind, setIsBlind] = useState(true);
  const [categoryId, setCategoryId] = useState('');
  const [locationId, setLocationId] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canAdjust = hasPermission('inventory.adjust');
  const canApprove = hasPermission('inventory.approve');
  const isAdmin = profile?.roleKey === 'admin';

  const loadSessions = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const [cntRes, metaRes] = await Promise.all([
        apiFetch<{ ok: true; sessions: StockCountSessionSummary[] }>('/api/inventory/stock-counts', {
          accessToken,
          locale,
        }),
        apiFetch<{
          ok: true;
          categories: CategoryRecord[];
          locations: WarehouseLocationRecord[];
        }>('/api/catalog/meta', { accessToken, locale }),
      ]);
      setSessions(cntRes.sessions);
      setCategories(metaRes.categories);
      setLocations(metaRes.locations);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const openSessionDetail = async (sessionId: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      const res = await apiFetch<{
        ok: true;
        session: StockCountSessionSummary;
        items: StockCountItemView[];
        blindMasked: boolean;
      }>(`/api/inventory/stock-counts/${sessionId}`, { accessToken, locale });
      setSelectedSession(res.session);
      setItems(res.items);
      setBlindMasked(res.blindMasked);
      const initialDraft: Record<string, string> = {};
      for (const it of res.items) {
        initialDraft[it.id] =
          it.recountPcs != null
            ? String(it.recountPcs)
            : it.countedPcs != null
              ? String(it.countedPcs)
              : '';
      }
      setDraftCounts(initialDraft);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: true; id: string; sessionNumber: string }>(
        '/api/inventory/stock-counts',
        {
          method: 'POST',
          accessToken,
          locale,
          body: {
            titleEn,
            titleKm,
            scopeType,
            concurrencyMode,
            isBlind,
            categoryId: scopeType === 'CATEGORY' ? categoryId || null : null,
            locationId: scopeType === 'LOCATION' ? locationId || null : null,
          },
        },
      );
      setShowCreate(false);
      setNotice(`Session ${res.sessionNumber} created.`);
      await loadSessions();
      await openSessionDetail(res.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleSaveCounts = async (isRecount: boolean) => {
    if (!accessToken || !selectedSession) return;
    setError(null);
    setNotice(null);
    const payloadItems = items
      .filter((it) => draftCounts[it.id] !== undefined && draftCounts[it.id] !== '')
      .map((it) => ({
        itemId: it.id,
        countedPcs: Number(draftCounts[it.id]),
        isRecount,
      }));
    if (payloadItems.length === 0) return;
    try {
      await apiFetch(`/api/inventory/stock-counts/${selectedSession.id}/record`, {
        method: 'POST',
        accessToken,
        locale,
        body: { items: payloadItems },
      });
      setNotice(locale === 'km' ? 'បានរក្សាទុកលទ្ធផលរាប់ស្តុក។' : 'Physical counts recorded.');
      await openSessionDetail(selectedSession.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleSubmitSession = async () => {
    if (!accessToken || !selectedSession) return;
    setError(null);
    try {
      await apiFetch(`/api/inventory/stock-counts/${selectedSession.id}/submit`, {
        method: 'POST',
        accessToken,
        locale,
      });
      await loadSessions();
      await openSessionDetail(selectedSession.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleApproveSession = async () => {
    if (!accessToken || !selectedSession) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: true; adjustmentNumber: string | null }>(
        `/api/inventory/stock-counts/${selectedSession.id}/approve`,
        { method: 'POST', accessToken, locale },
      );
      setNotice(
        res.adjustmentNumber
          ? `Approved & posted adjustment ${res.adjustmentNumber}.`
          : 'Approved with zero variance.',
      );
      await loadSessions();
      await openSessionDetail(selectedSession.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase3.stockCountTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.phase3.stockCountSubtitle}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void loadSessions()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>

          {canAdjust && (
            <button
              type="button"
              onClick={() => setShowCreate((p) => !p)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase3.newStockCount}</span>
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

      {showCreate && (
        <form
          onSubmit={handleCreateSession}
          className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 items-end"
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium">Title (EN)</span>
            <input
              required
              value={titleEn}
              onChange={(e) => setTitleEn(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">Title (KM)</span>
            <input
              required
              value={titleKm}
              onChange={(e) => setTitleKm(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">Scope</span>
            <select
              value={scopeType}
              onChange={(e) => setScopeType(e.target.value as CountScopeType)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="FULL">FULL</option>
              <option value="PARTIAL">PARTIAL</option>
              <option value="CATEGORY">CATEGORY</option>
              <option value="LOCATION">LOCATION</option>
              <option value="VARIANT">VARIANT</option>
              <option value="SCHEDULED">SCHEDULED</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium">Concurrency Mode</span>
            <select
              value={concurrencyMode}
              onChange={(e) => setConcurrencyMode(e.target.value as CountConcurrencyMode)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="BLOCK_OPERATIONS">Mode A · BLOCK_OPERATIONS</option>
              <option value="TRACK_MOVEMENTS">Mode B · TRACK_MOVEMENTS</option>
              <option value="FREEZE_SNAPSHOT">Mode C · FREEZE_SNAPSHOT</option>
            </select>
          </label>

          {scopeType === 'CATEGORY' && (
            <label className="block space-y-1">
              <span className="text-xs font-medium">Category</span>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">--</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {locale === 'km' ? c.nameKm : c.nameEn}
                  </option>
                ))}
              </select>
            </label>
          )}

          {scopeType === 'LOCATION' && (
            <label className="block space-y-1">
              <span className="text-xs font-medium">Location</span>
              <select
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
          )}

          <label className="flex items-center gap-2 text-xs font-medium pb-2">
            <input
              type="checkbox"
              checked={isBlind}
              onChange={(e) => setIsBlind(e.target.checked)}
            />
            <span>Blind Count (Hide system stock during counting)</span>
          </label>

          <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              {messages.controls.create}
            </button>
          </div>
        </form>
      )}

      {/* Sessions Table */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3">Session · Title</th>
                <th className="px-5 py-3">Scope · Concurrency</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">{messages.users.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {sessions.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-5 py-3 text-xs">
                    <p className="font-mono font-semibold">{s.session_number}</p>
                    <p className="text-slate-600 dark:text-slate-300">
                      {locale === 'km' ? s.title_km : s.title_en}
                    </p>
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-500">
                    {s.scope_type} · {s.concurrency_mode}
                    {s.is_blind ? ' · Blind' : ''}
                  </td>
                  <td className="px-5 py-3 text-xs font-medium">{s.status}</td>
                  <td className="px-5 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => void openSessionDetail(s.id)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                    >
                      <ClipboardCheck className="w-3.5 h-3.5" />
                      <span>{locale === 'km' ? 'បើកវគ្គរាប់' : 'Open Sheet'}</span>
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && sessions.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-5 py-8 text-center text-xs text-slate-500">
                    No stock count sessions yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected Session Sheet */}
      {selectedSession && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">
                {selectedSession.session_number} —{' '}
                {locale === 'km' ? selectedSession.title_km : selectedSession.title_en}
              </h2>
              <p className="text-xs text-slate-500">
                Status: {selectedSession.status}
                {blindMasked ? ' · System stock hidden (Blind Count)' : ''}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {canAdjust &&
                ['DRAFT', 'COUNTING', 'RECOUNT_REQUIRED'].includes(selectedSession.status) && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleSaveCounts(false)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                    >
                      {messages.controls.save}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveCounts(true)}
                      className="px-3 py-1.5 rounded-lg border border-amber-300 text-amber-800 dark:text-amber-300 text-xs font-medium cursor-pointer"
                    >
                      Save Recount
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSubmitSession()}
                      className="px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
                    >
                      {messages.phase3.submit}
                    </button>
                  </>
                )}
              {canApprove && selectedSession.status === 'PENDING_APPROVAL' && (
                <button
                  type="button"
                  disabled={!isAdmin && profile?.id === selectedSession.created_by}
                  title={
                    !isAdmin && profile?.id === selectedSession.created_by
                      ? messages.errors.SELF_APPROVAL_FORBIDDEN
                      : messages.phase3.approve
                  }
                  onClick={() => void handleApproveSession()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-700 disabled:opacity-40 text-white text-xs font-medium cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{messages.phase3.approve}</span>
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">SKU · Location</th>
                  <th className="px-5 py-3 text-right">System</th>
                  <th className="px-5 py-3 text-right">Physical Count</th>
                  <th className="px-5 py-3 text-right">Variance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {items.map((it) => (
                  <tr key={it.id}>
                    <td className="px-5 py-3 text-xs">
                      <p className="font-mono font-semibold">{it.variantSku}</p>
                      <p className="text-[11px] text-slate-500">
                        {locale === 'km' ? it.productNameKm : it.productNameEn} ·{' '}
                        {it.locationCode}
                      </p>
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                      {it.reconciledSystemPcs === null ? '•••' : it.reconciledSystemPcs}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <input
                        type="number"
                        min={0}
                        value={draftCounts[it.id] ?? ''}
                        disabled={
                          !['DRAFT', 'COUNTING', 'RECOUNT_REQUIRED'].includes(
                            selectedSession.status,
                          )
                        }
                        onChange={(e) =>
                          setDraftCounts((prev) => ({ ...prev, [it.id]: e.target.value }))
                        }
                        className="w-24 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-right font-mono text-xs tabular-nums"
                      />
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                      {it.variancePcs === null ? '•••' : it.variancePcs}
                    </td>
                  </tr>
                ))}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-5 py-6 text-center text-xs text-slate-500">
                      No balance rows captured in this count scope.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
