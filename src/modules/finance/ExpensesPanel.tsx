import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  ActionConfirmDialog,
  type ConfirmActionSpec,
} from '@/src/components/common/ActionConfirmDialog';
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
  const [expenseSearch, setExpenseSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const EXPENSE_PRESETS = [
    { en: 'Shop Utilities (Water & Electric)', km: 'ថ្លៃទឹក និងភ្លើងប្រចាំខែ' },
    { en: 'Shop Rent', km: 'ថ្លៃជួលទីតាំងហាង' },
    { en: 'Packaging & Supplies', km: 'សម្ភារៈវេចខ្ចប់ និងថង់' },
    { en: 'Delivery & Fuel', km: 'ថ្លៃដឹកជញ្ជូន និងសាំង' },
    { en: 'Staff Meal & Allowance', km: 'អាហារ និងប្រាក់ឧបត្ថម្ភបុគ្គលិក' },
  ];

  const todayPp = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

  const [showCreate, setShowCreate] = useState(false);
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [titleKm, setTitleKm] = useState('');
  const [expenseDate, setExpenseDate] = useState(todayPp);
  const [vendorName, setVendorName] = useState('');
  const [currencyCode, setCurrencyCode] = useState<CurrencyCode>('USD');
  const [amountOriginal, setAmountOriginal] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [notes, setNotes] = useState('');

  // Create / Edit Category state
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [catCode, setCatCode] = useState('');
  const [catNameEn, setCatNameEn] = useState('');
  const [catNameKm, setCatNameKm] = useState('');
  const [catAccount, setCatAccount] = useState('6190');

  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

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

  const expenseStats = useMemo(() => {
    let unpaidApprovedUsd = 0;
    let unpaidApprovedCount = 0;
    let pendingApprovalCount = 0;
    let paidUsd = 0;

    for (const exp of expenses) {
      if ((exp.status === 'APPROVED' || exp.status === 'PARTIAL_PAID') && exp.outstandingUsd > 0.001) {
        unpaidApprovedUsd += Number(exp.outstandingUsd) || 0;
        unpaidApprovedCount += 1;
      }
      if (exp.status === 'DRAFT' || exp.status === 'SUBMITTED') {
        pendingApprovalCount += 1;
      }
      if (exp.status === 'PAID') {
        paidUsd += Number(exp.amountUsd) || 0;
      }
    }

    return {
      unpaidApprovedUsd: Math.round(unpaidApprovedUsd * 100) / 100,
      unpaidApprovedCount,
      pendingApprovalCount,
      paidUsd: Math.round(paidUsd * 100) / 100,
    };
  }, [expenses]);

  const filteredExpenses = useMemo(() => {
    const q = expenseSearch.trim().toLowerCase();
    if (!q) return expenses;
    return expenses.filter(
      (exp) =>
        exp.expenseNumber.toLowerCase().includes(q) ||
        exp.titleEn.toLowerCase().includes(q) ||
        exp.titleKm.toLowerCase().includes(q) ||
        (exp.vendorName ?? '').toLowerCase().includes(q) ||
        (exp.categoryNameEn ?? '').toLowerCase().includes(q) ||
        (exp.categoryNameKm ?? '').toLowerCase().includes(q),
    );
  }, [expenseSearch, expenses]);

  const resetExpenseForm = () => {
    setEditingExpenseId(null);
    setTitleEn('');
    setTitleKm('');
    setVendorName('');
    setAmountOriginal('');
    setEvidenceUrl('');
    setNotes('');
    setExpenseDate(todayPp());
    setCurrencyCode('USD');
  };

  const openEditExpense = (exp: ExpenseRecord) => {
    setEditingExpenseId(exp.id);
    setCategoryId(exp.categoryId);
    setTitleEn(exp.titleEn);
    setTitleKm(exp.titleKm);
    setExpenseDate(exp.expenseDate);
    setVendorName(exp.vendorName ?? '');
    setCurrencyCode(exp.currencyCode);
    setAmountOriginal(String(exp.amountOriginal));
    setEvidenceUrl(exp.evidenceUrl ?? '');
    setNotes(exp.notes ?? '');
    setShowCreate(true);
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      if (editingExpenseId) {
        await apiFetch(`/api/expenses/${editingExpenseId}`, {
          method: 'PATCH',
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
          },
        });
        resetExpenseForm();
        setShowCreate(false);
        setNotice(
          locale === 'km'
            ? 'បានកែប្រែពង្រាងចំណាយរួចរាល់ (អាចដាក់ស្នើអនុម័តឡើងវិញបាន)។'
            : 'Expense draft updated (ready to submit for approval).',
        );
      } else {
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
        resetExpenseForm();
        setShowCreate(false);
        setNotice(
          res.autoApproved
            ? locale === 'km'
              ? 'បានបង្កើត និងអនុម័តចំណាយដោយស្វ័យប្រវត្តិ — អាចទូទាត់បានភ្លាម។'
              : 'Expense auto-approved and posted (ready for payment).'
            : locale === 'km'
              ? 'បានដាក់ស្នើចំណាយរង់ចាំការអនុម័ត (បំបែកពីការទូទាត់)។'
              : 'Expense submitted for approval (approval separated from payment)',
        );
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const requestSubmitExpense = (exp: ExpenseRecord) => {
    setConfirmRequest({
      severity: 'info',
      title: locale === 'km' ? 'ដាក់ស្នើសំណើចំណាយ' : 'Submit Expense Claim',
      targetLabel: exp.expenseNumber,
      targetMeta: `${formatMoney(exp.amountUsd, 'USD')} · ${locale === 'km' ? exp.titleKm : exp.titleEn}`,
      description:
        locale === 'km'
          ? 'ដាក់ស្នើចំណាយនេះទៅកាន់អ្នកអនុម័ត ដើម្បីចុះបញ្ជីគណនេយ្យ និងបើកការទូទាត់។'
          : 'Submit this draft expense for approval and ledger posting.',
      confirmLabel: messages.phase3.submit,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        setNotice(null);
        try {
          const res = await apiFetch<{ ok: true; autoApproved?: boolean }>(
            `/api/expenses/${exp.id}/submit`,
            {
              method: 'POST',
              accessToken,
              locale,
              body: {},
            },
          );
          setNotice(
            res.autoApproved
              ? locale === 'km'
                ? `បានដាក់ស្នើ និងអនុម័តចំណាយ ${exp.expenseNumber} ដោយស្វ័យប្រវត្តិ`
                : `Expense ${exp.expenseNumber} submitted & auto-approved.`
              : locale === 'km'
                ? `បានដាក់ស្នើចំណាយ ${exp.expenseNumber}`
                : `Expense ${exp.expenseNumber} submitted for approval.`,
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

  const requestApprove = (exp: ExpenseRecord) => {
    setConfirmRequest({
      severity: 'info',
      title: locale === 'km' ? 'អនុម័តសំណើចំណាយ' : 'Approve Expense Request',
      targetLabel: exp.expenseNumber,
      targetMeta: `${formatMoney(exp.amountUsd, 'USD')} · ${locale === 'km' ? exp.titleKm : exp.titleEn}`,
      description:
        locale === 'km'
          ? 'ការអនុម័តនឹងកត់ត្រាបញ្ជីគណនេយ្យចំណាយ និងអនុញ្ញាតឱ្យបង់ប្រាក់នៅមជ្ឈមណ្ឌលទូទាត់។'
          : 'Approving posts the double-entry expense journal and opens this claim for payment.',
      impactNotes: [
        `${locale === 'km' ? 'ប្រភេទ' : 'Category'}: ${locale === 'km' ? exp.categoryNameKm : exp.categoryNameEn}`,
        ...(exp.vendorName ? [`${locale === 'km' ? 'អ្នកទទួល' : 'Vendor'}: ${exp.vendorName}`] : []),
      ],
      confirmLabel: messages.phase3.approve,
      onConfirm: async () => {
        if (!accessToken) return;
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
              ? `បានអនុម័តចំណាយ ${exp.expenseNumber} រួចរាល់ (រង់ចាំបង់ប្រាក់)។`
              : `Expense ${exp.expenseNumber} approved (ready for payment)`,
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

  const requestReject = (exp: ExpenseRecord) => {
    setConfirmRequest({
      severity: 'danger',
      title: locale === 'km' ? 'បដិសេធសំណើចំណាយ' : 'Reject Expense Request',
      targetLabel: exp.expenseNumber,
      targetMeta: formatMoney(exp.amountUsd, 'USD'),
      description:
        locale === 'km'
          ? 'បដិសេធសំណើចំណាយនេះ ហើយបញ្ជាក់មូលហេតុដើម្បីឱ្យអ្នកស្នើកែប្រែ ឬលុបចោល។'
          : 'Reject this expense claim with a reason so the requester can revise or cancel it.',
      requireReason: true,
      minReasonLength: 2,
      confirmLabel: messages.phase3.reject,
      onConfirm: async (reason) => {
        if (!accessToken) return;
        setError(null);
        try {
          await apiFetch(`/api/expenses/${exp.id}/reject`, {
            method: 'POST',
            accessToken,
            locale,
            body: { reason },
          });
          await loadData();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
  };

  const requestDeleteExpense = (exp: ExpenseRecord) => {
    setConfirmRequest({
      severity: 'danger',
      title: locale === 'km' ? 'លុបពង្រាងសំណើចំណាយ' : 'Cancel / Remove Expense Draft',
      targetLabel: exp.expenseNumber,
      targetMeta: `${exp.status} · ${formatMoney(exp.amountUsd, 'USD')}`,
      description:
        locale === 'km'
          ? 'ចំណាយព្រាង ឬដែលបានបដិសេធ ហើយមិនទាន់ចូលគណនេយ្យ នឹងត្រូវដកចេញពីបញ្ជីសកម្ម ហើយកត់ត្រាទុកក្នុងកំណត់ត្រាសវនកម្ម។'
          : 'Cancels this unposted DRAFT or REJECTED expense claim and records the reason in the Audit Log.',
      impactNotes: [
        locale === 'km'
          ? 'មិនប៉ះពាល់សៀវភៅគណនេយ្យ ឬការទូទាត់ឡើយ។'
          : 'No ledger postings or payment records exist for this draft.',
      ],
      requireReason: true,
      minReasonLength: 2,
      confirmLabel: messages.controls.delete,
      onConfirm: async (reason) => {
        if (!accessToken) return;
        setError(null);
        setNotice(null);
        try {
          await apiFetch(`/api/expenses/${exp.id}`, {
            method: 'DELETE',
            accessToken,
            locale,
            body: { reason },
          });
          setNotice(
            locale === 'km'
              ? `បានលុបសំណើចំណាយ ${exp.expenseNumber} រួចរាល់`
              : `Expense draft ${exp.expenseNumber} removed.`,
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

  const openEditCategory = (c: ExpenseCategoryRecord) => {
    setEditingCatId(c.id);
    setCatCode(c.code);
    setCatNameEn(c.nameEn);
    setCatNameKm(c.nameKm);
    setCatAccount(c.ledgerAccountCode);
  };

  const resetCategoryForm = () => {
    setEditingCatId(null);
    setCatCode('');
    setCatNameEn('');
    setCatNameKm('');
    setCatAccount('6190');
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      if (editingCatId) {
        await apiFetch(`/api/expense-categories/${editingCatId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: {
            nameEn: catNameEn.trim(),
            nameKm: catNameKm.trim(),
            ledgerAccountCode: catAccount.trim(),
          },
        });
        setNotice(locale === 'km' ? 'បានកែប្រែប្រភេទចំណាយ' : 'Expense category updated.');
      } else {
        await apiFetch('/api/expense-categories', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            code: catCode.trim().toUpperCase(),
            nameEn: catNameEn.trim(),
            nameKm: catNameKm.trim(),
            ledgerAccountCode: catAccount.trim(),
            isActive: true,
          },
        });
        setNotice(locale === 'km' ? 'បានបង្កើតប្រភេទចំណាយ' : 'Expense category created.');
      }
      resetCategoryForm();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const requestToggleCategory = (c: ExpenseCategoryRecord) => {
    const nextActive = !c.isActive;
    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បើកដំណើរការប្រភេទចំណាយ'
          : 'Activate Expense Category'
        : locale === 'km'
          ? 'បិទដំណើរការប្រភេទចំណាយ'
          : 'Deactivate Expense Category',
      targetLabel: c.code,
      targetMeta: locale === 'km' ? c.nameKm : c.nameEn,
      description: nextActive
        ? locale === 'km'
          ? 'ប្រភេទចំណាយនេះនឹងអាចប្រើសម្រាប់សំណើចំណាយថ្មីបាន។'
          : 'This category will become available for new expense claims.'
        : locale === 'km'
          ? 'ការបិទដំណើរការនឹងមិនឱ្យជ្រើសរើសលើចំណាយថ្មីទេ ប៉ុន្តែរក្សាប្រវត្តិចំណាយចាស់ទុកដដែល។'
          : 'Deactivating blocks new expenses under this category while preserving historical claims and ledger reports.',
      showReason: !nextActive,
      confirmLabel: nextActive ? messages.status.active : messages.status.inactive,
      onConfirm: async () => {
        if (!accessToken) return;
        setError(null);
        try {
          await apiFetch(`/api/expense-categories/${c.id}`, {
            method: 'PATCH',
            accessToken,
            locale,
            body: { isActive: nextActive },
          });
          await loadData();
        } catch (err) {
          const msg = err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR;
          setError(msg);
          throw new Error(msg);
        }
      },
    });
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
              onClick={() => {
                if (showCreate) {
                  setShowCreate(false);
                  resetExpenseForm();
                } else {
                  resetExpenseForm();
                  setShowCreate(true);
                }
              }}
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

      {/* Expenses KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <button
          type="button"
          onClick={() => {
            setSubTab('list');
            setStatusFilter('SUBMITTED');
          }}
          className="text-left p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-600/50 transition-colors cursor-pointer"
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'រង់ចាំការអនុម័ត' : 'Pending Approval'}
          </p>
          <p className="mt-1 text-xl font-bold text-amber-700 dark:text-amber-400 tabular-nums">
            {expenseStats.pendingApprovalCount}
          </p>
          <p className="text-[11px] text-slate-500">
            {locale === 'km' ? 'ចុចដើម្បីត្រងមើលសំណើរង់ចាំ' : 'Tap to filter submitted & draft claims'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setSubTab('list');
            setStatusFilter('APPROVED');
          }}
          className="text-left p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-600/50 transition-colors cursor-pointer"
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'អនុម័តរួច (មិនទាន់បង់)' : 'Approved (Unpaid)'}
          </p>
          <p className="mt-1 text-xl font-bold text-teal-700 dark:text-teal-400 tabular-nums">
            {formatMoney(expenseStats.unpaidApprovedUsd, 'USD')}
          </p>
          <p className="text-[11px] text-slate-500 tabular-nums">
            {expenseStats.unpaidApprovedCount}{' '}
            {locale === 'km' ? 'វិក្កយបត្ររង់ចាំបង់ប្រាក់' : 'claims awaiting payment'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setSubTab('list');
            setStatusFilter('PAID');
          }}
          className="text-left p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-600/50 transition-colors cursor-pointer"
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'បានបង់ប្រាក់រួចរាល់' : 'Paid Expenses'}
          </p>
          <p className="mt-1 text-xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {formatMoney(expenseStats.paidUsd, 'USD')}
          </p>
          <p className="text-[11px] text-slate-500">
            {locale === 'km' ? 'ចុចដើម្បីមើលប្រវត្តិដែលបានទូទាត់' : 'Tap to filter settled expenses'}
          </p>
        </button>
      </div>

      {/* Create / Edit Expense Form */}
      {showCreate && canCreate && (
        <form
          onSubmit={(e) => void handleSaveExpense(e)}
          className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">
              {editingExpenseId
                ? locale === 'km'
                  ? 'កែប្រែពង្រាងចំណាយ'
                  : 'Edit Expense Draft'
                : messages.phase6.newExpense}
            </h2>
            <span className="text-[11px] text-slate-500">
              {locale === 'km' ? 'ចុចជ្រើសរើសប្រធានបទរហ័ស៖' : 'Quick presets:'}
            </span>
          </div>

          {!editingExpenseId && (
            <div className="flex flex-wrap gap-1.5">
              {EXPENSE_PRESETS.map((preset) => (
                <button
                  key={preset.en}
                  type="button"
                  onClick={() => {
                    setTitleEn(preset.en);
                    setTitleKm(preset.km);
                  }}
                  className="min-h-[32px] px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-teal-50 dark:hover:bg-teal-950/50 border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  {locale === 'km' ? preset.km : preset.en}
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'ប្រភេទចំណាយ' : 'Category'}</span>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                required
                className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                {categories
                  .filter((c) => c.isActive || c.id === categoryId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {locale === 'km' ? c.nameKm : c.nameEn}
                    </option>
                  ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ចំណងជើង (ភាសាអង់គ្លេស)' : 'Title (English)'}
              </span>
              <input
                value={titleEn}
                onChange={(e) => setTitleEn(e.target.value)}
                required
                className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ចំណងជើង (ភាសាខ្មែរ)' : 'Title (Khmer)'}
              </span>
              <input
                value={titleKm}
                onChange={(e) => setTitleKm(e.target.value)}
                required
                className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'កាលបរិច្ឆេទ' : 'Expense Date'}</span>
              <input
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                required
                className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'រូបិយប័ណ្ណ' : 'Currency'}</span>
              <select
                value={currencyCode}
                onChange={(e) => setCurrencyCode(e.target.value as CurrencyCode)}
                className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="USD">{locale === 'km' ? 'ដុល្លារ' : 'USD'}</option>
                <option value="KHR">{locale === 'km' ? 'រៀល' : 'KHR'}</option>
              </select>
            </label>
            <label className="block space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">{locale === 'km' ? 'ចំនួនទឹកប្រាក់' : 'Amount'}</span>
                {Number(amountOriginal) > 0 && (
                  <span className="text-[11px] font-medium text-teal-700 dark:text-teal-400 tabular-nums">
                    ≈{' '}
                    {currencyCode === 'KHR'
                      ? formatMoney(Number(amountOriginal) / 4100, 'USD')
                      : formatMoney(Math.round(Number(amountOriginal) * 4100), 'KHR')}
                  </span>
                )}
              </div>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={amountOriginal}
                onChange={(e) => setAmountOriginal(e.target.value)}
                required
                className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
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
                placeholder={
                  locale === 'km'
                    ? 'លេខវិក្កយបត្រ ឬឯកសារភ្ជាប់'
                    : 'Receipt # or attachment reference'
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowCreate(false);
                resetExpenseForm();
              }}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
            >
              {messages.controls.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
            >
              {editingExpenseId ? messages.controls.save : messages.phase3.submit}
            </button>
          </div>
        </form>
      )}

      {/* Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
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
          <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={expenseSearch}
                onChange={(e) => setExpenseSearch(e.target.value)}
                placeholder={locale === 'km' ? 'ស្វែងរកចំណាយ...' : 'Search expenses...'}
                className="w-full sm:w-48 pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            >
              <option value="">{locale === 'km' ? 'គ្រប់ស្ថានភាព' : 'All Statuses'}</option>
              <option value="DRAFT">{locale === 'km' ? 'ពង្រាង' : 'Draft'}</option>
              <option value="SUBMITTED">{locale === 'km' ? 'បានដាក់ស្នើ' : 'Submitted'}</option>
              <option value="APPROVED">{locale === 'km' ? 'អនុម័ត (មិនទាន់បង់)' : 'Approved (Unpaid)'}</option>
              <option value="PARTIAL_PAID">{locale === 'km' ? 'បង់ដោយផ្នែក' : 'Partial Paid'}</option>
              <option value="PAID">{locale === 'km' ? 'បានបង់រួច' : 'Paid'}</option>
              <option value="REJECTED">{locale === 'km' ? 'បានបដិសេធ' : 'Rejected'}</option>
            </select>
          </div>
        )}
      </div>

      {subTab === 'list' ? (
        <>
          <div className="md:hidden space-y-3">
            {filteredExpenses.map((exp) => {
              const isOwn = profile?.id === exp.requestedBy;
              return (
                <div
                  key={exp.id}
                  className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {exp.expenseNumber} · {exp.expenseDate}
                      </p>
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                        {locale === 'km' ? exp.titleKm : exp.titleEn}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {locale === 'km' ? exp.categoryNameKm : exp.categoryNameEn}
                        {exp.vendorName ? ` · ${exp.vendorName}` : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-sm font-bold tabular-nums">
                        {formatMoney(exp.amountUsd, 'USD')}
                      </p>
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
                    </div>
                  </div>
                  {exp.outstandingUsd > 0.001 && (
                    <div className="flex items-center justify-between text-xs bg-amber-50 dark:bg-amber-950/30 px-3 py-1.5 rounded-lg tabular-nums">
                      <span className="text-amber-800 dark:text-amber-300">
                        {locale === 'km' ? 'នៅសល់ត្រូវបង់' : 'Unpaid Balance'}
                      </span>
                      <span className="font-bold text-amber-800 dark:text-amber-300">
                        {formatMoney(exp.outstandingUsd, 'USD')}
                      </span>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {canCreate && (isOwn || isAdmin) && (exp.status === 'DRAFT' || exp.status === 'REJECTED') && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditExpense(exp)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                        >
                          {messages.controls.edit}
                        </button>
                        {exp.status === 'DRAFT' && (
                          <button
                            type="button"
                            onClick={() => requestSubmitExpense(exp)}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
                          >
                            {messages.phase3.submit}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => requestDeleteExpense(exp)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs font-medium cursor-pointer"
                        >
                          {messages.controls.delete}
                        </button>
                      </>
                    )}
                    {canApprove && (exp.status === 'DRAFT' || exp.status === 'SUBMITTED') && (
                      <>
                        <button
                          type="button"
                          disabled={submitting || (isOwn && !isAdmin)}
                          onClick={() => requestApprove(exp)}
                          className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-medium disabled:opacity-40 cursor-pointer"
                        >
                          {messages.phase3.approve}
                        </button>
                        <button
                          type="button"
                          disabled={submitting || (isOwn && !isAdmin)}
                          onClick={() => requestReject(exp)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs font-medium disabled:opacity-40 cursor-pointer"
                        >
                          {messages.phase3.reject}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
            {filteredExpenses.length === 0 && (
              <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
                {locale === 'km' ? 'មិនមានទិន្នន័យចំណាយទេ។' : 'No expenses recorded yet.'}
              </div>
            )}
          </div>

          <div className="hidden md:block rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'លេខរៀង / កាលបរិច្ឆេទ' : '# / Date'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ប្រភេទ និងចំណងជើង' : 'Category & Description'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'ចំនួនដើម' : 'Original'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'ចំនួនដុល្លារ' : 'Amount USD'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'នៅសល់ត្រូវបង់' : 'Unpaid USD'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                  <th className="px-4 py-3 text-right">{locale === 'km' ? 'ការអនុម័ត' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredExpenses.map((exp) => {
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
                          {exp.evidenceUrl ? ` · ${locale === 'km' ? 'យោង៖' : 'Ref:'} ${exp.evidenceUrl}` : ''}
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
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {canCreate && (isOwn || isAdmin) && (exp.status === 'DRAFT' || exp.status === 'REJECTED') && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditExpense(exp)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-[11px] font-medium cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>{messages.controls.edit}</span>
                              </button>
                              {exp.status === 'DRAFT' && (
                                <button
                                  type="button"
                                  onClick={() => requestSubmitExpense(exp)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-medium cursor-pointer"
                                >
                                  <Send className="w-3 h-3" />
                                  <span>{messages.phase3.submit}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => requestDeleteExpense(exp)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-[11px] font-medium cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>{messages.controls.delete}</span>
                              </button>
                            </>
                          )}
                          {canApprove && (exp.status === 'DRAFT' || exp.status === 'SUBMITTED') && (
                            <>
                              <button
                                type="button"
                                disabled={submitting || (isOwn && !isAdmin)}
                                title={isOwn && !isAdmin ? messages.errors.SELF_APPROVAL_FORBIDDEN : undefined}
                                onClick={() => requestApprove(exp)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 text-white text-[11px] font-medium cursor-pointer"
                              >
                                <ShieldCheck className="w-3 h-3" />
                                <span>{messages.phase3.approve}</span>
                              </button>
                              <button
                                type="button"
                                disabled={submitting || (isOwn && !isAdmin)}
                                onClick={() => requestReject(exp)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 disabled:opacity-40 text-[11px] font-medium cursor-pointer"
                              >
                                <XCircle className="w-3 h-3" />
                                <span>{messages.phase3.reject}</span>
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredExpenses.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      {locale === 'km' ? 'មិនមានទិន្នន័យចំណាយទេ។' : 'No expenses recorded yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="space-y-5">
          {canCreateCat && (
            <form
              onSubmit={(e) => void handleSaveCategory(e)}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-5 gap-3 items-end"
            >
              <label className="block space-y-1">
                <span className="text-xs font-medium">{locale === 'km' ? 'លេខកូដ' : 'Code'}</span>
                <input
                  value={catCode}
                  onChange={(e) => setCatCode(e.target.value)}
                  required
                  disabled={Boolean(editingCatId)}
                  placeholder="TRAVEL"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs disabled:opacity-60"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ឈ្មោះ (ភាសាអង់គ្លេស)' : 'Name (English)'}
                </span>
                <input
                  value={catNameEn}
                  onChange={(e) => setCatNameEn(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'ឈ្មោះ (ភាសាខ្មែរ)' : 'Name (Khmer)'}
                </span>
                <input
                  value={catNameKm}
                  onChange={(e) => setCatNameKm(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium">
                  {locale === 'km' ? 'គណនីសៀវភៅធំ' : 'Ledger Acct'}
                </span>
                <input
                  value={catAccount}
                  onChange={(e) => setCatAccount(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                />
              </label>
              <div className="flex gap-2 justify-end">
                {editingCatId && (
                  <button
                    type="button"
                    onClick={resetCategoryForm}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
                  >
                    {messages.controls.cancel}
                  </button>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer"
                >
                  {editingCatId ? messages.controls.save : messages.controls.create}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">{locale === 'km' ? 'លេខកូដ' : 'Code'}</th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ឈ្មោះ' : 'Name'}</th>
                  <th className="px-4 py-3">
                    {locale === 'km' ? 'គណនីសៀវភៅធំ' : 'Ledger Account'}
                  </th>
                  <th className="px-4 py-3">{locale === 'km' ? 'ការពិពណ៌នា' : 'Description'}</th>
                  <th className="px-4 py-3">{messages.users.status}</th>
                  {canCreateCat && <th className="px-4 py-3 text-right">{messages.controls.actions}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {categories.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{c.code}</td>
                    <td className="px-4 py-3">{locale === 'km' ? c.nameKm : c.nameEn}</td>
                    <td className="px-4 py-3 font-mono">{c.ledgerAccountCode}</td>
                    <td className="px-4 py-3 text-slate-500">{c.description ?? '—'}</td>
                    <td className="px-4 py-3 font-medium">
                      <span
                        className={
                          c.isActive
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500'
                        }
                      >
                        {c.isActive ? messages.status.active : messages.status.inactive}
                      </span>
                    </td>
                    {canCreateCat && (
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openEditCategory(c)}
                            className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>{messages.controls.edit}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => requestToggleCategory(c)}
                            className={`hover:underline cursor-pointer ${
                              c.isActive
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {c.isActive ? messages.controls.deactivate : messages.controls.activate}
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
      )}

      <ActionConfirmDialog
        request={confirmRequest}
        locale={locale}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
