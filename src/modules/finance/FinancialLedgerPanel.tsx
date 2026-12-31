import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDownUp,
  BookCheck,
  BookOpen,
  Calendar,
  CheckCircle2,
  GitCompareArrows,
  LineChart as LineChartIcon,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Scale,
  ShieldCheck,
  TrendingUp,
  Unlock,
} from 'lucide-react';
import {
  DeltaBadgeText,
  PeriodComparisonTable,
  ProfitStructureBar,
  TrendComparisonChart,
  type ChartDataPoint,
  type ChartSeriesSpec,
} from '@/src/components/charts/AnalyticsCharts';
import { BusinessIntelligenceSection } from '@/src/components/charts/BusinessIntelligenceSection';
import { ActionConfirmDialog, type ConfirmActionSpec } from '@/src/components/common/ActionConfirmDialog';
import { Phase6SchemaNotice, usePhase6SchemaReady } from '@/src/components/common/Phase6SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import type { BooksIntegrityResult } from '@/src/lib/utils/reconciliation';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  AnalyticsDeltaMetric,
  AnalyticsGranularity,
  AnalyticsPeriodRange,
  BalanceSheetStatement,
  BusinessIntelligenceSnapshot,
  CashFlowStatement,
  ComparisonMode,
  FinancialPeriodRecord,
  LedgerAccountRecord,
  PnlTrendBucket,
  ReportComparisonRow,
} from '@/src/types/domain';

interface AccountWithBalance extends LedgerAccountRecord {
  totalDebitUsd: number;
  totalCreditUsd: number;
  balanceUsd: number;
}

interface JournalEntryRow {
  id: string;
  entry_number: string;
  entry_date: string;
  source_type: string;
  reference_number: string | null;
  description: string;
  original_currency: 'USD' | 'KHR';
  fx_rate_snapshot: number;
  total_debit_usd: number;
  total_credit_usd: number;
  journal_lines: Array<{
    id: string;
    line_no: number;
    account_code: string;
    debit_usd: number;
    credit_usd: number;
    memo: string | null;
    ledger_accounts?: { name_en?: string; name_km?: string } | null;
  }>;
}

interface ProfitLossSummaryResponse {
  grossSalesUsd: number;
  grossSalesKhr: number;
  salesReturnsUsd: number;
  netRevenueUsd: number;
  historicalCogsUsd: number;
  soldCogsAdjustmentUsd: number;
  totalCogsUsd: number;
  grossProfitUsd: number;
  grossMarginPct: number;
  operatingExpensesUsd: number;
  inventoryLossExpenseUsd: number;
  shippingExpenseUsd: number;
  totalExpensesUsd: number;
  netProfitUsd: number;
  remainingInventoryAdjustmentUsd: number;
  currentInventoryValuationUsd: number;
}

interface ProfitLossAnalyticsResponse {
  ok: true;
  granularity: AnalyticsGranularity;
  compareMode: ComparisonMode;
  period: AnalyticsPeriodRange;
  comparePeriod: AnalyticsPeriodRange | null;
  currentSummary: ProfitLossSummaryResponse & { orderCount?: number };
  previousSummary: (ProfitLossSummaryResponse & { orderCount?: number }) | null;
  deltas: {
    grossSalesUsd: AnalyticsDeltaMetric;
    netRevenueUsd: AnalyticsDeltaMetric;
    totalCogsUsd: AnalyticsDeltaMetric;
    grossProfitUsd: AnalyticsDeltaMetric;
    totalExpensesUsd: AnalyticsDeltaMetric;
    netProfitUsd: AnalyticsDeltaMetric;
    grossMarginPct: AnalyticsDeltaMetric;
    orderCount: AnalyticsDeltaMetric;
  } | null;
  series: PnlTrendBucket[];
  comparisonRows: ReportComparisonRow[];
}

type LedgerTab =
  | 'pnl'
  | 'business-insights'
  | 'balance-sheet'
  | 'cash-flow'
  | 'journals'
  | 'accounts'
  | 'periods'
  | 'integrity';

function isoDaysAgo(days: number): string {
  const dt = new Date(Date.now() + 7 * 3600_000 - days * 86_400_000);
  return dt.toISOString().slice(0, 10);
}

