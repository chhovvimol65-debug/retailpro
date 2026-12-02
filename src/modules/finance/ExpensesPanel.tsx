import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Plus,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { Phase6SchemaNotice, usePhase6SchemaReady } from '@/src/components/common/Phase6SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  CurrencyCode,
  ExpenseCategoryRecord,
  ExpenseRecord,
} from '@/src/types/domain';

export function ExpensesPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission, profile } = useAuth();
  const schemaReady = usePhase6SchemaReady();

  const [subTab, setSubTab] = useState<'list' | 'categories'>('list');
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [categories, setCategories] = useState<ExpenseCategoryRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [titleKm, setTitleKm] = useState('');
  const [expenseDate, setExpenseDate] = useState(new Date().toISOString().slice(0, 10));
  const [vendorName, setVendorName] = useState('');
  const [currencyCode, setCurrencyCode] = useState<CurrencyCode>('USD');
  const [amountOriginal, setAmountOriginal] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [notes, setNotes] = useState('');

  // Reject modal
  const [rejectTarget, setRejectTarget] = useState<ExpenseRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // New Category state
  const [catCode, setCatCode] = useState('');
  const [catNameEn, setCatNameEn] = useState('');
  const [catNameKm, setCatNameKm] = useState('');
  const [catAccount, setCatAccount] = useState('6190');

  const canCreate = hasPermission('expenses.create');
  const canApprove = hasPermission('expenses.approve');
  const canCreateCat = hasPermission('settings.manage') || hasPermission('expenses.approve');
  const isAdmin = profile?.roleKey === 'admin';

  const loadData = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
      const [expRes, catRes] = await Promise.all([
        apiFetch<{ ok: true; expenses: ExpenseRecord[] }>(`/api/expenses${qs}`, {
          accessToken,
          locale,
        }),
        apiFetch<{ ok: true; categories: ExpenseCategoryRecord[] }>('/api/expense-categories', {
          accessToken,
          locale,
        }),
      ]);
      setExpenses(expRes.expenses);
      setCategories(catRes.categories);
      if (!categoryId && catRes.categories[0]) {
        setCategoryId(catRes.categories[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, categoryId, locale, messages.errors.INTERNAL_ERROR, statusFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: true; autoApproved?: boolean }>('/api/expenses', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          categoryId,
          titleEn: titleEn.trim(),
          titleKm: titleKm.trim(),
          expenseDate,
          vendorName: vendorName.trim(),
          currencyCode,
          amountOriginal: Number(amountOriginal),
          evidenceUrl: evidenceUrl.trim(),
          notes: notes.trim(),
          submitImmediately: true,
        },
      });
      setTitleEn('');
      setTitleKm('');
      setVendorName('');
      setAmountOriginal('');
      setEvidenceUrl('');
      setNotes('');
      setShowCreate(false);
      setNotice(
        res.autoApproved
          ? locale === 'km'
            ? 'បានបង្កើត និងអនុម័តចំណាយដោយស្វ័យប្រវត្តិ (Admin Auto-Approved — អាចទូទាត់បានភ្លាម)'
            : 'Expense auto-approved and posted (ready for payment).'
          : locale === 'km'
            ? 'បានដាក់ស្នើចំណាយរង់ចាំការអនុម័ត (បំបែកពីការទូទាត់)'
            : 'Expense submitted for approval (approval separated from payment)',
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const handleApprove = async (exp: ExpenseRecord) => {
    if (!accessToken) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/expenses/${exp.id}/approve`, {
        method: 'POST',
        accessToken,
        locale,
        body: {},
      });
      setNotice(
        locale === 'km'
          ? `បានអនុម័តចំណាយ ${exp.expenseNumber} រួចរាល់ (Approved but Unpaid)`
          : `Expense ${exp.expenseNumber} approved (ready for payment)`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!accessToken || !rejectTarget || !rejectReason.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch(`/api/expenses/${rejectTarget.id}/reject`, {
        method: 'POST',
        accessToken,
        locale,
        body: { reason: rejectReason.trim() },
      });
      setRejectTarget(null);
      setRejectReason('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/expense-categories', {
        method: 'POST',
        accessToken,
        locale,
        body: {
          code: catCode.trim().toUpperCase(),
          nameEn: catNameEn.trim(),
          nameKm: catNameKm.trim(),
          ledgerAccountCode: catAccount,
          isActive: true,
        },
      });
      setCatCode('');
      setCatNameEn('');
      setCatNameKm('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase6.expensesTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
            {messages.phase6.expensesSubtitle}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
          {canCreate && (
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{messages.phase6.newExpense}</span>
            </button>
          )}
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

      {/* Create Expense Form */}
      {showCreate && canCreate && (
        <form
          onSubmit={(e) => void handleCreateExpense(e)}
          className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
        >
          <h2 className="text-sm font-semibold">{messages.phase6.newExpense}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'ប្រភេទចំណាយ' : 'Category'}</span>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {locale === 'km' ? c.nameKm : c.nameEn}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">Title (EN)</span>
              <input
                value={titleEn}
                onChange={(e) => setTitleEn(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">ចំណងជើង (KM)</span>
              <input
                value={titleKm}
                onChange={(e) => setTitleKm(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'កាលបរិច្ឆេទ' : 'Expense Date'}</span>
              <input
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'រូបិយប័ណ្ណ' : 'Currency'}</span>
              <select
                value={currencyCode}
                onChange={(e) => setCurrencyCode(e.target.value as CurrencyCode)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="USD">USD</option>
                <option value="KHR">KHR</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'ចំនួនទឹកប្រាក់' : 'Amount'}</span>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={amountOriginal}
                onChange={(e) => setAmountOriginal(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'អ្នកទទួល / ក្រុមហ៊ុន' : 'Vendor / Payee'}</span>
              <input
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1 sm:col-span-2">
              <span className="text-xs font-medium">{locale === 'km' ? 'តំណឯកសារភស្តុតាង / វិក្កយបត្រ' : 'Evidence / Receipt Reference'}</span>
              <input
                value={evidenceUrl}
                onChange={(e) => setEvidenceUrl(e.target.value)}
                placeholder="Receipt # or attachment reference"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
            >
              {messages.phase3.submit}
            </button>
          </div>
        </form>
      )}

      {/* Tabs */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setSubTab('list')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
              subTab === 'list' ? 'bg-teal-700 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700'
            }`}
          >
            {locale === 'km' ? 'បញ្ជីចំណាយ' : 'Expense Claims'}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('categories')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
              subTab === 'categories' ? 'bg-teal-700 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700'
            }`}
          >
            {locale === 'km' ? 'ប្រភេទចំណាយ' : 'Expense Categories'}
          </button>
        </div>

        {subTab === 'list' && (
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          >
            <option value="">{locale === 'km' ? 'គ្រប់ស្ថានភាព' : 'All Statuses'}</option>
            <option value="SUBMITTED">SUBMITTED</option>
            <option value="APPROVED">APPROVED (Unpaid)</option>
            <option value="PARTIAL_PAID">PARTIAL_PAID</option>
            <option value="PAID">PAID</option>
            <option value="REJECTED">REJECTED</option>
          </select>
        )}
      </div>

      {subTab === 'list' ? (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3"># / Date</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ប្រភេទ & ចំណងជើង' : 'Category & Description'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'ចំនួនដើម' : 'Original'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'USD' : 'Amount USD'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'នៅសល់ត្រូវបង់' : 'Unpaid USD'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'ការអនុម័ត' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {expenses.map((exp) => {
                const isOwn = profile?.id === exp.requestedBy;
                return (
                  <tr key={exp.id}>
                    <td className="px-4 py-3 font-mono">
                      <span className="font-semibold">{exp.expenseNumber}</span>
                      <div className="text-[11px] text-slate-500">{exp.expenseDate}</div>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900 dark:text-slate-100">
                        {locale === 'km' ? exp.titleKm : exp.titleEn}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {locale === 'km' ? exp.categoryNameKm : exp.categoryNameEn}
                        {exp.vendorName ? ` · ${exp.vendorName}` : ''}
                        {exp.evidenceUrl ? ` · Ref: ${exp.evidenceUrl}` : ''}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {formatMoney(exp.amountOriginal, exp.currencyCode)}
                    </td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums">
                      {formatMoney(exp.amountUsd, 'USD')}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                      {formatMoney(exp.outstandingUsd, 'USD')}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`text-[11px] font-semibold ${
                          exp.status === 'PAID'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : exp.status === 'APPROVED' || exp.status === 'PARTIAL_PAID'
                              ? 'text-teal-700 dark:text-teal-400'
                              : exp.status === 'REJECTED'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {exp.status}
                      </span>
                      {exp.rejectionReason && (
                        <p className="text-[11px] text-red-500">{exp.rejectionReason}</p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {canApprove && (exp.status === 'DRAFT' || exp.status === 'SUBMITTED') && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={submitting || (isOwn && !isAdmin)}
                            title={isOwn && !isAdmin ? messages.errors.SELF_APPROVAL_FORBIDDEN : undefined}
                            onClick={() => void handleApprove(exp)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 text-white text-[11px] font-medium cursor-pointer"
                          >
                            <ShieldCheck className="w-3 h-3" />
                            <span>{messages.phase3.approve}</span>
                          </button>
                          <button
                            type="button"
                            disabled={submitting || (isOwn && !isAdmin)}
                            onClick={() => {
                              setRejectTarget(exp);
                              setRejectReason('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 disabled:opacity-40 text-[11px] font-medium cursor-pointer"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>{messages.phase3.reject}</span>
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {expenses.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    {locale === 'km' ? 'មិនមានទិន្នន័យចំណាយទេ។' : 'No expenses recorded yet.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-5">
          {canCreateCat && (
            <form
              onSubmit={(e) => void handleCreateCategory(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-5 gap-3 items-end"
            >
              <label className="block space-y-1">
                <span className="text-xs font-medium">Code</span>
                <input
                  value={catCode}
                  onChange={(e) => setCatCode(e.target.value)}
                  required
                  placeholder="TRAVEL"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">Name (EN)</span>
                <input
                  value={catNameEn}
                  onChange={(e) => setCatNameEn(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">Name (KM)</span>
                <input
                  value={catNameKm}
                  onChange={(e) => setCatNameKm(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">Ledger Acct</span>
                <input
                  value={catAccount}
                  onChange={(e) => setCatAccount(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                />
              </label>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
              >
                {messages.controls.create}
              </button>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Code</th>
                  <th className="px-4 py-3">Name (EN / KM)</th>
                  <th className="px-4 py-3">Ledger Account</th>
                  <th className="px-4 py-3">Description</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {categories.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{c.code}</td>
                    <td className="px-4 py-3">{c.nameEn} · {c.nameKm}</td>
                    <td className="px-4 py-3 font-mono">{c.ledgerAccountCode}</td>
                    <td className="px-4 py-3 text-slate-500">{c.description ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <h3 className="text-base font-semibold">
              {locale === 'km' ? 'បដិសេធសំណើចំណាយ' : 'Reject Expense Request'} ({rejectTarget.expenseNumber})
            </h3>
            <textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              rows={3}
              placeholder={locale === 'km' ? 'បញ្ចូលមូលហេតុបដិសេធ...' : 'Rejection reason...'}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                {messages.controls.cancel}
              </button>
              <button
                type="button"
                disabled={submitting || rejectReason.trim().length < 2}
                onClick={() => void handleReject()}
                className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-medium cursor-pointer"
              >
                {messages.phase3.reject}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
