import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Minus,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  CameraBarcodeScannerModal,
  type CameraBarcodeScanOutcome,
} from '@/src/components/common/CameraBarcodeScannerModal';
import { Phase3SchemaNotice, usePhase3SchemaReady } from '@/src/components/common/Phase3SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { playPosScanSound, unlockPosAudio } from '@/src/lib/utils/barcodeScanner';
import { resolveStockCountScanMatch } from '@/src/lib/utils/inventory';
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
  productBarcode?: string | null;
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
  const draftCountsRef = useRef<Record<string, string>>({});
  draftCountsRef.current = draftCounts;

  // Scan-to-Count UX State
  const [scanCode, setScanCode] = useState('');
  const [scanLocationCode, setScanLocationCode] = useState('');
  const [itemSearch, setItemSearch] = useState('');
  const [itemFilter, setItemFilter] = useState<'ALL' | 'UNCOUNTED' | 'VARIANCE'>('ALL');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [lastScannedItemId, setLastScannedItemId] = useState<string | null>(null);
  const [ambiguousScanState, setAmbiguousScanState] = useState<{
    code: string;
    candidates: StockCountItemView[];
  } | null>(null);
  const scanInputRef = useRef<HTMLInputElement | null>(null);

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
    setLastScannedItemId(null);
    setAmbiguousScanState(null);
    setScanLocationCode('');
    setItemSearch('');
    setItemFilter('ALL');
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

  const isSessionEditable =
    selectedSession !== null &&
    ['DRAFT', 'COUNTING', 'RECOUNT_REQUIRED'].includes(selectedSession.status);

  const sessionLocations = useMemo(() => {
    return Array.from(new Set(items.map((it) => it.locationCode).filter(Boolean))).sort();
  }, [items]);

  const countProgress = useMemo(() => {
    let countedLines = 0;
    let totalPhysicalPcs = 0;
    let varianceLines = 0;
    for (const it of items) {
      const raw = draftCounts[it.id];
      const hasDraft = raw !== undefined && raw !== '';
      if (hasDraft) {
        countedLines += 1;
        const val = Number(raw);
        if (Number.isFinite(val)) {
          totalPhysicalPcs += val;
          if (!blindMasked && it.reconciledSystemPcs !== null && val !== it.reconciledSystemPcs) {
            varianceLines += 1;
          }
        }
      } else if (!blindMasked && it.variancePcs !== null && it.variancePcs !== 0) {
        varianceLines += 1;
      }
    }
    return {
      totalLines: items.length,
      countedLines,
      uncountedLines: Math.max(0, items.length - countedLines),
      totalPhysicalPcs,
      varianceLines,
    };
  }, [blindMasked, draftCounts, items]);

  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    return items.filter((it) => {
      if (scanLocationCode && it.locationCode !== scanLocationCode) return false;
      if (itemFilter === 'UNCOUNTED') {
        const raw = draftCounts[it.id];
        if (raw !== undefined && raw !== '') return false;
      } else if (itemFilter === 'VARIANCE') {
        const raw = draftCounts[it.id];
        if (!blindMasked && it.reconciledSystemPcs !== null && raw !== undefined && raw !== '') {
          if (Number(raw) === it.reconciledSystemPcs) return false;
        } else if (it.variancePcs === null || it.variancePcs === 0) {
          return false;
        }
      }
      if (q) {
        const hay = `${it.variantSku} ${it.productBarcode ?? ''} ${it.productNameEn} ${it.productNameKm} ${it.locationCode}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [blindMasked, draftCounts, itemFilter, itemSearch, items, scanLocationCode]);

  const incrementItemCount = useCallback((item: StockCountItemView, delta = 1) => {
    let nextQty = 0;
    setDraftCounts((prev) => {
      const current = prev[item.id] !== undefined && prev[item.id] !== '' ? Number(prev[item.id]) : 0;
      const safeCurrent = Number.isFinite(current) ? current : 0;
      nextQty = Math.max(0, safeCurrent + delta);
      return { ...prev, [item.id]: String(nextQty) };
    });
    setLastScannedItemId(item.id);
    return nextQty;
  }, []);

  const handleScanStockCountCode = useCallback(
    async (
      rawCode: string,
      options: { fromCamera?: boolean } = {},
    ): Promise<CameraBarcodeScanOutcome> => {
      if (!selectedSession || !isSessionEditable || !canAdjust) {
        return { status: 'IGNORED' };
      }
      const trimmed = rawCode.trim();
      if (!trimmed) return { status: 'IGNORED' };

      const match = resolveStockCountScanMatch(items, trimmed, scanLocationCode || undefined);
      if (match.kind === 'NOT_FOUND') {
        if (!options.fromCamera) {
          playPosScanSound('WARN', true);
          setError(
            locale === 'km'
              ? `រកមិនឃើញទំនិញសម្រាប់លេខកូដ "${trimmed}" ក្នុងវគ្គរាប់ស្តុកនេះទេ។`
              : `No item matching "${trimmed}" in this stock count sheet.`,
          );
        }
        return {
          status: 'NOT_FOUND',
          title:
            locale === 'km'
              ? 'ទំនិញនេះមិនស្ថិតក្នុងបញ្ជីរាប់ស្តុកទេ'
              : 'Not in this count sheet',
          subtitle: trimmed,
        };
      }

      if (match.kind === 'AMBIGUOUS') {
        setAmbiguousScanState({ code: trimmed, candidates: match.items });
        return {
          status: 'WARN',
          title:
            locale === 'km'
              ? 'មានទីតាំងច្រើនជាង ១ — សូមជ្រើសរើសទីតាំង'
              : 'Multiple locations found — choose location',
          subtitle: trimmed,
        };
      }

      const item = match.item;
      const currentRaw = draftCountsRef.current[item.id];
      const currentQty =
        currentRaw !== undefined && currentRaw !== '' && Number.isFinite(Number(currentRaw))
          ? Number(currentRaw)
          : 0;
      const nextQty = currentQty + 1;
      incrementItemCount(item, 1);
      setError(null);

      const productName = locale === 'km' ? item.productNameKm : item.productNameEn;
      if (!options.fromCamera) {
        playPosScanSound('SUCCESS', true);
        setNotice(
          locale === 'km'
            ? `បានបូក +1៖ ${productName} (${item.variantSku} @ ${item.locationCode}) → ${nextQty} ឯកតា`
            : `Counted +1: ${productName} (${item.variantSku} @ ${item.locationCode}) → ${nextQty} PCS`,
        );
      }

      return {
        status: 'SUCCESS',
        title: productName,
        subtitle: `${item.variantSku} @ ${item.locationCode} · Qty: ${nextQty}`,
      };
    },
    [
      canAdjust,
      incrementItemCount,
      isSessionEditable,
      items,
      locale,
      scanLocationCode,
      selectedSession,
    ],
  );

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
      setNotice(
        locale === 'km'
          ? `បានបង្កើតវគ្គរាប់ស្តុក ${res.sessionNumber}។`
          : `Session ${res.sessionNumber} created.`,
      );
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
          ? locale === 'km'
            ? `បានអនុម័ត និងកត់ត្រាការកែតម្រូវស្តុក ${res.adjustmentNumber}។`
            : `Approved & posted adjustment ${res.adjustmentNumber}.`
          : locale === 'km'
            ? 'បានអនុម័តដោយគ្មានភាពខុសគ្នា។'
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
            <span className="text-xs font-medium">
              {locale === 'km' ? 'ចំណងជើង (ភាសាអង់គ្លេស)' : 'Title (English)'}
            </span>
            <input
              required
              value={titleEn}
              onChange={(e) => setTitleEn(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">
              {locale === 'km' ? 'ចំណងជើង (ភាសាខ្មែរ)' : 'Title (Khmer)'}
            </span>
            <input
              required
              value={titleKm}
              onChange={(e) => setTitleKm(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium">
              {locale === 'km' ? 'វិសាលភាពរាប់ស្តុក' : 'Scope'}
            </span>
            <select
              value={scopeType}
              onChange={(e) => setScopeType(e.target.value as CountScopeType)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="FULL">{locale === 'km' ? 'ទាំងមូល' : 'Full'}</option>
              <option value="PARTIAL">{locale === 'km' ? 'ដោយផ្នែក' : 'Partial'}</option>
              <option value="CATEGORY">{locale === 'km' ? 'តាមប្រភេទទំនិញ' : 'By Category'}</option>
              <option value="LOCATION">{locale === 'km' ? 'តាមទីតាំងឃ្លាំង' : 'By Location'}</option>
              <option value="VARIANT">{locale === 'km' ? 'តាមប្រភេទរងទំនិញ' : 'By Variant'}</option>
              <option value="SCHEDULED">{locale === 'km' ? 'តាមកាលវិភាគ' : 'Scheduled'}</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium">
              {locale === 'km' ? 'របៀបដំណើរការព្រមគ្នា' : 'Concurrency Mode'}
            </span>
            <select
              value={concurrencyMode}
              onChange={(e) => setConcurrencyMode(e.target.value as CountConcurrencyMode)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="BLOCK_OPERATIONS">
                {locale === 'km' ? 'របៀប ក · ផ្អាកប្រតិបត្តិការស្តុក' : 'Mode A · Block Operations'}
              </option>
              <option value="TRACK_MOVEMENTS">
                {locale === 'km' ? 'របៀប ខ · តាមដានចលនាស្តុក' : 'Mode B · Track Movements'}
              </option>
              <option value="FREEZE_SNAPSHOT">
                {locale === 'km' ? 'របៀប គ · បង្កកតួលេខប្រព័ន្ធ' : 'Mode C · Freeze Snapshot'}
              </option>
            </select>
          </label>

          {scopeType === 'CATEGORY' && (
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ប្រភេទទំនិញ' : 'Category'}
              </span>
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
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ទីតាំងឃ្លាំង' : 'Location'}
              </span>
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
            <span>
              {locale === 'km'
                ? 'រាប់ស្តុកដោយលាក់ចំនួនក្នុងប្រព័ន្ធ'
                : 'Blind Count (Hide system stock during counting)'}
            </span>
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
                <th className="px-5 py-3">
                  {locale === 'km' ? 'វគ្គរាប់ · ចំណងជើង' : 'Session · Title'}
                </th>
                <th className="px-5 py-3">
                  {locale === 'km' ? 'វិសាលភាព · របៀបរាប់' : 'Scope · Concurrency'}
                </th>
                <th className="px-5 py-3">{messages.users.status}</th>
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
                    {s.is_blind ? (locale === 'km' ? ' · លាក់ស្តុក' : ' · Blind') : ''}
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
                    {locale === 'km' ? 'មិនទាន់មានវគ្គរាប់ស្តុកនៅឡើយទេ។' : 'No stock count sessions yet.'}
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
          <div className="px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">
                {selectedSession.session_number} —{' '}
                {locale === 'km' ? selectedSession.title_km : selectedSession.title_en}
              </h2>
              <p className="text-xs text-slate-500 tabular-nums">
                {locale === 'km' ? 'ស្ថានភាព៖' : 'Status:'} {selectedSession.status}
                {' · '}
                {locale === 'km'
                  ? `រាប់រួច ${countProgress.countedLines}/${countProgress.totalLines} មុខ (${countProgress.totalPhysicalPcs} ឯកតា)`
                  : `${countProgress.countedLines}/${countProgress.totalLines} counted (${countProgress.totalPhysicalPcs} PCS)`}
                {blindMasked
                  ? locale === 'km'
                    ? ' · លាក់ចំនួនស្តុកក្នុងប្រព័ន្ធ'
                    : ' · System stock hidden (Blind Count)'
                  : ''}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {canAdjust && isSessionEditable && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      unlockPosAudio();
                      setScannerOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg bg-[#087F75] hover:bg-[#06685F] text-white text-xs font-semibold cursor-pointer shadow-xs"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>{locale === 'km' ? 'ស្កេនកាមេរ៉ារាប់ស្តុក' : 'Camera Scan-to-Count'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveCounts(false)}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                  >
                    {messages.controls.save}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveCounts(true)}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg border border-amber-300 text-amber-800 dark:text-amber-300 text-xs font-medium cursor-pointer"
                  >
                    {locale === 'km' ? 'រក្សាទុកការរាប់ឡើងវិញ' : 'Save Recount'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSubmitSession()}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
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
                  className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-700 disabled:opacity-40 text-white text-xs font-medium cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{messages.phase3.approve}</span>
                </button>
              )}
            </div>
          </div>

          {/* Scan-to-Count & Filter Toolbar */}
          <div className="px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 space-y-3">
            {canAdjust && isSessionEditable && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const code = scanCode;
                  setScanCode('');
                  void handleScanStockCountCode(code);
                }}
                className="flex flex-col sm:flex-row gap-2"
              >
                <div className="flex-1 flex items-center gap-2">
                  <input
                    ref={scanInputRef}
                    value={scanCode}
                    onChange={(e) => setScanCode(e.target.value)}
                    placeholder={
                      locale === 'km'
                        ? 'ស្កេន ឬវាយ SKU / បាកូដ រួចចុច Enter ដើម្បីបូក +1...'
                        : 'Scan or enter SKU / Barcode then press Enter (+1)...'
                    }
                    className="flex-1 min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                  />
                  <button
                    type="submit"
                    className="min-h-[40px] px-3.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    +1
                  </button>
                </div>

                {sessionLocations.length > 1 && (
                  <select
                    value={scanLocationCode}
                    onChange={(e) => setScanLocationCode(e.target.value)}
                    aria-label={locale === 'km' ? 'កំណត់ទីតាំងស្កេន' : 'Filter by rack location'}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                  >
                    <option value="">
                      {locale === 'km' ? 'គ្រប់ទីតាំងឃ្លាំង' : 'All Sheet Locations'}
                    </option>
                    {sessionLocations.map((locCode) => (
                      <option key={locCode} value={locCode}>
                        {locCode}
                      </option>
                    ))}
                  </select>
                )}
              </form>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setItemFilter('ALL')}
                  className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-medium tabular-nums cursor-pointer ${
                    itemFilter === 'ALL'
                      ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                      : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {locale === 'km' ? 'ទាំងអស់' : 'All'} ({countProgress.totalLines})
                </button>
                <button
                  type="button"
                  onClick={() => setItemFilter('UNCOUNTED')}
                  className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-medium tabular-nums cursor-pointer ${
                    itemFilter === 'UNCOUNTED'
                      ? 'bg-amber-600 border-amber-600 text-white'
                      : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {locale === 'km' ? 'មិនទាន់រាប់' : 'Uncounted'} ({countProgress.uncountedLines})
                </button>
                {!blindMasked && (
                  <button
                    type="button"
                    onClick={() => setItemFilter('VARIANCE')}
                    className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-medium tabular-nums cursor-pointer ${
                      itemFilter === 'VARIANCE'
                        ? 'bg-rose-600 border-rose-600 text-white'
                        : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {locale === 'km' ? 'មានភាពខុសគ្នា' : 'Variance'} ({countProgress.varianceLines})
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 px-3 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <input
                  type="search"
                  value={itemSearch}
                  onChange={(e) => setItemSearch(e.target.value)}
                  placeholder={locale === 'km' ? 'ស្វែងរកក្នុងបញ្ជី...' : 'Filter sheet items...'}
                  className="w-full bg-transparent text-xs focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Ambiguous multi-location picker */}
          {ambiguousScanState && (
            <div className="p-4 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  {locale === 'km'
                    ? `កូដ "${ambiguousScanState.code}" មាននៅទីតាំងច្រើន — សូមចុចទីតាំងដែលកំពុងរាប់ (+1)៖`
                    : `Code "${ambiguousScanState.code}" exists in multiple bins — tap bin to count +1:`}
                </p>
                <button
                  type="button"
                  onClick={() => setAmbiguousScanState(null)}
                  className="text-xs text-amber-800 dark:text-amber-300 underline cursor-pointer"
                >
                  {messages.controls.cancel}
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {ambiguousScanState.candidates.map((cand) => (
                  <button
                    key={cand.id}
                    type="button"
                    onClick={() => {
                      incrementItemCount(cand, 1);
                      playPosScanSound('SUCCESS', true);
                      setAmbiguousScanState(null);
                    }}
                    className="min-h-[40px] px-3.5 py-2 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer hover:bg-amber-100/60"
                  >
                    <span className="font-mono">{cand.locationCode}</span>
                    <span className="text-slate-500 font-mono">
                      ({draftCounts[cand.id] ? draftCounts[cand.id] : 0} PCS)
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Mobile Touch Cards (md:hidden) */}
          <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
            {filteredItems.map((it) => {
              const draftVal = draftCounts[it.id] ?? '';
              const numDraft = draftVal !== '' ? Number(draftVal) : null;
              const liveVariance =
                !blindMasked && it.reconciledSystemPcs !== null && numDraft !== null
                  ? numDraft - it.reconciledSystemPcs
                  : it.variancePcs;
              const isHighlighted = lastScannedItemId === it.id;

              return (
                <div
                  key={it.id}
                  className={`p-4 space-y-2.5 transition-colors ${
                    isHighlighted ? 'bg-teal-50/70 dark:bg-teal-950/30' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs font-bold">{it.variantSku}</span>
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">
                          {it.locationCode}
                        </span>
                        {isHighlighted && (
                          <span className="px-1.5 py-0.5 rounded bg-teal-600 text-white text-[10px] font-semibold">
                            {locale === 'km' ? 'ទើបស្កេន' : 'SCANNED'}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-200 mt-0.5 truncate">
                        {locale === 'km' ? it.productNameKm : it.productNameEn}
                      </p>
                      {it.productBarcode && (
                        <p className="text-[11px] font-mono text-slate-400">{it.productBarcode}</p>
                      )}
                    </div>

                    <div className="text-right text-[11px] tabular-nums shrink-0">
                      <p className="text-slate-500">
                        {locale === 'km' ? 'ប្រព័ន្ធ៖' : 'Sys:'}{' '}
                        <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {it.reconciledSystemPcs === null ? '•••' : it.reconciledSystemPcs}
                        </span>
                      </p>
                      <p
                        className={`font-mono font-semibold ${
                          liveVariance === null || liveVariance === 0
                            ? 'text-slate-500'
                            : liveVariance < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {locale === 'km' ? 'លម្អៀង៖' : 'Var:'}{' '}
                        {liveVariance === null
                          ? '•••'
                          : liveVariance > 0
                            ? `+${liveVariance}`
                            : liveVariance}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-xs text-slate-500 font-medium">
                      {locale === 'km' ? 'ចំនួនរាប់ជាក់ស្តែង' : 'Physical Count'}
                    </span>
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!isSessionEditable}
                        aria-label={locale === 'km' ? 'ដក ១' : 'Decrease count'}
                        onClick={() => incrementItemCount(it, -1)}
                        className="min-w-[44px] min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 inline-flex items-center justify-center disabled:opacity-40 cursor-pointer"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <input
                        type="number"
                        min={0}
                        value={draftVal}
                        disabled={!isSessionEditable}
                        onChange={(e) =>
                          setDraftCounts((prev) => ({ ...prev, [it.id]: e.target.value }))
                        }
                        className="w-20 min-h-[44px] px-2 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center font-mono text-sm font-bold tabular-nums"
                      />
                      <button
                        type="button"
                        disabled={!isSessionEditable}
                        aria-label={locale === 'km' ? 'បន្ថែម ១' : 'Increase count'}
                        onClick={() => incrementItemCount(it, 1)}
                        className="min-w-[44px] min-h-[44px] rounded-xl bg-teal-700 hover:bg-teal-800 text-white inline-flex items-center justify-center disabled:opacity-40 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {filteredItems.length === 0 && (
              <div className="px-5 py-8 text-center text-xs text-slate-500">
                {locale === 'km'
                  ? 'មិនមានទិន្នន័យទំនិញត្រូវនឹងការច្រោះនេះទេ។'
                  : 'No count items match this filter.'}
              </div>
            )}
          </div>

          {/* Desktop Table (hidden md:block) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">
                    {locale === 'km' ? 'លេខកូដទំនិញ · ទីតាំង' : 'SKU · Location'}
                  </th>
                  <th className="px-5 py-3 text-right">
                    {locale === 'km' ? 'ក្នុងប្រព័ន្ធ' : 'System'}
                  </th>
                  <th className="px-5 py-3 text-right">
                    {locale === 'km' ? 'រាប់ជាក់ស្តែង' : 'Physical Count'}
                  </th>
                  <th className="px-5 py-3 text-right">
                    {locale === 'km' ? 'ភាពខុសគ្នា' : 'Variance'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredItems.map((it) => {
                  const draftVal = draftCounts[it.id] ?? '';
                  const numDraft = draftVal !== '' ? Number(draftVal) : null;
                  const liveVariance =
                    !blindMasked && it.reconciledSystemPcs !== null && numDraft !== null
                      ? numDraft - it.reconciledSystemPcs
                      : it.variancePcs;
                  const isHighlighted = lastScannedItemId === it.id;

                  return (
                    <tr
                      key={it.id}
                      className={
                        isHighlighted
                          ? 'bg-teal-50/70 dark:bg-teal-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }
                    >
                      <td className="px-5 py-3 text-xs">
                        <div className="flex items-center gap-2">
                          <p className="font-mono font-semibold">{it.variantSku}</p>
                          {it.productBarcode && (
                            <span className="font-mono text-[11px] text-slate-400">
                              ({it.productBarcode})
                            </span>
                          )}
                          {isHighlighted && (
                            <span className="px-1.5 py-0.5 rounded bg-teal-600 text-white text-[10px] font-semibold">
                              {locale === 'km' ? 'ទើបស្កេន' : 'SCANNED'}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500">
                          {locale === 'km' ? it.productNameKm : it.productNameEn} ·{' '}
                          {it.locationCode}
                        </p>
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                        {it.reconciledSystemPcs === null ? '•••' : it.reconciledSystemPcs}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            disabled={!isSessionEditable}
                            onClick={() => incrementItemCount(it, -1)}
                            aria-label={locale === 'km' ? 'ដក ១' : 'Decrease'}
                            className="w-7 h-7 rounded border border-slate-200 dark:border-slate-700 inline-flex items-center justify-center disabled:opacity-40 cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <input
                            type="number"
                            min={0}
                            value={draftVal}
                            disabled={!isSessionEditable}
                            onChange={(e) =>
                              setDraftCounts((prev) => ({ ...prev, [it.id]: e.target.value }))
                            }
                            className="w-20 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-right font-mono text-xs tabular-nums"
                          />
                          <button
                            type="button"
                            disabled={!isSessionEditable}
                            onClick={() => incrementItemCount(it, 1)}
                            aria-label={locale === 'km' ? 'បូក ១' : 'Increase'}
                            className="w-7 h-7 rounded bg-teal-700 hover:bg-teal-800 text-white inline-flex items-center justify-center disabled:opacity-40 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                      <td
                        className={`px-5 py-3 text-right font-mono text-xs font-semibold tabular-nums ${
                          liveVariance === null || liveVariance === 0
                            ? 'text-slate-500'
                            : liveVariance < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {liveVariance === null
                          ? '•••'
                          : liveVariance > 0
                            ? `+${liveVariance}`
                            : liveVariance}
                      </td>
                    </tr>
                  );
                })}
                {filteredItems.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-5 py-6 text-center text-xs text-slate-500">
                      {locale === 'km'
                        ? 'មិនមានទិន្នន័យទំនិញត្រូវនឹងការច្រោះនេះទេ។'
                        : 'No count items match this filter.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Sticky Mobile Save Footer when counting */}
          {canAdjust && isSessionEditable && items.length > 0 && (
            <div className="md:hidden sticky bottom-0 px-4 py-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <span className="text-xs text-slate-600 dark:text-slate-300 font-medium tabular-nums">
                {countProgress.countedLines}/{countProgress.totalLines} · {countProgress.totalPhysicalPcs} PCS
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveCounts(false)}
                  className="min-h-[40px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  {messages.controls.save}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSubmitSession()}
                  className="min-h-[40px] px-3.5 rounded-lg bg-teal-700 text-white text-xs font-semibold cursor-pointer"
                >
                  {messages.phase3.submit}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <CameraBarcodeScannerModal
        open={scannerOpen}
        locale={locale}
        paused={ambiguousScanState !== null}
        title={
          locale === 'km'
            ? `ស្កេនរាប់ស្តុក · ${selectedSession?.session_number ?? ''}`
            : `Scan-to-Count · ${selectedSession?.session_number ?? ''}`
        }
        subtitle={scanLocationCode || undefined}
        summaryText={
          locale === 'km'
            ? `រាប់រួច ${countProgress.countedLines}/${countProgress.totalLines} មុខ · ${countProgress.totalPhysicalPcs} ឯកតា`
            : `${countProgress.countedLines}/${countProgress.totalLines} lines · ${countProgress.totalPhysicalPcs} PCS`
        }
        onClose={() => setScannerOpen(false)}
        onSwitchToManualInput={() => {
          scanInputRef.current?.focus();
        }}
        onCodeScanned={(code) => handleScanStockCountCode(code, { fromCamera: true })}
      />
    </div>
  );
}