function todayPp(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

export function FinancialLedgerPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase6SchemaReady();

  const [tab, setTab] = useState<LedgerTab>('pnl');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [pnl, setPnl] = useState<ProfitLossSummaryResponse | null>(null);
  const [pnlAnalytics, setPnlAnalytics] = useState<ProfitLossAnalyticsResponse | null>(null);
  const [granularity, setGranularity] = useState<AnalyticsGranularity>('monthly');
  const [compareMode, setCompareMode] = useState<ComparisonMode>('previous_period');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [compareFrom, setCompareFrom] = useState('');
  const [compareTo, setCompareTo] = useState('');
  const [entries, setEntries] = useState<JournalEntryRow[]>([]);
  const [sourceFilter, setSourceFilter] = useState('');
  const [accounts, setAccounts] = useState<AccountWithBalance[]>([]);
  const [periods, setPeriods] = useState<FinancialPeriodRecord[]>([]);
  const [booksIntegrity, setBooksIntegrity] = useState<BooksIntegrityResult | null>(null);
  const [asOfDate, setAsOfDate] = useState<string>(todayPp());
  const [balanceSheet, setBalanceSheet] = useState<BalanceSheetStatement | null>(null);
  const [cashFlow, setCashFlow] = useState<CashFlowStatement | null>(null);
  const [businessIntel, setBusinessIntel] = useState<BusinessIntelligenceSnapshot | null>(null);
  const [exportingPack, setExportingPack] = useState(false);

  // Manual Journal Entry modal
  const [showManual, setShowManual] = useState(false);
  const [jeDate, setJeDate] = useState(todayPp());
  const [jeRef, setJeRef] = useState('');
  const [jeDesc, setJeDesc] = useState('');
  const [jeLines, setJeLines] = useState<
    Array<{ accountCode: string; debitUsd: string; creditUsd: string; memo: string }>
  >([
    { accountCode: '6190', debitUsd: '', creditUsd: '', memo: '' },
    { accountCode: '1010', debitUsd: '', creditUsd: '', memo: '' },
  ]);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

  const canManage = hasPermission('settings.manage');
  const canExportAccountantPack =
    hasPermission('reports.export') && hasPermission('reports.view');

  const loadAll = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const today = todayPp();
      const effectiveCfFrom = fromDate || `${today.slice(0, 7)}-01`;
      const effectiveCfTo = toDate || today;
      const effectiveAsOf = asOfDate || toDate || today;

      const pnlQs = new URLSearchParams();
      pnlQs.set('granularity', granularity);
      pnlQs.set('compareMode', compareMode);
      if (fromDate) pnlQs.set('from', fromDate);
      if (toDate) pnlQs.set('to', toDate);
      if (compareMode === 'custom') {
        if (compareFrom) pnlQs.set('compareFrom', compareFrom);
        if (compareTo) pnlQs.set('compareTo', compareTo);
      }
      const entryQs = sourceFilter ? `?sourceType=${encodeURIComponent(sourceFilter)}` : '';

      const [analyticsRes, jeRes, acctRes, perRes, integrityRes, bsRes, cfRes, biRes] = await Promise.all([
        apiFetch<ProfitLossAnalyticsResponse>(
          `/api/finance/profit-loss/analytics?${pnlQs.toString()}`,
          { accessToken, locale },
        ),
        apiFetch<{ ok: true; entries: JournalEntryRow[] }>(`/api/ledger/entries${entryQs}`, {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; accounts: AccountWithBalance[] }>('/api/ledger/accounts', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; periods: FinancialPeriodRecord[] }>('/api/ledger/periods', {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; booksIntegrity: BooksIntegrityResult }>('/api/reports/books-integrity', {
          accessToken,
          locale,
        }).catch(() => null),
        apiFetch<{ ok: true; balanceSheet: BalanceSheetStatement }>(
          `/api/ledger/balance-sheet?asOf=${encodeURIComponent(effectiveAsOf)}`,
          { accessToken, locale },
        ).catch(() => null),
        apiFetch<{ ok: true; cashFlow: CashFlowStatement }>(
          `/api/ledger/cash-flow?from=${encodeURIComponent(effectiveCfFrom)}&to=${encodeURIComponent(effectiveCfTo)}`,
          { accessToken, locale },
        ).catch(() => null),
        apiFetch<{ ok: true; businessIntelligence: BusinessIntelligenceSnapshot }>(
          `/api/finance/business-insights?${pnlQs.toString()}`,
          { accessToken, locale },
        ).catch(() => null),
      ]);

      setPnlAnalytics(analyticsRes);
      setPnl(analyticsRes.currentSummary);
      setEntries(jeRes.entries);
      setAccounts(acctRes.accounts);
      setPeriods(perRes.periods);
      setBooksIntegrity(integrityRes?.booksIntegrity ?? null);
      setBalanceSheet(bsRes?.balanceSheet ?? null);
      setCashFlow(cfRes?.cashFlow ?? null);
      setBusinessIntel(biRes?.businessIntelligence ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    asOfDate,
    compareFrom,
    compareMode,
    compareTo,
    fromDate,
    granularity,
    locale,
    messages.errors.INTERNAL_ERROR,
    sourceFilter,
    toDate,
  ]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleDownloadAccountantPack = async () => {
    if (!accessToken || !canExportAccountantPack) return;
    setExportingPack(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set('granularity', granularity);
      qs.set('compareMode', compareMode);
      if (compareMode === 'custom') {
        if (compareFrom) qs.set('compareFrom', compareFrom);
        if (compareTo) qs.set('compareTo', compareTo);
      }
      if (fromDate) qs.set('from', fromDate);
      const effectiveTo = toDate || asOfDate;
      if (effectiveTo) qs.set('to', effectiveTo);
      const res = await fetch(`/api/reports/accountant-pack/export?${qs.toString()}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'x-locale': locale,
        },
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(
          errJson?.error?.message ??
            (locale === 'km'
              ? `នាំចេញកញ្ចប់គណនេយ្យករបរាជ័យ (${res.status})`
              : `Accountant Pack export failed (${res.status})`),
        );
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `retailpro-accountant-pack-${todayPp()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setExportingPack(false);
    }
  };

  const handleSyncPostings = async () => {
    if (!accessToken) return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: true;
        newlyPostedCount: number;
        totalPostedEntries: number;
        skippedUnbalancedCount?: number;
        failedCount?: number;
        failures?: Array<{
          dedupeKey: string;
          sourceType: string;
          referenceNumber: string;
          reason: string;
          kind: 'UNBALANCED' | 'RPC_ERROR';
        }>;
      }>('/api/ledger/sync-postings', {
        method: 'POST',
        accessToken,
        locale,
        body: {},
      });

      const skipped = res.skippedUnbalancedCount ?? 0;
      const failed = res.failedCount ?? 0;
      const failures = res.failures ?? [];

      if (skipped > 0 || failed > 0) {
        if (res.newlyPostedCount > 0) {
          setNotice(
            locale === 'km'
              ? `បានបង្ហោះថ្មី ${res.newlyPostedCount} (សរុប ${res.totalPostedEntries})`
              : `Posted ${res.newlyPostedCount} new entries (${res.totalPostedEntries} total)`,
          );
        }
        const firstDetail = failures[0]
          ? ` — [${failures[0].sourceType} ${failures[0].referenceNumber}]: ${failures[0].reason}`
          : '';
        setError(
          locale === 'km'
            ? `សមកាលកម្មមានបញ្ហា៖ បរាជ័យ ${failed}, រំលងដោយសារឥណពន្ធ និងឥណទានមិនស្មើគ្នា ${skipped}${firstDetail}`
            : `Sync completed with issues: ${failed} failed, ${skipped} unbalanced skipped${firstDetail}`,
        );
      } else {
        setNotice(
          locale === 'km'
            ? `បានធ្វើសមកាលកម្មរួចរាល់៖ បង្ហោះថ្មី ${res.newlyPostedCount} (សរុប ${res.totalPostedEntries})`
            : `Ledger synced cleanly: ${res.newlyPostedCount} new entries posted (${res.totalPostedEntries} total)`,
        );
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSyncing(false);
    }
  };

  const requestTogglePeriod = (p: FinancialPeriodRecord) => {
    const isClosing = p.status === 'OPEN';
    setConfirmRequest({
      severity: isClosing ? 'warning' : 'info',
      title: isClosing
        ? locale === 'km'
          ? 'បិទគ្រាគណនេយ្យ'
          : 'Close Financial Period'
        : locale === 'km'
          ? 'បើកគ្រាគណនេយ្យឡើងវិញ'
          : 'Reopen Financial Period',
      targetLabel: p.periodCode,
      targetMeta: `${p.startDate} → ${p.endDate}`,
      description: isClosing
        ? locale === 'km'
          ? 'ការបិទគ្រាគណនេយ្យនឹងចាក់សោការកត់ត្រាទិនានុប្បវត្តិចូលក្នុងគ្រានេះ។'
          : 'Closing this financial period prevents new or backdated journal postings inside its date range.'
        : locale === 'km'
          ? 'ការបើកគ្រាគណនេយ្យឡើងវិញនឹងអនុញ្ញាតឱ្យកត់ត្រាទិនានុប្បវត្តិចូលគ្រានេះម្តងទៀត។'
          : 'Reopening this financial period allows journal postings within its date range again.',
      impactNotes: isClosing
        ? [
            locale === 'km'
              ? 'ប្រតិបត្តិការលក់ ទិញ ឬចំណាយក្នុងគ្រានេះមិនអាចបង្ហោះកំណត់ត្រាគណនេយ្យបន្ថែមទៀតទេ រហូតដល់បើកឡើងវិញ។'
              : 'No new sales, expenses, or manual journal postings can target this closed period until reopened.',
            locale === 'km'
              ? 'កំណត់ត្រាសវនកម្មនឹងរក្សាទុកមូលហេតុនៃការបិទគ្រា។'
              : 'Audit trail records who closed this period and why.',
          ]
        : [
            locale === 'km'
              ? 'កំណត់ត្រាសវនកម្មនឹងកត់ត្រាការបើកគ្រាគណនេយ្យឡើងវិញ។'
              : 'Audit log records this period reopen action.',
          ],
      showReason: true,
      requireReason: isClosing,
      minReasonLength: 2,
      confirmLabel: isClosing
        ? locale === 'km'
          ? 'បិទគ្រាគណនេយ្យ'
          : 'Close Period'
        : locale === 'km'
          ? 'បើកឡើងវិញ'
          : 'Reopen Period',
      onConfirm: async (reason) => {
        if (!accessToken) return;
        setError(null);
        setNotice(null);
        try {
          await apiFetch(`/api/ledger/periods/${p.id}`, {
            method: 'PATCH',
            accessToken,
            locale,
            body: {
              status: isClosing ? 'CLOSED' : 'OPEN',
              notes: reason || undefined,
            },
          });
          setNotice(
            isClosing
              ? locale === 'km'
                ? `បានបិទគ្រាគណនេយ្យ ${p.periodCode}`
                : `Financial period ${p.periodCode} closed.`
              : locale === 'km'
                ? `បានបើកគ្រាគណនេយ្យ ${p.periodCode} ឡើងវិញ`
                : `Financial period ${p.periodCode} reopened.`,
          );
          await loadAll();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const handleCreateManualEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    try {
      await apiFetch('/api/ledger/entries', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          entryDate: jeDate,
          referenceNumber: jeRef.trim(),
          description: jeDesc.trim(),
          originalCurrency: 'USD',
          lines: jeLines.map((l) => ({
            accountCode: l.accountCode,
            debitUsd: Number(l.debitUsd || 0),
            creditUsd: Number(l.creditUsd || 0),
            memo: l.memo.trim(),
          })),
        },
      });
      setShowManual(false);
      setJeRef('');
      setJeDesc('');
      setNotice(locale === 'km' ? 'បានកត់ត្រាកំណត់ត្រាទិនានុប្បវត្តិដោយជោគជ័យ' : 'Balanced journal entry posted');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase6.ledgerTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.phase6.ledgerSubtitle}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0 no-print">
          {canExportAccountantPack && (
            <button
              type="button"
              disabled={exportingPack}
              title={messages.businessInsights.accountantPackTooltip}
              onClick={() => void handleDownloadAccountantPack()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-700 hover:bg-indigo-800 disabled:opacity-60 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              <BookCheck className="w-3.5 h-3.5" />
              <span>
                {exportingPack
                  ? messages.accountingPhaseC.accountantPackDownloading
                  : messages.accountingPhaseC.accountantPackBtn}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncPostings()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{messages.phase6.syncPostings}</span>
          </button>
        </div>
      </div>

      <Phase6SchemaNotice schemaReady={schemaReady} />

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-800 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {booksIntegrity && (booksIntegrity.pendingSync.totalPendingCount > 0 || booksIntegrity.failCount > 0) && (
        <div
          className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs ${
            booksIntegrity.failCount > 0
              ? 'bg-red-50/80 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
              : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span className="font-semibold">
              {booksIntegrity.healthy
                ? messages.booksIntegrity.healthyBadge
                : `${messages.booksIntegrity.reviewBadge} (${booksIntegrity.failCount} ${messages.booksIntegrity.statusFail})`}
            </span>
            {booksIntegrity.pendingSync.totalPendingCount > 0 && (
              <span className="px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/80 border border-current/20 font-medium tabular-nums">
                {messages.booksIntegrity.pendingSyncBanner}: {booksIntegrity.pendingSync.totalPendingCount}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {booksIntegrity.pendingSync.totalPendingCount > 0 && (
              <button
                type="button"
                disabled={syncing}
                onClick={() => void handleSyncPostings()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} />
                <span>{messages.booksIntegrity.syncNowBtn}</span>
              </button>
            )}
            {tab !== 'integrity' && (
              <button
                type="button"
                onClick={() => setTab('integrity')}
                className="px-3 py-1.5 rounded-lg border border-current/25 bg-white/80 dark:bg-slate-900/80 text-xs font-medium cursor-pointer"
              >
                {messages.booksIntegrity.viewChecksBtn}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3 no-print">
        {(
          [
            { id: 'pnl', label: locale === 'km' ? 'ប្រាក់ចំណេញ និងថ្លៃដើម' : 'Profit & Loss / COGS', icon: TrendingUp },
            { id: 'business-insights', label: messages.businessInsights.tabTitle, icon: LineChartIcon },
            { id: 'balance-sheet', label: messages.accountingPhaseC.balanceSheetTab, icon: Scale },
            { id: 'cash-flow', label: messages.accountingPhaseC.cashFlowTab, icon: ArrowDownUp },
            { id: 'journals', label: locale === 'km' ? 'បញ្ជីទិនានុប្បវត្តិ' : 'Journal Entries', icon: BookOpen },
            { id: 'accounts', label: locale === 'km' ? 'តារាងគណនី' : 'Chart of Accounts', icon: BookOpen },
            { id: 'periods', label: locale === 'km' ? 'គ្រាគណនេយ្យ' : 'Financial Periods', icon: Calendar },
            { id: 'integrity', label: messages.booksIntegrity.tabTitle, icon: ShieldCheck },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                tab === t.id
                  ? 'bg-teal-700 text-white'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
              {t.id === 'integrity' && booksIntegrity && (
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold tabular-nums ${
                    tab === 'integrity'
                      ? 'bg-white/20 text-white'
                      : booksIntegrity.failCount > 0
                        ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                        : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  }`}
                >
                  {booksIntegrity.passCount}/{booksIntegrity.checks.length}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Profit & Loss */}
      {tab === 'pnl' && pnl && (
        <div className="space-y-6">
          {/* Analytics Controls Bar */}
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Granularity Switcher */}
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
                {(
                  [
                    { id: 'daily', km: 'ប្រចាំថ្ងៃ', en: 'Daily' },
                    { id: 'monthly', km: 'ប្រចាំខែ', en: 'Monthly' },
                    { id: 'yearly', km: 'ប្រចាំឆ្នាំ', en: 'Yearly' },
                  ] as const
                ).map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => {
                      setGranularity(g.id);
                      setFromDate('');
                      setToDate('');
                    }}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      granularity === g.id
                        ? 'bg-teal-700 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {locale === 'km' ? g.km : g.en}
                  </button>
                ))}
              </div>

              {/* Quick Range Presets */}
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  {
                    key: '7d',
                    km: '៧ ថ្ងៃ',
                    en: '7D',
                    apply: () => {
                      setGranularity('daily');
                      setFromDate(isoDaysAgo(6));
                      setToDate(todayPp());
                    },
                  },
                  {
                    key: '30d',
                    km: '៣០ ថ្ងៃ',
                    en: '30D',
                    apply: () => {
                      setGranularity('daily');
                      setFromDate(isoDaysAgo(29));
                      setToDate(todayPp());
                    },
                  },
                  {
                    key: 'month',
                    km: 'ខែនេះ',
                    en: 'This Month',
                    apply: () => {
                      const t = todayPp();
                      setGranularity('daily');
                      setFromDate(`${t.slice(0, 7)}-01`);
                      setToDate(t);
                    },
                  },
                  {
                    key: 'year',
                    km: 'ឆ្នាំនេះ',
                    en: 'This Year',
                    apply: () => {
                      const y = todayPp().slice(0, 4);
                      setGranularity('monthly');
                      setFromDate(`${y}-01-01`);
                      setToDate(`${y}-12-31`);
                    },
                  },
                  {
                    key: '5y',
                    km: '៥ ឆ្នាំ',
                    en: '5 Years',
                    apply: () => {
                      const y = Number(todayPp().slice(0, 4));
                      setGranularity('yearly');
                      setFromDate(`${y - 4}-01-01`);
                      setToDate(`${y}-12-31`);
                    },
                  },
                ].map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={preset.apply}
                    className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {locale === 'km' ? preset.km : preset.en}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-500">
                  {locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From'}
                </span>
                <input
                  type="date"
                  value={fromDate || pnlAnalytics?.period.from || ''}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-500">
                  {locale === 'km' ? 'ដល់ថ្ងៃ' : 'To'}
                </span>
                <input
                  type="date"
                  value={toDate || pnlAnalytics?.period.to || ''}
                  onChange={(e) => setToDate(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="flex items-center gap-1 text-[11px] font-medium text-slate-500">
                  <GitCompareArrows className="w-3 h-3" />
                  <span>{locale === 'km' ? 'របៀបប្រៀបធៀប' : 'Compare With'}</span>
                </span>
                <select
                  value={compareMode}
                  onChange={(e) => setCompareMode(e.target.value as ComparisonMode)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="none">{locale === 'km' ? 'គ្មានការប្រៀបធៀប' : 'No Comparison'}</option>
                  <option value="previous_period">
                    {locale === 'km' ? 'គ្រាមុនជាប់គ្នា' : 'Previous Period'}
                  </option>
                  <option value="year_over_year">
                    {locale === 'km' ? 'ឆ្នាំមុនរយៈពេលដូចគ្នា' : 'Same Period Last Year'}
                  </option>
                  <option value="custom">
                    {locale === 'km' ? 'កំណត់ថ្ងៃប្រៀបធៀបផ្ទាល់ខ្លួន' : 'Custom Period B'}
                  </option>
                </select>
              </label>

              {compareMode === 'custom' && (
                <>
                  <label className="space-y-1">
                    <span className="block text-[11px] font-medium text-slate-500">
                      {locale === 'km' ? 'គ្រាប្រៀបធៀប ចាប់ពី' : 'Compare From'}
                    </span>
                    <input
                      type="date"
                      value={compareFrom}
                      onChange={(e) => setCompareFrom(e.target.value)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11px] font-medium text-slate-500">
                      {locale === 'km' ? 'គ្រាប្រៀបធៀប ដល់ថ្ងៃ' : 'Compare To'}
                    </span>
                    <input
                      type="date"
                      value={compareTo}
                      onChange={(e) => setCompareTo(e.target.value)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                    />
                  </label>
                </>
              )}

              {(fromDate || toDate || compareMode !== 'none') && (
                <button
                  type="button"
                  onClick={() => {
                    setFromDate('');
                    setToDate('');
                    setCompareMode('none');
                    setCompareFrom('');
                    setCompareTo('');
                  }}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {locale === 'km' ? 'សម្អាតតម្រង' : 'Reset'}
                </button>
              )}

              {pnlAnalytics?.comparePeriod && (
                <div className="ml-auto text-[11px] text-slate-500 font-mono tabular-nums">
                  {pnlAnalytics.period.from} → {pnlAnalytics.period.to}
                  <span className="mx-1.5 text-slate-400">vs</span>
                  {pnlAnalytics.comparePeriod.from} → {pnlAnalytics.comparePeriod.to}
                </div>
              )}
            </div>
          </div>

          {/* 4 KPI Summary Cards with Delta Indicators */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
              <p className="text-xs text-slate-500">{locale === 'km' ? 'ចំណូលលក់សុទ្ធ' : 'Net Revenue'}</p>
              <p className="text-xl font-bold font-mono tabular-nums">{formatMoney(pnl.netRevenueUsd, 'USD')}</p>
              {pnlAnalytics?.deltas ? (
                <DeltaBadgeText
                  delta={pnlAnalytics.deltas.netRevenueUsd.delta}
                  deltaPct={pnlAnalytics.deltas.netRevenueUsd.deltaPct}
                  higherIsBetter={true}
                  locale={locale}
                />
              ) : (
                <p className="text-[11px] text-slate-500 tabular-nums">
                  {locale === 'km' ? 'លក់ជាប្រាក់រៀល៖' : 'KHR Sales:'} {formatMoney(pnl.grossSalesKhr, 'KHR')}
                </p>
              )}
            </div>

            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
              <p className="text-xs text-slate-500">{locale === 'km' ? 'ថ្លៃដើមទំនិញលក់' : 'Total COGS'}</p>
              <p className="text-xl font-bold font-mono tabular-nums">{formatMoney(pnl.totalCogsUsd, 'USD')}</p>
              {pnlAnalytics?.deltas ? (
                <DeltaBadgeText
                  delta={pnlAnalytics.deltas.totalCogsUsd.delta}
                  deltaPct={pnlAnalytics.deltas.totalCogsUsd.deltaPct}
                  higherIsBetter={false}
                  locale={locale}
                />
              ) : (
                <p className="text-[11px] text-slate-500 tabular-nums">
                  {locale === 'km' ? 'ប្រវត្តិ៖' : 'Hist:'} {formatMoney(pnl.historicalCogsUsd, 'USD')} ·{' '}
                  {locale === 'km' ? 'កែតម្រូវថ្លៃ៖' : 'Cost Adj:'} {formatMoney(pnl.soldCogsAdjustmentUsd, 'USD')}
                </p>
              )}
            </div>

            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
              <p className="text-xs text-slate-500">{locale === 'km' ? 'ប្រាក់ចំណេញដុល' : 'Gross Profit'}</p>
              <p className="text-xl font-bold font-mono text-teal-700 dark:text-teal-400 tabular-nums">
                {formatMoney(pnl.grossProfitUsd, 'USD')}
              </p>
              {pnlAnalytics?.deltas ? (
                <DeltaBadgeText
                  delta={pnlAnalytics.deltas.grossProfitUsd.delta}
                  deltaPct={pnlAnalytics.deltas.grossProfitUsd.deltaPct}
                  higherIsBetter={true}
                  locale={locale}
                />
              ) : (
                <p className="text-[11px] text-slate-500 tabular-nums">
                  {locale === 'km' ? 'អត្រាចំណេញ៖' : 'Margin:'} {pnl.grossMarginPct}%
                </p>
              )}
            </div>

            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
              <p className="text-xs text-slate-500">{locale === 'km' ? 'ប្រាក់ចំណេញសុទ្ធ' : 'Net Profit'}</p>
              <p
                className={`text-xl font-bold font-mono tabular-nums ${
                  pnl.netProfitUsd >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                }`}
              >
                {formatMoney(pnl.netProfitUsd, 'USD')}
              </p>
              {pnlAnalytics?.deltas ? (
                <DeltaBadgeText
                  delta={pnlAnalytics.deltas.netProfitUsd.delta}
                  deltaPct={pnlAnalytics.deltas.netProfitUsd.deltaPct}
                  higherIsBetter={true}
                  locale={locale}
                />
              ) : (
                <p className="text-[11px] text-slate-500 tabular-nums">
                  {locale === 'km' ? 'ចំណាយ៖' : 'Expenses:'} {formatMoney(pnl.totalExpensesUsd, 'USD')}
                </p>
              )}
            </div>
          </div>

          {/* Trend Chart + Revenue Structure Split */}
          {pnlAnalytics && (
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
              <div className="xl:col-span-2">
                {(() => {
                  const hasPrev = Boolean(pnlAnalytics.comparePeriod);
                  const chartSeries: ChartSeriesSpec[] = [
                    {
                      id: 'netRevenueUsd',
                      labelEn: 'Net Revenue',
                      labelKm: 'ចំណូលសុទ្ធ',
                      color: '#087F75',
                    },
                    {
                      id: 'cogsUsd',
                      labelEn: 'COGS',
                      labelKm: 'ថ្លៃដើមទំនិញ',
                      color: '#D97706',
                    },
                    {
                      id: 'totalExpensesUsd',
                      labelEn: 'Expenses',
                      labelKm: 'ចំណាយប្រតិបត្តិការ',
                      color: '#DC2626',
                      defaultVisible: !hasPrev,
                    },
                    {
                      id: 'netProfitUsd',
                      labelEn: 'Net Profit',
                      labelKm: 'ប្រាក់ចំណេញសុទ្ធ',
                      color: '#16A34A',
                    },
                    ...(hasPrev
                      ? [
                          {
                            id: 'prevNetRevenueUsd',
                            labelEn: 'Prev Revenue',
                            labelKm: 'ចំណូលគ្រាមុន',
                            color: '#64748B',
                            dashed: true,
                          },
                          {
                            id: 'prevNetProfitUsd',
                            labelEn: 'Prev Net Profit',
                            labelKm: 'ចំណេញគ្រាមុន',
                            color: '#94A3B8',
                            dashed: true,
                            defaultVisible: false,
                          },
                        ]
                      : []),
                  ];

                  const chartData: ChartDataPoint[] = pnlAnalytics.series.map((b) => ({
                    bucketKey: b.bucketKey,
                    labelEn: b.labelEn,
                    labelKm: b.labelKm,
                    compareLabelEn: b.previous?.labelEn,
                    compareLabelKm: b.previous?.labelKm,
                    count: b.orderCount,
                    values: {
                      netRevenueUsd: b.netRevenueUsd,
                      cogsUsd: b.cogsUsd,
                      totalExpensesUsd: b.totalExpensesUsd,
                      netProfitUsd: b.netProfitUsd,
                      ...(b.previous
                        ? {
                            prevNetRevenueUsd: b.previous.netRevenueUsd,
                            prevNetProfitUsd: b.previous.netProfitUsd,
                          }
                        : {}),
                    },
                  }));

                  const granLabel =
                    granularity === 'daily'
                      ? locale === 'km'
                        ? 'ប្រចាំថ្ងៃ'
                        : 'Daily'
                      : granularity === 'monthly'
                        ? locale === 'km'
                          ? 'ប្រចាំខែ'
                          : 'Monthly'
                        : locale === 'km'
                          ? 'ប្រចាំឆ្នាំ'
                          : 'Yearly';

                  return (
                    <TrendComparisonChart
                      title={
                        locale === 'km'
                          ? `និន្នាការប្រាក់ចំណូល ថ្លៃដើម និងចំណេញ (${granLabel})`
                          : `${granLabel} Revenue, COGS & Profit Trend`
                      }
                      subtitle={
                        pnlAnalytics.comparePeriod
                          ? locale === 'km'
                            ? `ប្រៀបធៀប ${pnlAnalytics.period.from}..${pnlAnalytics.period.to} ជាមួយ ${pnlAnalytics.comparePeriod.from}..${pnlAnalytics.comparePeriod.to}`
                            : `Comparing ${pnlAnalytics.period.from}..${pnlAnalytics.period.to} vs ${pnlAnalytics.comparePeriod.from}..${pnlAnalytics.comparePeriod.to}`
                          : `${pnlAnalytics.period.from} → ${pnlAnalytics.period.to}`
                      }
                      data={chartData}
                      series={chartSeries}
                      locale={locale}
                      defaultChartType={granularity === 'daily' ? 'line' : 'bar'}
                    />
                  );
                })()}
              </div>

              <ProfitStructureBar
                netRevenueUsd={pnl.netRevenueUsd}
                cogsUsd={pnl.totalCogsUsd}
                totalExpensesUsd={pnl.totalExpensesUsd}
                netProfitUsd={pnl.netProfitUsd}
                locale={locale}
              />
            </div>
          )}

          {/* Comparative Summary Statement (when comparing two periods) */}
          {pnlAnalytics && pnlAnalytics.comparePeriod && pnlAnalytics.comparisonRows.length > 0 && (
            <PeriodComparisonTable
              title={
                locale === 'km'
                  ? 'របាយការណ៍ប្រៀបធៀបប្រាក់ចំណេញ និងថ្លៃដើម'
                  : 'Comparative Profit & Loss Summary'
              }
              periodALabel={`${pnlAnalytics.period.from} → ${pnlAnalytics.period.to}`}
              periodBLabel={`${pnlAnalytics.comparePeriod.from} → ${pnlAnalytics.comparePeriod.to}`}
              rows={pnlAnalytics.comparisonRows}
              locale={locale}
            />
          )}

          {/* Detailed P&L Line Breakdown */}
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {locale === 'km' ? 'តារាងលម្អិតប្រាក់ចំណេញ និងខាត' : 'Detailed Profit & Loss Statement'}
              </h3>
              {pnlAnalytics && (
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {pnlAnalytics.period.from} → {pnlAnalytics.period.to}
                </span>
              )}
            </div>
            <table className="w-full text-xs text-left">
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                <tr>
                  <td className="px-5 py-3 font-medium">
                    {locale === 'km' ? 'ការលក់សរុប (រក្សាទុកតម្លៃប្រវត្តិ)' : 'Gross Sales (Historical Snapshots Preserved)'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(pnl.grossSalesUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ដក៖ ការប្រគល់ទំនិញលក់ត្រឡប់ និងការបន្ថយថ្លៃ' : 'Less: Sales Returns & Allowances'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-red-600 tabular-nums">-{formatMoney(pnl.salesReturnsUsd, 'USD')}</td>
                </tr>
                <tr className="bg-slate-50/70 dark:bg-slate-800/40 font-semibold">
                  <td className="px-5 py-3">{locale === 'km' ? 'ចំណូលលក់សុទ្ធ' : 'Net Sales Revenue'}</td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(pnl.netRevenueUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ថ្លៃដើមទំនិញលក់តាមប្រវត្តិ' : 'Historical Sales COGS (at Sale WAC Snapshot)'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(pnl.historicalCogsUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ការកែតម្រូវថ្លៃដើមក្រោយទទួល (ចំណែកទំនិញលក់រួច)' : 'Post-Receipt Cost Adjustments (Already-Sold Portion)'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(pnl.soldCogsAdjustmentUsd, 'USD')}</td>
                </tr>
                <tr className="bg-slate-50/70 dark:bg-slate-800/40 font-semibold">
                  <td className="px-5 py-3">{locale === 'km' ? 'ប្រាក់ចំណេញដុល' : 'Gross Profit'}</td>
                  <td className="px-5 py-3 text-right font-mono text-teal-700 dark:text-teal-400 tabular-nums">{formatMoney(pnl.grossProfitUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ចំណាយប្រតិបត្តិការដែលបានអនុម័ត' : 'Approved Operating Expenses'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(pnl.operatingExpensesUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ការបាត់បង់ ខូចខាត និងខ្វះស្តុក' : 'Inventory Shortage, Damaged & Lost Write-Offs'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(pnl.inventoryLossExpenseUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ចំណាយដឹកជញ្ជូនក្រៅស្តុក' : 'Non-Inventory Shipping Expenses'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums">{formatMoney(pnl.shippingExpenseUsd, 'USD')}</td>
                </tr>
                <tr className="bg-slate-50 dark:bg-slate-800/60 font-bold text-sm">
                  <td className="px-5 py-3.5">{locale === 'km' ? 'ប្រាក់ចំណេញ / (ខាត) សុទ្ធ' : 'Net Profit / (Loss)'}</td>
                  <td className="px-5 py-3.5 text-right font-mono tabular-nums">{formatMoney(pnl.netProfitUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-500">
                    {locale === 'km'
                      ? 'ផលប៉ះពាល់កែតម្រូវថ្លៃដើមលើស្តុកនៅសល់ (កត់ក្នុងទ្រព្យសកម្ម មិនបញ្ចូលក្នុងចំណាយលក់)'
                      : 'Remaining Inventory Cost Adjustment Impact (Capitalized in Asset, Excluded from P&L COGS)'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                    {formatMoney(pnl.remainingInventoryAdjustmentUsd, 'USD')}
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-500">
                    {locale === 'km' ? 'តម្លៃស្តុកទំនិញអាចលក់បានបច្ចុប្បន្ន' : 'Current WH-MAIN Available Inventory Valuation'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums">
                    {formatMoney(pnl.currentInventoryValuationUsd, 'USD')}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 1A: Business Analysis, Trends & Decision Insights */}
      {tab === 'business-insights' && (
        <div className="space-y-5">
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-wrap items-end justify-between gap-3">
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
              {(
                [
                  { id: 'daily', km: 'ប្រចាំថ្ងៃ', en: 'Daily' },
                  { id: 'monthly', km: 'ប្រចាំខែ', en: 'Monthly' },
                  { id: 'yearly', km: 'ប្រចាំឆ្នាំ', en: 'Yearly' },
                ] as const
              ).map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    setGranularity(g.id);
                    setFromDate('');
                    setToDate('');
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    granularity === g.id
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {locale === 'km' ? g.km : g.en}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-500">
                  {locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From'}
                </span>
                <input
                  type="date"
                  value={fromDate || businessIntel?.period.from || ''}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-500">
                  {locale === 'km' ? 'ដល់ថ្ងៃ' : 'To'}
                </span>
                <input
                  type="date"
                  value={toDate || businessIntel?.period.to || ''}
                  onChange={(e) => setToDate(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="flex items-center gap-1 text-[11px] font-medium text-slate-500">
                  <GitCompareArrows className="w-3 h-3" />
                  <span>{locale === 'km' ? 'ប្រៀបធៀប' : 'Baseline'}</span>
                </span>
                <select
                  value={compareMode}
                  onChange={(e) => setCompareMode(e.target.value as ComparisonMode)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="previous_period">
                    {locale === 'km' ? 'គ្រាមុនជាប់គ្នា' : 'Previous Period'}
                  </option>
                  <option value="year_over_year">
                    {locale === 'km' ? 'ឆ្នាំមុនរយៈពេលដូចគ្នា' : 'Same Period Last Year'}
                  </option>
                  <option value="none">{locale === 'km' ? 'គ្មានការប្រៀបធៀប' : 'No Comparison'}</option>
                </select>
              </label>
            </div>
          </div>

          {businessIntel ? (
            <BusinessIntelligenceSection
              snapshot={businessIntel}
              locale={locale}
              onJumpToTab={(targetTab) => {
                if (
                  targetTab === 'pnl' ||
                  targetTab === 'cash-flow' ||
                  targetTab === 'balance-sheet' ||
                  targetTab === 'integrity'
                ) {
                  setTab(targetTab);
                }
              }}
            />
          ) : (
            <div className="p-8 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
              {loading
                ? locale === 'km'
                  ? 'កំពុងគណនាការវិភាគអាជីវកម្ម...'
                  : 'Computing business intelligence & trends...'
                : locale === 'km'
                  ? 'មិនអាចផ្ទុកទិន្នន័យវិភាគអាជីវកម្មបានទេ។'
                  : 'Unable to load business intelligence snapshot.'}
            </div>
          )}
        </div>
      )}

      {/* TAB 1B: Balance Sheet */}
      {tab === 'balance-sheet' && balanceSheet && (
        <div className="space-y-5">
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {messages.accountingPhaseC.balanceSheetTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {messages.accountingPhaseC.balanceSheetSubtitle}
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-2 no-print shrink-0">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-500">
                  {messages.accountingPhaseC.asOfLabel}
                </span>
                <input
                  type="date"
                  value={asOfDate}
                  onChange={(e) => setAsOfDate(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{locale === 'km' ? 'បោះពុម្ព / PDF' : 'Print / PDF'}</span>
              </button>
            </div>
          </div>

          <div
            className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs tabular-nums ${
              balanceSheet.balanced
                ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                : 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {balanceSheet.balanced ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>
                {balanceSheet.balanced
                  ? messages.accountingPhaseC.equationBalanced
                  : messages.accountingPhaseC.equationUnbalanced}
              </span>
            </div>
            <div className="font-mono">
              {formatMoney(balanceSheet.totalAssetsUsd, 'USD')} ={' '}
              {formatMoney(balanceSheet.totalLiabilitiesUsd, 'USD')} +{' '}
              {formatMoney(balanceSheet.totalEquityUsd, 'USD')} (Δ{' '}
              {formatMoney(balanceSheet.balanceVarianceUsd, 'USD')})
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            {/* Left Column: Assets */}
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {messages.accountingPhaseC.assetsSection}
                </h3>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {balanceSheet.asOfDate}
                </span>
              </div>
              <table className="w-full text-xs text-left">
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                  {balanceSheet.assets.map((row) => (
                    <tr key={row.accountCode} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-2.5 font-mono text-slate-500 w-24">{row.accountCode}</td>
                      <td className="px-4 py-2.5 text-slate-900 dark:text-slate-100">
                        {locale === 'km' ? row.nameKm : row.nameEn}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono font-medium">
                        {formatMoney(row.balanceUsd, 'USD')}
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-slate-50 dark:bg-slate-800/60 font-bold text-sm">
                    <td colSpan={2} className="px-5 py-3.5 text-slate-900 dark:text-slate-100">
                      {messages.accountingPhaseC.totalAssets}
                    </td>
                    <td className="px-5 py-3.5 text-right font-mono text-emerald-700 dark:text-emerald-400">
                      {formatMoney(balanceSheet.totalAssetsUsd, 'USD')}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Right Column: Liabilities + Equity */}
            <div className="space-y-6">
              <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {messages.accountingPhaseC.liabilitiesSection}
                  </h3>
                </div>
                <table className="w-full text-xs text-left">
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {balanceSheet.liabilities.map((row) => (
                      <tr key={row.accountCode} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-5 py-2.5 font-mono text-slate-500 w-24">{row.accountCode}</td>
                        <td className="px-4 py-2.5 text-slate-900 dark:text-slate-100">
                          {locale === 'km' ? row.nameKm : row.nameEn}
                        </td>
                        <td className="px-5 py-2.5 text-right font-mono font-medium">
                          {formatMoney(row.balanceUsd, 'USD')}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-50 dark:bg-slate-800/60 font-semibold">
                      <td colSpan={2} className="px-5 py-3 text-slate-900 dark:text-slate-100">
                        {messages.accountingPhaseC.totalLiabilities}
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-amber-700 dark:text-amber-400">
                        {formatMoney(balanceSheet.totalLiabilitiesUsd, 'USD')}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {messages.accountingPhaseC.equitySection}
                  </h3>
                </div>
                <table className="w-full text-xs text-left">
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {balanceSheet.equity.map((row) => (
                      <tr
                        key={row.accountCode}
                        className={
                          row.isSynthesized
                            ? 'bg-teal-50/40 dark:bg-teal-950/20'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }
                      >
                        <td className="px-5 py-2.5 font-mono text-slate-500 w-24">{row.accountCode}</td>
                        <td className="px-4 py-2.5 text-slate-900 dark:text-slate-100">
                          {locale === 'km' ? row.nameKm : row.nameEn}
                        </td>
                        <td className="px-5 py-2.5 text-right font-mono font-medium">
                          {formatMoney(row.balanceUsd, 'USD')}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-50/80 dark:bg-slate-800/40 font-semibold">
                      <td colSpan={2} className="px-5 py-3 text-slate-900 dark:text-slate-100">
                        {messages.accountingPhaseC.totalEquity}
                      </td>
                      <td className="px-5 py-3 text-right font-mono">
                        {formatMoney(balanceSheet.totalEquityUsd, 'USD')}
                      </td>
                    </tr>
                    <tr className="bg-slate-50 dark:bg-slate-800/60 font-bold text-sm">
                      <td colSpan={2} className="px-5 py-3.5 text-slate-900 dark:text-slate-100">
                        {messages.accountingPhaseC.totalLiabilitiesAndEquity}
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-teal-700 dark:text-teal-400">
                        {formatMoney(balanceSheet.totalLiabilitiesAndEquityUsd, 'USD')}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs tabular-nums">
            <span className="font-semibold text-slate-700 dark:text-slate-300">
              {messages.accountingPhaseC.trialBalanceCheck}
            </span>
            <div className="flex flex-wrap gap-6 font-mono">
              <span>
                {messages.accountingPhaseC.totalDebits}:{' '}
                <strong>{formatMoney(balanceSheet.totalDebitsUsd, 'USD')}</strong>
              </span>
              <span>
                {messages.accountingPhaseC.totalCredits}:{' '}
                <strong>{formatMoney(balanceSheet.totalCreditsUsd, 'USD')}</strong>
              </span>
              <span>
                Δ: <strong>{formatMoney(balanceSheet.trialBalanceVarianceUsd, 'USD')}</strong>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1C: Cash Flow Book */}
      {tab === 'cash-flow' && cashFlow && (
        <div className="space-y-5">
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {messages.accountingPhaseC.cashFlowTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {messages.accountingPhaseC.cashFlowSubtitle}
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-2 no-print shrink-0">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-500">
                  {locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From'}
                </span>
                <input
                  type="date"
                  value={fromDate || cashFlow.period.from}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-500">
                  {locale === 'km' ? 'ដល់ថ្ងៃ' : 'To'}
                </span>
                <input
                  type="date"
                  value={toDate || cashFlow.period.to}
                  onChange={(e) => setToDate(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{locale === 'km' ? 'បោះពុម្ព / PDF' : 'Print / PDF'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <p className="text-xs text-slate-500">{messages.accountingPhaseC.openingCashBank}</p>
              <p className="text-lg font-bold font-mono tabular-nums">
                {formatMoney(cashFlow.openingTotalUsd, 'USD')}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                1010: {formatMoney(cashFlow.openingCashUsd, 'USD')} · 1020:{' '}
                {formatMoney(cashFlow.openingBankUsd, 'USD')}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <p className="text-xs text-slate-500">{messages.accountingPhaseC.totalInflow}</p>
              <p className="text-lg font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {formatMoney(cashFlow.totalInflowUsd, 'USD')}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                {messages.accountingPhaseC.operatingCashNet}:{' '}
                {formatMoney(cashFlow.operatingNetUsd, 'USD')}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <p className="text-xs text-slate-500">{messages.accountingPhaseC.totalOutflow}</p>
              <p className="text-lg font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400">
                {formatMoney(cashFlow.totalOutflowUsd, 'USD')}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                {messages.accountingPhaseC.financingCashNet}:{' '}
                {formatMoney(cashFlow.financingNetUsd, 'USD')}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <p className="text-xs text-slate-500">{messages.accountingPhaseC.closingCashBank}</p>
              <p className="text-lg font-bold font-mono tabular-nums text-teal-700 dark:text-teal-400">
                {formatMoney(cashFlow.closingTotalUsd, 'USD')}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                1010: {formatMoney(cashFlow.closingCashUsd, 'USD')} · 1020:{' '}
                {formatMoney(cashFlow.closingBankUsd, 'USD')}
              </p>
            </div>
          </div>

          <div
            className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs tabular-nums ${
              cashFlow.reconciled
                ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                : 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {cashFlow.reconciled ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>
                {cashFlow.reconciled
                  ? messages.accountingPhaseC.reconciledOk
                  : messages.accountingPhaseC.reconciledWarn}
              </span>
            </div>
            <div className="font-mono">
              {formatMoney(cashFlow.openingTotalUsd, 'USD')} +{' '}
              {formatMoney(cashFlow.netCashChangeUsd, 'USD')} ={' '}
              {formatMoney(cashFlow.closingTotalUsd, 'USD')}
            </div>
          </div>

          {/* Separated 1030 COD Clearing Non-Cash Memo Box */}
          <div className="p-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/60 space-y-1.5 text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <span className="font-semibold text-amber-900 dark:text-amber-200">
                {messages.accountingPhaseC.codMemoTitle}
              </span>
              <span className="font-mono font-semibold text-amber-900 dark:text-amber-200 tabular-nums">
                {formatMoney(cashFlow.codClearingMemo.openingUsd, 'USD')} / +
                {formatMoney(cashFlow.codClearingMemo.addedUsd, 'USD')} / -
                {formatMoney(cashFlow.codClearingMemo.clearedUsd, 'USD')} /{' '}
                {formatMoney(cashFlow.codClearingMemo.closingUsd, 'USD')}
              </span>
            </div>
            <p className="text-amber-800 dark:text-amber-300">
              {locale === 'km' ? cashFlow.codClearingMemo.noteKm : cashFlow.codClearingMemo.noteEn}
            </p>
          </div>

          {/* Activity Summary */}
          {cashFlow.activitySummary.length > 0 && (
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-semibold">
                  {messages.accountingPhaseC.activityBreakdownTitle}
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-3">{messages.accountingPhaseC.colCategory}</th>
                      <th className="px-4 py-3">{messages.accountingPhaseC.colCounterAccounts}</th>
                      <th className="px-4 py-3 text-right">{messages.accountingPhaseC.colCashIn}</th>
                      <th className="px-4 py-3 text-right">{messages.accountingPhaseC.colCashOut}</th>
                      <th className="px-4 py-3 text-right">
                        {messages.accountingPhaseC.netCashChange}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {cashFlow.activitySummary.map((act) => (
                      <tr key={`${act.category}:${act.sourceType}`}>
                        <td className="px-4 py-2.5 font-mono text-[11px] font-semibold">
                          {act.category}
                        </td>
                        <td className="px-4 py-2.5">
                          {locale === 'km' ? act.labelKm : act.labelEn}{' '}
                          <span className="text-slate-400 font-mono">({act.txCount})</span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-emerald-700 dark:text-emerald-400">
                          {formatMoney(act.inflowUsd, 'USD')}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-amber-700 dark:text-amber-400">
                          {formatMoney(act.outflowUsd, 'USD')}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold">
                          {formatMoney(act.netCashUsd, 'USD')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Chronological Cash & Bank Movements */}
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold">{messages.accountingPhaseC.movementsTitle}</h3>
              <span className="text-xs text-slate-500 tabular-nums">
                {cashFlow.movements.length}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3 whitespace-nowrap">{messages.accountingPhaseC.colDate}</th>
                    <th className="px-4 py-3 whitespace-nowrap">{messages.accountingPhaseC.colEntry}</th>
                    <th className="px-4 py-3 whitespace-nowrap">{messages.accountingPhaseC.colAccount}</th>
                    <th className="px-4 py-3 whitespace-nowrap">{messages.accountingPhaseC.colCategory}</th>
                    <th className="px-4 py-3">{messages.accountingPhaseC.colCounterAccounts}</th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">
                      {messages.accountingPhaseC.colCashIn}
                    </th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">
                      {messages.accountingPhaseC.colCashOut}
                    </th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">
                      {messages.accountingPhaseC.colRunningBalance}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                  {cashFlow.movements.map((mv, idx) => (
                    <tr key={`${mv.entryId}:${mv.accountCode}:${idx}`}>
                      <td className="px-4 py-2.5 font-mono whitespace-nowrap">{mv.entryDate}</td>
                      <td className="px-4 py-2.5 font-mono font-semibold whitespace-nowrap">
                        {mv.entryNumber}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span className="font-mono font-semibold">{mv.accountCode}</span>{' '}
                        <span className="text-slate-500">
                          {locale === 'km' ? mv.accountNameKm : mv.accountNameEn}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">{mv.activityCategory}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {mv.description || mv.sourceType}
                        </div>
                        <div className="text-[11px] text-slate-500">{mv.counterAccounts}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-emerald-700 dark:text-emerald-400">
                        {mv.cashInUsd > 0 ? formatMoney(mv.cashInUsd, 'USD') : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-amber-700 dark:text-amber-400">
                        {mv.cashOutUsd > 0 ? formatMoney(mv.cashOutUsd, 'USD') : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold">
                        {formatMoney(mv.runningBalanceUsd, 'USD')}
                      </td>
                    </tr>
                  ))}
                  {cashFlow.movements.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        {messages.accountingPhaseC.noMovements}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Journal Entries */}
      {tab === 'journals' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            >
              <option value="">{locale === 'km' ? 'គ្រប់ប្រភេទប្រតិបត្តិការ' : 'All Source Types'}</option>
              {[
                'SALE',
                'SALES_RETURN',
                'SALE_VOID',
                'PURCHASE_RECEIPT',
                'PURCHASE_RETURN',
                'SHIPPING_COST',
                'ADDITIONAL_CHARGE',
                'COST_ADJUSTMENT',
                'STOCK_ADJUSTMENT',
                'DAMAGED_LOST',
                'LOST_RECOVERY',
                'EXPENSE',
                'PAYMENT',
                'PAYMENT_REVERSAL',
                'MANUAL_ADJUSTMENT',
              ].map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            {canManage && (
              <button
                type="button"
                onClick={() => setShowManual((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{locale === 'km' ? 'កត់ត្រាទិនានុប្បវត្តិដោយដៃ' : 'Manual Journal Entry'}</span>
              </button>
            )}
          </div>

          {showManual && canManage && (
            <form
              onSubmit={(e) => void handleCreateManualEntry(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="date"
                  value={jeDate}
                  onChange={(e) => setJeDate(e.target.value)}
                  required
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <input
                  value={jeRef}
                  onChange={(e) => setJeRef(e.target.value)}
                  placeholder={locale === 'km' ? 'លេខយោង' : 'Ref #'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
                <input
                  value={jeDesc}
                  onChange={(e) => setJeDesc(e.target.value)}
                  required
                  placeholder={locale === 'km' ? 'ការពិពណ៌នា' : 'Description'}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>

              <div className="space-y-2">
                {jeLines.map((l, idx) => (
                  <div key={idx} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <select
                      value={l.accountCode}
                      onChange={(e) =>
                        setJeLines((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, accountCode: e.target.value } : row)),
                        )
                      }
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      {accounts.map((a) => (
                        <option key={a.code} value={a.code}>
                          {a.code} — {locale === 'km' ? a.nameKm : a.nameEn}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={l.debitUsd}
                      onChange={(e) =>
                        setJeLines((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, debitUsd: e.target.value } : row)),
                        )
                      }
                      placeholder={locale === 'km' ? 'ឥណពន្ធ (ដុល្លារ)' : 'Debit USD'}
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                    />
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={l.creditUsd}
                      onChange={(e) =>
                        setJeLines((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, creditUsd: e.target.value } : row)),
                        )
                      }
                      placeholder={locale === 'km' ? 'ឥណទាន (ដុល្លារ)' : 'Credit USD'}
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                    />
                    <input
                      value={l.memo}
                      onChange={(e) =>
                        setJeLines((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, memo: e.target.value } : row)),
                        )
                      }
                      placeholder={locale === 'km' ? 'កំណត់ចំណាំ' : 'Memo'}
                      className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                  </div>
                ))}
              </div>
              <div className="flex justify-between">
                <button
                  type="button"
                  onClick={() =>
                    setJeLines((prev) => [...prev, { accountCode: '1010', debitUsd: '', creditUsd: '', memo: '' }])
                  }
                  className="px-3 py-1.5 rounded bg-slate-100 dark:bg-slate-800 text-xs cursor-pointer"
                >
                  {locale === 'km' ? '+ បន្ថែមជួរ' : '+ Add Line'}
                </button>
                <button type="submit" className="px-4 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer">
                  {locale === 'km' ? 'បង្ហោះកំណត់ត្រាតុល្យភាព' : 'Post Balanced Entry'}
                </button>
              </div>
            </form>
          )}

          <div className="space-y-3">
            {entries.map((je) => (
              <div key={je.id} className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-5 py-3 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100">{je.entry_number}</span>
                    <span className="mx-2 text-slate-400">·</span>
                    <span className="font-medium text-teal-700 dark:text-teal-400">{je.source_type}</span>
                    <span className="mx-2 text-slate-400">·</span>
                    <span>{je.entry_date}</span>
                    <span className="mx-2 text-slate-400">·</span>
                    <span className="text-slate-600 dark:text-slate-300">{je.description}</span>
                  </div>
                  <div className="font-mono tabular-nums text-[11px] text-emerald-700 dark:text-emerald-400">
                    {locale === 'km' ? 'ឥណពន្ធ' : 'DR'} {formatMoney(Number(je.total_debit_usd), 'USD')} ={' '}
                    {locale === 'km' ? 'ឥណទាន' : 'CR'} {formatMoney(Number(je.total_credit_usd), 'USD')} ·{' '}
                    {locale === 'km' ? 'អត្រា' : 'FX'} {Number(je.fx_rate_snapshot)}
                  </div>
                </div>
                <table className="w-full text-xs text-left">
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {(je.journal_lines ?? []).map((ln) => (
                      <tr key={ln.id}>
                        <td className="px-5 py-2 font-mono w-24">{ln.account_code}</td>
                        <td className="px-5 py-2">
                          {locale === 'km' ? ln.ledger_accounts?.name_km : ln.ledger_accounts?.name_en}
                          {ln.memo ? <span className="text-slate-400"> — {ln.memo}</span> : null}
                        </td>
                        <td className="px-5 py-2 text-right w-32 tabular-nums">
                          {Number(ln.debit_usd) > 0 ? formatMoney(Number(ln.debit_usd), 'USD') : '—'}
                        </td>
                        <td className="px-5 py-2 text-right w-32 tabular-nums">
                          {Number(ln.credit_usd) > 0 ? formatMoney(Number(ln.credit_usd), 'USD') : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {entries.length === 0 && (
              <div className="p-8 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
                {locale === 'km'
                  ? 'មិនទាន់មានទិន្នន័យទិនានុប្បវត្តិទេ។ ចុច "ធ្វើសមកាលកម្មបញ្ជីគណនេយ្យ" ដើម្បីបង្ហោះប្រតិបត្តិការ។'
                  : 'No journal entries yet. Click "Sync Financial Postings" to post existing operations.'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Chart of Accounts */}
      {tab === 'accounts' && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">{locale === 'km' ? 'កូដ' : 'Code'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ឈ្មោះគណនី' : 'Account Name'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ទិសដៅធម្មតា' : 'Normal'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'ឥណពន្ធសរុប' : 'Total Debit'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'ឥណទានសរុប' : 'Total Credit'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'សមតុល្យ (ដុល្លារ)' : 'Balance (USD)'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-3 font-mono font-semibold">{a.code}</td>
                  <td className="px-4 py-3">{locale === 'km' ? a.nameKm : a.nameEn}</td>
                  <td className="px-4 py-3">{a.accountType}</td>
                  <td className="px-4 py-3">{a.normalBalance}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatMoney(a.totalDebitUsd, 'USD')}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatMoney(a.totalCreditUsd, 'USD')}</td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums">{formatMoney(a.balanceUsd, 'USD')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 4: Financial Periods */}
      {tab === 'periods' && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">{locale === 'km' ? 'គ្រាគណនេយ្យ' : 'Period'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ចន្លោះកាលបរិច្ឆេទ' : 'Date Range'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Action'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {periods.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-3 font-mono font-semibold">{p.periodCode}</td>
                  <td className="px-4 py-3">{p.startDate} → {p.endDate}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`font-semibold ${
                        p.status === 'OPEN'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {p.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => requestTogglePeriod(p)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-medium cursor-pointer"
                      >
                        {p.status === 'OPEN' ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        <span>
                          {p.status === 'OPEN'
                            ? locale === 'km'
                              ? 'បិទគ្រា'
                              : 'Close Period'
                            : locale === 'km'
                              ? 'បើកឡើងវិញ'
                              : 'Reopen'}
                        </span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 5: Books Integrity (9 Checks) */}
      {tab === 'integrity' && booksIntegrity && (
        <div className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {messages.booksIntegrity.title}
              </h2>
              <p className="text-xs text-slate-500">{messages.booksIntegrity.subtitle}</p>
            </div>
            <span
              className={`px-3 py-1 rounded-lg text-xs font-semibold shrink-0 self-start sm:self-center ${
                booksIntegrity.healthy
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                  : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900'
              }`}
            >
              {booksIntegrity.healthy ? messages.booksIntegrity.healthyBadge : messages.booksIntegrity.reviewBadge}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <p className="text-slate-500">{messages.booksIntegrity.summaryPassLabel}</p>
              <p className="text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {booksIntegrity.passCount} / {booksIntegrity.checks.length}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <p className="text-slate-500">{messages.booksIntegrity.summaryWarnLabel}</p>
              <p className="text-xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                {booksIntegrity.warnCount}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <p className="text-slate-500">{messages.booksIntegrity.summaryFailLabel}</p>
              <p
                className={`text-xl font-bold font-mono tabular-nums ${
                  booksIntegrity.failCount > 0
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {booksIntegrity.failCount}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <p className="text-slate-500">{messages.booksIntegrity.pendingSyncBanner}</p>
              <div className="flex items-center justify-between gap-2">
                <p
                  className={`text-xl font-bold font-mono tabular-nums ${
                    booksIntegrity.pendingSync.totalPendingCount > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {booksIntegrity.pendingSync.totalPendingCount}
                </p>
                {booksIntegrity.pendingSync.totalPendingCount > 0 && (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={() => void handleSyncPostings()}
                    className="px-2.5 py-1 rounded bg-teal-700 text-white text-[11px] font-medium cursor-pointer"
                  >
                    {messages.booksIntegrity.syncNowBtn}
                  </button>
                )}
              </div>
              {Object.keys(booksIntegrity.pendingSync.bySourceType).length > 0 ? (
                <p className="text-[11px] text-slate-500 font-mono truncate">
                  {Object.entries(booksIntegrity.pendingSync.bySourceType)
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(' · ')}
                </p>
              ) : (
                <p className="text-[11px] text-slate-500">{messages.booksIntegrity.pendingSyncEmpty}</p>
              )}
            </div>
          </div>

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{messages.booksIntegrity.colCheck}</th>
                  <th className="px-4 py-3 text-right">{messages.booksIntegrity.colExpected}</th>
                  <th className="px-4 py-3 text-right">{messages.booksIntegrity.colActual}</th>
                  <th className="px-4 py-3 text-right">{messages.booksIntegrity.colVariance}</th>
                  <th className="px-4 py-3 text-right">{messages.booksIntegrity.colStatus}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {booksIntegrity.checks.map((chk) => (
                  <tr key={chk.key}>
                    <td className="px-4 py-3 align-top">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {locale === 'km' ? chk.titleKm : chk.titleEn}
                      </div>
                      {(locale === 'km' ? chk.noteKm : chk.noteEn) && (
                        <div className="mt-1 text-[11px] text-slate-500">
                          {locale === 'km' ? chk.noteKm : chk.noteEn}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right align-top tabular-nums">
                      <div className="font-mono font-semibold">{formatMoney(chk.expectedUsd, 'USD')}</div>
                      <div className="text-[11px] text-slate-500">
                        {locale === 'km' ? chk.expectedLabelKm : chk.expectedLabelEn}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right align-top tabular-nums">
                      <div className="font-mono font-semibold">{formatMoney(chk.actualUsd, 'USD')}</div>
                      <div className="text-[11px] text-slate-500">
                        {locale === 'km' ? chk.actualLabelKm : chk.actualLabelEn}
                      </div>
                    </td>
                    <td
                      className={`px-4 py-3 text-right align-top font-mono font-semibold tabular-nums ${
                        chk.status === 'FAIL'
                          ? 'text-red-600 dark:text-red-400'
                          : chk.status === 'WARN'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {formatMoney(chk.varianceUsd, 'USD')}
                    </td>
                    <td className="px-4 py-3 text-right align-top">
                      <span
                        className={`inline-block px-2 py-0.5 rounded font-semibold text-[11px] ${
                          chk.status === 'PASS'
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                            : chk.status === 'WARN'
                              ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
                              : 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {chk.status === 'PASS'
                          ? messages.booksIntegrity.statusPass
                          : chk.status === 'WARN'
                            ? messages.booksIntegrity.statusWarn
                            : messages.booksIntegrity.statusFail}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex flex-wrap gap-6 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
            <div>
              <span className="text-slate-500">{messages.booksIntegrity.walkInCodNoteLabel}: </span>
              <span className="font-mono font-semibold">
                {formatMoney(booksIntegrity.context.walkInOpenCodUsd, 'USD')}
              </span>
            </div>
            <div>
              <span className="text-slate-500">{messages.booksIntegrity.damagedLostContextLabel}: </span>
              <span className="font-mono font-semibold">
                {formatMoney(booksIntegrity.context.inventoryDamagedUsd, 'USD')} /{' '}
                {formatMoney(booksIntegrity.context.inventoryLostUsd, 'USD')}
              </span>
            </div>
          </div>
        </div>
      )}

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
