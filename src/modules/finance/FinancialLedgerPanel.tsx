import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Calendar,
  CheckCircle2,
  Lock,
  Plus,
  RefreshCw,
  TrendingUp,
  Unlock,
} from 'lucide-react';
import { ActionConfirmDialog, type ConfirmActionSpec } from '@/src/components/common/ActionConfirmDialog';
import { Phase6SchemaNotice, usePhase6SchemaReady } from '@/src/components/common/Phase6SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { FinancialPeriodRecord, LedgerAccountRecord } from '@/src/types/domain';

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

type LedgerTab = 'pnl' | 'journals' | 'accounts' | 'periods';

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
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [entries, setEntries] = useState<JournalEntryRow[]>([]);
  const [sourceFilter, setSourceFilter] = useState('');
  const [accounts, setAccounts] = useState<AccountWithBalance[]>([]);
  const [periods, setPeriods] = useState<FinancialPeriodRecord[]>([]);

  // Manual Journal Entry modal
  const [showManual, setShowManual] = useState(false);
  const [jeDate, setJeDate] = useState(new Date().toISOString().slice(0, 10));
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

  const loadAll = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const pnlQs = new URLSearchParams();
      if (fromDate) pnlQs.set('from', fromDate);
      if (toDate) pnlQs.set('to', toDate);
      const entryQs = sourceFilter ? `?sourceType=${encodeURIComponent(sourceFilter)}` : '';

      const [pnlRes, jeRes, acctRes, perRes] = await Promise.all([
        apiFetch<{ ok: true; summary: ProfitLossSummaryResponse }>(
          `/api/finance/profit-loss${pnlQs.toString() ? `?${pnlQs.toString()}` : ''}`,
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
      ]);

      setPnl(pnlRes.summary);
      setEntries(jeRes.entries);
      setAccounts(acctRes.accounts);
      setPeriods(perRes.periods);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, fromDate, locale, messages.errors.INTERNAL_ERROR, sourceFilter, toDate]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncPostings()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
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

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        {(
          [
            { id: 'pnl', label: locale === 'km' ? 'ប្រាក់ចំណេញ និងថ្លៃដើម' : 'Profit & Loss / COGS', icon: TrendingUp },
            { id: 'journals', label: locale === 'km' ? 'បញ្ជីទិនានុប្បវត្តិ' : 'Journal Entries', icon: BookOpen },
            { id: 'accounts', label: locale === 'km' ? 'តារាងគណនី' : 'Chart of Accounts', icon: BookOpen },
            { id: 'periods', label: locale === 'km' ? 'គ្រាគណនេយ្យ' : 'Financial Periods', icon: Calendar },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer ${
                tab === t.id
                  ? 'bg-teal-700 text-white'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: Profit & Loss */}
      {tab === 'pnl' && pnl && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-end gap-3 p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <label className="space-y-1">
              <span className="block text-xs font-medium">{locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From'}</span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-medium">{locale === 'km' ? 'ដល់ថ្ងៃ' : 'To'}</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            {(fromDate || toDate) && (
              <button
                type="button"
                onClick={() => {
                  setFromDate('');
                  setToDate('');
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                {locale === 'km' ? 'សម្អាតតម្រង' : 'Clear'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">{locale === 'km' ? 'ចំណូលសុទ្ធ' : 'Net Revenue'}</p>
              <p className="mt-1 text-xl font-bold tabular-nums">{formatMoney(pnl.netRevenueUsd, 'USD')}</p>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {locale === 'km' ? 'លក់ជាប្រាក់រៀល៖' : 'KHR Sales:'} {formatMoney(pnl.grossSalesKhr, 'KHR')}
              </p>
            </div>
            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">{locale === 'km' ? 'ថ្លៃដើមទំនិញលក់' : 'Total COGS'}</p>
              <p className="mt-1 text-xl font-bold tabular-nums">{formatMoney(pnl.totalCogsUsd, 'USD')}</p>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {locale === 'km' ? 'ប្រវត្តិ៖' : 'Hist:'} {formatMoney(pnl.historicalCogsUsd, 'USD')} ·{' '}
                {locale === 'km' ? 'កែតម្រូវថ្លៃ៖' : 'Cost Adj:'} {formatMoney(pnl.soldCogsAdjustmentUsd, 'USD')}
              </p>
            </div>
            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">{locale === 'km' ? 'ប្រាក់ចំណេញដុល' : 'Gross Profit'}</p>
              <p className="mt-1 text-xl font-bold text-teal-700 dark:text-teal-400 tabular-nums">
                {formatMoney(pnl.grossProfitUsd, 'USD')}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {locale === 'km' ? 'អត្រាចំណេញ៖' : 'Margin:'} {pnl.grossMarginPct}%
              </p>
            </div>
            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">{locale === 'km' ? 'ប្រាក់ចំណេញសុទ្ធ' : 'Net Profit (P&L)'}</p>
              <p
                className={`mt-1 text-xl font-bold tabular-nums ${
                  pnl.netProfitUsd >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                }`}
              >
                {formatMoney(pnl.netProfitUsd, 'USD')}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                {locale === 'km' ? 'ចំណាយ៖' : 'Expenses:'} {formatMoney(pnl.totalExpensesUsd, 'USD')}
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <table className="w-full text-xs text-left">
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                <tr>
                  <td className="px-5 py-3 font-medium">
                    {locale === 'km' ? 'ការលក់សរុប (រក្សាទុកតម្លៃប្រវត្តិ)' : 'Gross Sales (Historical Snapshots Preserved)'}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">{formatMoney(pnl.grossSalesUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ដក៖ ការប្រគល់ទំនិញលក់ត្រឡប់ និងការបន្ថយថ្លៃ' : 'Less: Sales Returns & Allowances'}
                  </td>
                  <td className="px-5 py-3 text-right text-red-600 tabular-nums">-{formatMoney(pnl.salesReturnsUsd, 'USD')}</td>
                </tr>
                <tr className="bg-slate-50/70 dark:bg-slate-800/40 font-semibold">
                  <td className="px-5 py-3">{locale === 'km' ? 'ចំណូលលក់សុទ្ធ' : 'Net Sales Revenue'}</td>
                  <td className="px-5 py-3 text-right tabular-nums">{formatMoney(pnl.netRevenueUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ថ្លៃដើមទំនិញលក់តាមប្រវត្តិ' : 'Historical Sales COGS (at Sale WAC Snapshot)'}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">{formatMoney(pnl.historicalCogsUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ការកែតម្រូវថ្លៃដើមក្រោយទទួល (ចំណែកទំនិញលក់រួច)' : 'Post-Receipt Cost Adjustments (Already-Sold Portion)'}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">{formatMoney(pnl.soldCogsAdjustmentUsd, 'USD')}</td>
                </tr>
                <tr className="bg-slate-50/70 dark:bg-slate-800/40 font-semibold">
                  <td className="px-5 py-3">{locale === 'km' ? 'ប្រាក់ចំណេញដុល' : 'Gross Profit'}</td>
                  <td className="px-5 py-3 text-right text-teal-700 dark:text-teal-400 tabular-nums">{formatMoney(pnl.grossProfitUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ចំណាយប្រតិបត្តិការដែលបានអនុម័ត' : 'Approved Operating Expenses'}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">{formatMoney(pnl.operatingExpensesUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ការបាត់បង់ ខូចខាត និងខ្វះស្តុក' : 'Inventory Shortage, Damaged & Lost Write-Offs'}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">{formatMoney(pnl.inventoryLossExpenseUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                    {locale === 'km' ? 'ចំណាយដឹកជញ្ជូនក្រៅស្តុក' : 'Non-Inventory Shipping Expenses'}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">{formatMoney(pnl.shippingExpenseUsd, 'USD')}</td>
                </tr>
                <tr className="bg-slate-50 dark:bg-slate-800/60 font-bold text-sm">
                  <td className="px-5 py-3.5">{locale === 'km' ? 'ប្រាក់ចំណេញ / (ខាត) សុទ្ធ' : 'Net Profit / (Loss)'}</td>
                  <td className="px-5 py-3.5 text-right tabular-nums">{formatMoney(pnl.netProfitUsd, 'USD')}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-500">
                    {locale === 'km'
                      ? 'ផលប៉ះពាល់កែតម្រូវថ្លៃដើមលើស្តុកនៅសល់ (កត់ក្នុងទ្រព្យសកម្ម មិនបញ្ចូលក្នុងចំណាយលក់)'
                      : 'Remaining Inventory Cost Adjustment Impact (Capitalized in Asset, Excluded from P&L COGS)'}
                  </td>
                  <td className="px-5 py-3 text-right text-slate-700 dark:text-slate-300 tabular-nums">
                    {formatMoney(pnl.remainingInventoryAdjustmentUsd, 'USD')}
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-500">
                    {locale === 'km' ? 'តម្លៃស្តុកទំនិញអាចលក់បានបច្ចុប្បន្ន' : 'Current WH-MAIN Available Inventory Valuation'}
                  </td>
                  <td className="px-5 py-3 text-right font-semibold tabular-nums">
                    {formatMoney(pnl.currentInventoryValuationUsd, 'USD')}
                  </td>
                </tr>
              </tbody>
            </table>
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

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
