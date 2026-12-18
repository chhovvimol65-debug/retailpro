import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BookmarkPlus,
  Clock,
  Search,
  Trash2,
} from 'lucide-react';
import { Phase7SchemaNotice, usePhase7SchemaReady } from '@/src/components/common/Phase7SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { useAuth } from '@/src/modules/auth/AuthContext';

interface SearchResultItem {
  category: string;
  id: string;
  code: string;
  titleEn: string;
  titleKm: string;
  subtitle: string;
}

interface SearchHistoryRow {
  id: string;
  query_text: string;
  entity_scope: string;
  result_count: number;
  created_at: string;
}

interface SavedFilterRow {
  id: string;
  filter_name: string;
  query_text: string;
  entity_scope: string;
}

export function GlobalSearchPanel() {
  const { locale, messages } = useI18n();
  const { accessToken } = useAuth();
  const schemaReady = usePhase7SchemaReady();

  const [queryText, setQueryText] = useState('');
  const [scope, setScope] = useState<
    'ALL' | 'PRODUCTS' | 'CUSTOMERS' | 'SUPPLIERS' | 'SALES' | 'PURCHASES' | 'DOCUMENTS'
  >('ALL');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [history, setHistory] = useState<SearchHistoryRow[]>([]);
  const [savedFilters, setSavedFilters] = useState<SavedFilterRow[]>([]);
  const [filterName, setFilterName] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    if (!accessToken) return;
    try {
      const res = await apiFetch<{
        ok: true;
        history: SearchHistoryRow[];
        savedFilters: SavedFilterRow[];
      }>('/api/search/history', { accessToken, locale });
      setHistory(res.history);
      setSavedFilters(res.savedFilters);
    } catch {
      // ignore if Phase 7 migration pending
    }
  }, [accessToken, locale]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const executeSearch = async (
    qOverride?: string,
    scopeOverride?: typeof scope,
    saveHistory = true,
  ) => {
    if (!accessToken) return;
    const q = (qOverride ?? queryText).trim();
    const sc = scopeOverride ?? scope;
    if (!q) {
      setResults([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        q,
        scope: sc,
        saveHistory: saveHistory ? 'true' : 'false',
      });
      const res = await apiFetch<{ ok: true; results: SearchResultItem[] }>(
        `/api/search?${qs.toString()}`,
        { accessToken, locale },
      );
      setResults(res.results);
      if (saveHistory) {
        await loadHistory();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  };

  const handleClearHistory = async () => {
    if (!accessToken) return;
    await apiFetch('/api/search/history', {
      method: 'DELETE',
      accessToken,
      locale,
    });
    setHistory([]);
  };

  const handleSaveFilter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !filterName.trim()) return;
    setError(null);
    try {
      await apiFetch('/api/search/saved-filters', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          filterName: filterName.trim(),
          queryText: queryText.trim(),
          entityScope: scope,
          filters: {},
        },
      });
      setFilterName('');
      await loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const handleDeleteSavedFilter = async (id: string) => {
    if (!accessToken) return;
    await apiFetch(`/api/search/saved-filters/${id}`, {
      method: 'DELETE',
      accessToken,
      locale,
    });
    await loadHistory();
  };

  const groupedResults = results.reduce<Record<string, SearchResultItem[]>>((acc, r) => {
    const list = acc[r.category] ?? [];
    list.push(r);
    acc[r.category] = list;
    return acc;
  }, {});

  return (
    <div className="space-y-6">
      <Phase7SchemaNotice schemaReady={schemaReady} />

      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">{messages.phase7.searchTitle}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {messages.phase7.searchSubtitle}
        </p>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Search Bar & Scope */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void executeSearch();
        }}
        className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-3"
      >
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="search"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder={
              locale === 'km'
                ? 'ស្វែងរកលេខកូដទំនិញ បាកូដ ផលិតផល អតិថិជន លេខទូរស័ព្ទ វិក្កយបត្រ ឬប័ណ្ណបញ្ជាទិញ...'
                : 'Search SKU, barcode, product name, customer, supplier, phone, invoice, PO...'
            }
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          />
        </div>
        <select
          value={scope}
          onChange={(e) => setScope(e.target.value as typeof scope)}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
        >
          <option value="ALL">{locale === 'km' ? 'ម៉ូឌុលដែលមានសិទ្ធិទាំងអស់' : 'All Permitted Modules'}</option>
          <option value="PRODUCTS">{locale === 'km' ? 'ផលិតផល និងប្រភេទទំនិញ' : 'Products & Variants'}</option>
          <option value="CUSTOMERS">{locale === 'km' ? 'អតិថិជន' : 'Customers'}</option>
          <option value="SUPPLIERS">{locale === 'km' ? 'អ្នកផ្គត់ផ្គង់' : 'Suppliers'}</option>
          <option value="SALES">{locale === 'km' ? 'វិក្កយបត្រលក់' : 'Sales Invoices'}</option>
          <option value="PURCHASES">{locale === 'km' ? 'ប័ណ្ណបញ្ជាទិញ' : 'Purchase Orders'}</option>
          <option value="DOCUMENTS">{locale === 'km' ? 'ឯកសារ និងចំណាយ' : 'Documents & Expenses'}</option>
        </select>
        <button
          type="submit"
          disabled={loading}
          className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer disabled:opacity-60"
        >
          {loading
            ? locale === 'km'
              ? 'កំពុងស្វែងរក...'
              : 'Searching...'
            : locale === 'km'
              ? 'ស្វែងរក'
              : 'Search'}
        </button>
      </form>

      {/* Save Current Filter */}
      <form
        onSubmit={(e) => void handleSaveFilter(e)}
        className="flex flex-wrap items-center gap-2 text-xs"
      >
        <input
          type="text"
          value={filterName}
          onChange={(e) => setFilterName(e.target.value)}
          placeholder={
            locale === 'km'
              ? 'រក្សាទុកពាក្យស្វែងរកបច្ចុប្បន្នជាតម្រង...'
              : 'Save current query as filter preset...'
          }
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 min-w-[220px]"
        />
        <button
          type="submit"
          disabled={!filterName.trim()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-medium cursor-pointer disabled:opacity-50"
        >
          <BookmarkPlus className="w-3.5 h-3.5" />
          <span>{locale === 'km' ? 'រក្សាទុកតម្រង' : 'Save Filter'}</span>
        </button>
      </form>

      {/* Results + History Split */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 space-y-4">
          {Object.keys(groupedResults).length === 0 ? (
            <div className="p-8 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
              {queryText.trim()
                ? locale === 'km'
                  ? 'រកមិនឃើញទិន្នន័យត្រូវគ្នាដែលស្ថិតក្នុងសិទ្ធិរបស់អ្នកទេ។'
                  : 'No matching records found within your authorized permissions.'
                : locale === 'km'
                  ? 'សូមវាយពាក្យគន្លឹះខាងលើ ឬជ្រើសរើសតម្រងដែលបានរក្សាទុក ដើម្បីស្វែងរកទិន្នន័យ។'
                  : 'Enter a keyword above or select a saved filter to search across RetailPro.'}
            </div>
          ) : (
            Object.entries(groupedResults).map(([cat, items]) => (
              <section
                key={cat}
                className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden"
              >
                <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-semibold">
                  <span>{cat}</span>
                  <span className="tabular-nums text-slate-500">{items.length}</span>
                </div>
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {items.map((item) => (
                    <div key={`${item.category}-${item.id}`} className="px-4 py-3 flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold truncate">
                          {locale === 'km' ? item.titleKm : item.titleEn}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">{item.subtitle}</p>
                      </div>
                      <span className="text-xs font-mono text-teal-700 dark:text-teal-400 shrink-0">
                        {item.code}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>

        <div className="space-y-4">
          <section className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h2 className="text-xs font-semibold">
              {locale === 'km' ? 'តម្រងដែលបានរក្សាទុក' : 'Saved Filters'}
            </h2>
            {savedFilters.length === 0 ? (
              <p className="text-[11px] text-slate-500">
                {locale === 'km' ? 'មិនទាន់មានតម្រងរក្សាទុកទេ។' : 'No saved filters yet.'}
              </p>
            ) : (
              <div className="space-y-2">
                {savedFilters.map((sf) => (
                  <div
                    key={sf.id}
                    className="flex items-center justify-between gap-2 text-xs p-2 rounded-lg bg-slate-50 dark:bg-slate-800/40"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setQueryText(sf.query_text);
                        setScope(sf.entity_scope as typeof scope);
                        void executeSearch(sf.query_text, sf.entity_scope as typeof scope, false);
                      }}
                      className="text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <p className="font-medium truncate">{sf.filter_name}</p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {sf.entity_scope} · &quot;{sf.query_text}&quot;
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSavedFilter(sf.id)}
                      className="p-1 text-red-600 cursor-pointer"
                      aria-label={locale === 'km' ? 'លុបតម្រងរក្សាទុក' : 'Delete saved filter'}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                <span>{locale === 'km' ? 'ប្រវត្តិស្វែងរក' : 'Search History'}</span>
              </h2>
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearHistory()}
                  className="text-[11px] text-red-600 hover:underline cursor-pointer"
                >
                  {locale === 'km' ? 'សម្អាត' : 'Clear'}
                </button>
              )}
            </div>
            {history.length === 0 ? (
              <p className="text-[11px] text-slate-500">
                {locale === 'km' ? 'មិនទាន់មានប្រវត្តិស្វែងរកទេ។' : 'No recent searches.'}
              </p>
            ) : (
              <div className="space-y-1.5">
                {history.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => {
                      setQueryText(h.query_text);
                      setScope(h.entity_scope as typeof scope);
                      void executeSearch(h.query_text, h.entity_scope as typeof scope, false);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/50 flex items-center justify-between text-xs cursor-pointer"
                  >
                    <span className="truncate">{h.query_text}</span>
                    <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                      {h.result_count} ({h.entity_scope})
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
