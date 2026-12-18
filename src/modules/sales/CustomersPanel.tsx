import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { ActionConfirmDialog, type ConfirmActionSpec } from '@/src/components/common/ActionConfirmDialog';
import { Phase5SchemaNotice, usePhase5SchemaReady } from '@/src/components/common/Phase5SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { CustomerRecord, CustomerType } from '@/src/types/domain';

interface CustomerDetailResponse {
  ok: true;
  customer: CustomerRecord;
  purchaseHistory: Array<{
    id: string;
    invoice_number: string;
    status: string;
    currency_code: string;
    total_usd: number;
    paid_usd: number;
    outstanding_usd: number;
    created_at: string;
  }>;
  ledgerHistory: Array<{
    id: string;
    entry_type: string;
    reference_type: string;
    reference_number: string | null;
    amount_usd: number;
    currency_code: string;
    fx_rate_snapshot: number;
    notes: string | null;
    created_at: string;
  }>;
}

export function CustomersPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase5SchemaReady();

  const PAGE_SIZE = 25;
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [totalCustomers, setTotalCustomers] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [customerCode, setCustomerCode] = useState('');
  const [customerType, setCustomerType] = useState<CustomerType>('RETAIL');
  const [nameEn, setNameEn] = useState('');
  const [nameKm, setNameKm] = useState('');
  const [phone, setPhone] = useState('');
  const [facebookName, setFacebookName] = useState('');
  const [email, setEmail] = useState('');
  const [addressEn, setAddressEn] = useState('');
  const [addressKm, setAddressKm] = useState('');
  const [creditLimitUsd, setCreditLimitUsd] = useState('0');
  const [notes, setNotes] = useState('');

  const [detailData, setDetailData] = useState<CustomerDetailResponse | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

  const canAccessPos = hasPermission('pos.access');
  const canEditCreditLimit = hasPermission('pos.discount') || hasPermission('settings.manage');

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const loadCustomers = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (debouncedSearch) {
        qs.set('search', debouncedSearch);
      }
      const res = await apiFetch<{
        ok: true;
        customers: CustomerRecord[];
        total?: number;
        page?: number;
        pageSize?: number;
      }>(`/api/customers?${qs.toString()}`, {
        accessToken,
        locale,
      });
      setCustomers(res.customers);
      setTotalCustomers(typeof res.total === 'number' ? res.total : res.customers.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, debouncedSearch, locale, messages.errors.INTERNAL_ERROR, page]);

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  const resetForm = () => {
    setEditingId(null);
    setCustomerCode('');
    setCustomerType('RETAIL');
    setNameEn('');
    setNameKm('');
    setPhone('');
    setFacebookName('');
    setEmail('');
    setAddressEn('');
    setAddressKm('');
    setCreditLimitUsd('0');
    setNotes('');
    setShowForm(false);
  };

  const openEdit = (cust: CustomerRecord) => {
    setEditingId(cust.id);
    setCustomerCode(cust.customerCode);
    setCustomerType(cust.customerType);
    setNameEn(cust.nameEn);
    setNameKm(cust.nameKm);
    setPhone(cust.phone ?? '');
    setFacebookName(cust.facebookName ?? '');
    setEmail(cust.email ?? '');
    setAddressEn(cust.addressEn ?? '');
    setAddressKm(cust.addressKm ?? '');
    setCreditLimitUsd(String(cust.creditLimitUsd));
    setNotes(cust.notes ?? '');
    setShowForm(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      if (editingId) {
        const updatePayload: Record<string, unknown> = {
          customerCode: customerCode.trim(),
          customerType,
          nameEn: nameEn.trim(),
          nameKm: nameKm.trim(),
          phone: phone.trim(),
          facebookName: facebookName.trim(),
          email: email.trim(),
          addressEn: addressEn.trim(),
          addressKm: addressKm.trim(),
          notes: notes.trim(),
        };
        if (canEditCreditLimit) {
          updatePayload.creditLimitUsd = Number(creditLimitUsd) || 0;
        }
        await apiFetch(`/api/customers/${editingId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: updatePayload,
        });
        setNotice(locale === 'km' ? 'បានកែប្រែព័ត៌មានអតិថិជនរួចរាល់' : 'Customer updated');
      } else {
        await apiFetch('/api/customers', {
          method: 'POST',
          accessToken,
          locale,
          body: {
            customerCode: customerCode.trim(),
            customerType,
            nameEn: nameEn.trim(),
            nameKm: nameKm.trim(),
            phone: phone.trim(),
            facebookName: facebookName.trim(),
            email: email.trim(),
            addressEn: addressEn.trim(),
            addressKm: addressKm.trim(),
            creditLimitUsd: Number(creditLimitUsd) || 0,
            notes: notes.trim(),
            isActive: true,
          },
        });
        setNotice(locale === 'km' ? 'បានបង្កើតអតិថិជនថ្មីរួចរាល់' : 'Customer created');
      }
      resetForm();
      await loadCustomers();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleActive = (cust: CustomerRecord) => {
    if (!accessToken) return;
    const nextActive = !cust.isActive;
    const displayName = locale === 'km' ? cust.nameKm : cust.nameEn;
    const impactNotes = [
      locale === 'km'
        ? `បំណុលកំពុងជំពាក់បច្ចុប្បន្ន៖ ${formatMoney(cust.outstandingBalanceUsd, 'USD')} · ឥណទានកំណត់៖ ${formatMoney(cust.creditLimitUsd, 'USD')}`
        : `Outstanding balance: ${formatMoney(cust.outstandingBalanceUsd, 'USD')} · Credit limit: ${formatMoney(cust.creditLimitUsd, 'USD')}`,
      nextActive
        ? locale === 'km'
          ? 'អតិថិជននេះនឹងអាចជ្រើសរើសបានឡើងវិញក្នុងប្រព័ន្ធបញ្ជរលក់។'
          : 'This customer will be selectable again in POS.'
        : locale === 'km'
          ? 'អតិថិជនដែលបិទដំណើរការមិនអាចលក់ថ្មីជំពាក់បានទេ ប៉ុន្តែប្រវត្តិបំណុល និងវិក្កយបត្រចាស់ត្រូវបានរក្សាទុក។'
          : 'Deactivated customers cannot be selected for new POS sales, while debt ledger and invoice history remain intact.',
    ];
    if (!nextActive && cust.outstandingBalanceUsd > 0) {
      impactNotes.push(
        locale === 'km'
          ? 'ព្រមាន៖ អតិថិជននេះនៅមានសមតុល្យជំពាក់មិនទាន់ទូទាត់អស់។'
          : 'Warning: This customer still carries an open receivable balance.',
      );
    }

    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បញ្ជាក់ការបើកដំណើរការអតិថិជន'
          : 'Activate Customer'
        : locale === 'km'
          ? 'បញ្ជាក់ការបិទដំណើរការអតិថិជន'
          : 'Deactivate Customer',
      targetLabel: cust.customerCode,
      targetMeta: displayName,
      description: nextActive
        ? locale === 'km'
          ? 'តើអ្នកចង់បើកដំណើរការគណនីអតិថិជននេះឡើងវិញមែនទេ?'
          : 'Re-activate this customer account?'
        : locale === 'km'
          ? 'តើអ្នកចង់បិទដំណើរការគណនីអតិថិជននេះមែនទេ?'
          : 'Deactivate this customer account?',
      impactNotes,
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/customers/${cust.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { isActive: nextActive },
        });
        setNotice(
          nextActive
            ? locale === 'km'
              ? 'បានបើកដំណើរការអតិថិជន។'
              : 'Customer activated.'
            : locale === 'km'
              ? 'បានបិទដំណើរការអតិថិជន។'
              : 'Customer deactivated.',
        );
        await loadCustomers();
      },
    });
  };

  const openDetails = async (id: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      const res = await apiFetch<CustomerDetailResponse>(`/api/customers/${id}`, {
        accessToken,
        locale,
      });
      setDetailData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const totalOutstandingUsd = customers.reduce((sum, c) => sum + c.outstandingBalanceUsd, 0);
  const totalCreditLimitUsd = customers.reduce((sum, c) => sum + c.creditLimitUsd, 0);

  return (
    <div className="space-y-6">
      <Phase5SchemaNotice schemaReady={schemaReady} />

      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase5.customersTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {messages.phase5.customersSubtitle}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadCustomers()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
          {canAccessPos && (
            <button
              type="button"
              onClick={() => {
                resetForm();
                setCustomerCode(
                  `CUST-${String(Math.max(customers.length, totalCustomers) + 1).padStart(4, '0')}`,
                );
                setShowForm(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase5.newCustomer}</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'អតិថិជនសកម្ម' : 'Active Customers'}
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums">
            {customers.filter((c) => c.isActive).length}
          </p>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'សមតុល្យជំពាក់សរុប (ដុល្លារ)' : 'Total Outstanding Debt (USD)'}
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-amber-700 dark:text-amber-400">
            {formatMoney(totalOutstandingUsd, 'USD')}
          </p>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'កម្រិតឥណទានសរុប (ដុល្លារ)' : 'Total Credit Limit (USD)'}
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums">
            {formatMoney(totalCreditLimitUsd, 'USD')}
          </p>
        </div>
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

      {showForm && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">
              {editingId
                ? locale === 'km'
                  ? 'កែប្រែព័ត៌មានអតិថិជន'
                  : 'Edit Customer'
                : messages.phase5.newCustomer}
            </h2>
            <button
              type="button"
              onClick={resetForm}
              className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'កូដអតិថិជន *' : 'Customer Code *'}
              </span>
              <input
                required
                value={customerCode}
                onChange={(e) => setCustomerCode(e.target.value)}
                placeholder="CUST-0001"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'ប្រភេទអតិថិជន' : 'Customer Type'} *</span>
              <select
                value={customerType}
                onChange={(e) => setCustomerType(e.target.value as CustomerType)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                <option value="RETAIL">{locale === 'km' ? 'លក់រាយ' : 'RETAIL'}</option>
                <option value="WHOLESALE">{locale === 'km' ? 'លក់ដុំ' : 'WHOLESALE'}</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'កម្រិតឥណទាន (ដុល្លារ)' : 'Credit Limit (USD)'}
              </span>
              <input
                type="number"
                min={0}
                step="0.01"
                disabled={Boolean(editingId && !canEditCreditLimit)}
                value={creditLimitUsd}
                onChange={(e) => setCreditLimitUsd(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums disabled:opacity-60"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ឈ្មោះ (ភាសាអង់គ្លេស) *' : 'Name (EN) *'}
              </span>
              <input
                required
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ឈ្មោះ (ភាសាខ្មែរ) *' : 'Name (KM) *'}
              </span>
              <input
                required
                value={nameKm}
                onChange={(e) => setNameKm(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'លេខទូរស័ព្ទ' : 'Phone'}</span>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="012345678"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ឈ្មោះហ្វេសប៊ុក' : 'Facebook Name'}
              </span>
              <input
                value={facebookName}
                onChange={(e) => setFacebookName(e.target.value)}
                placeholder={locale === 'km' ? 'ឈ្មោះគណនីហ្វេសប៊ុក...' : 'Facebook profile name...'}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'អ៊ីមែល' : 'Email'}</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'អាសយដ្ឋាន (ភាសាអង់គ្លេស)' : 'Address (EN)'}
              </span>
              <input
                value={addressEn}
                onChange={(e) => setAddressEn(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'អាសយដ្ឋាន (ភាសាខ្មែរ)' : 'Address (KM)'}
              </span>
              <input
                value={addressKm}
                onChange={(e) => setAddressKm(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-xs font-medium">{locale === 'km' ? 'កំណត់សម្គាល់' : 'Notes'}</span>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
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

      {/* Search & Customer Table */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              locale === 'km'
                ? 'ស្វែងរកតាមកូដ ឈ្មោះ គណនីហ្វេសប៊ុក ឬលេខទូរស័ព្ទ...'
                : 'Search by customer code, name, FB name, or phone...'
            }
            className="w-full bg-transparent text-sm focus:outline-none"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">{locale === 'km' ? 'កូដ' : 'Code'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'អតិថិជន' : 'Customer'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'ឥណទានកំណត់' : 'Credit Limit'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'ជំពាក់' : 'Outstanding'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'ឥណទាននៅសល់' : 'Available'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {customers.map((cust) => (
                <tr key={cust.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-3 font-mono text-xs font-semibold">{cust.customerCode}</td>
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900 dark:text-slate-100">
                      {locale === 'km' ? cust.nameKm : cust.nameEn}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {cust.phone || '—'}
                      {cust.facebookName
                        ? ` · ${locale === 'km' ? 'ហ្វេសប៊ុក៖' : 'FB:'} ${cust.facebookName}`
                        : ''}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-xs font-medium">
                    <span
                      className={`inline-block px-2 py-0.5 rounded-md ${
                        cust.customerType === 'WHOLESALE'
                          ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300'
                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {locale === 'km'
                        ? cust.customerType === 'WHOLESALE'
                          ? 'លក់ដុំ'
                          : 'លក់រាយ'
                        : cust.customerType}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-xs">
                    {formatMoney(cust.creditLimitUsd, 'USD')}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold text-amber-700 dark:text-amber-400">
                    {formatMoney(cust.outstandingBalanceUsd, 'USD')}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                    {formatMoney(cust.availableCreditUsd, 'USD')}
                  </td>
                  <td className="px-4 py-3 text-xs font-medium">
                    <span
                      className={
                        cust.isActive
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-400'
                      }
                    >
                      {cust.isActive ? messages.status.active : messages.status.inactive}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void openDetails(cust.id)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{locale === 'km' ? 'លម្អិត' : 'Details'}</span>
                      </button>
                      {canAccessPos && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEdit(cust)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>{messages.users.edit}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => requestToggleActive(cust)}
                            className="text-xs text-slate-500 hover:underline cursor-pointer"
                          >
                            {cust.isActive ? messages.users.deactivate : messages.users.activate}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {customers.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-500">
                    {loading
                      ? messages.controls.checking
                      : locale === 'km'
                        ? 'មិនទាន់មានអតិថិជនទេ'
                        : 'No customers found'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {totalCustomers > 0 && (
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span className="tabular-nums">
              {locale === 'km'
                ? `បង្ហាញ ${customers.length} ក្នុងចំណោម ${totalCustomers} នាក់`
                : `Showing ${customers.length} of ${totalCustomers} customers`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>{locale === 'km' ? 'មុន' : 'Prev'}</span>
              </button>
              <span className="tabular-nums font-medium">
                {page} / {Math.max(1, Math.ceil(totalCustomers / PAGE_SIZE))}
              </span>
              <button
                type="button"
                disabled={page >= Math.ceil(totalCustomers / PAGE_SIZE) || loading}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <span>{locale === 'km' ? 'បន្ទាប់' : 'Next'}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Customer Purchase History & Ledger Drawer */}
      {detailData && (
        <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
          <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-base font-semibold">
                {detailData.customer.customerCode} ·{' '}
                {locale === 'km' ? detailData.customer.nameKm : detailData.customer.nameEn} (
                {detailData.customer.customerType})
              </h2>
              {(detailData.customer.facebookName || detailData.customer.phone) && (
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 tabular-nums">
                  {detailData.customer.phone ? detailData.customer.phone : ''}
                  {detailData.customer.phone && detailData.customer.facebookName ? ' · ' : ''}
                  {detailData.customer.facebookName ? `FB: ${detailData.customer.facebookName}` : ''}
                </p>
              )}
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {locale === 'km' ? 'កម្រិតឥណទាន៖ ' : 'Credit Limit: '}
                {formatMoney(detailData.customer.creditLimitUsd, 'USD')}
                {' · '}
                {locale === 'km' ? 'ជំពាក់៖ ' : 'Outstanding: '}
                <strong className="text-amber-700 dark:text-amber-400">
                  {formatMoney(detailData.customer.outstandingBalanceUsd, 'USD')}
                </strong>
                {' · '}
                {locale === 'km' ? 'នៅសល់៖ ' : 'Available: '}
                <strong className="text-emerald-700 dark:text-emerald-400">
                  {formatMoney(detailData.customer.availableCreditUsd, 'USD')}
                </strong>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDetailData(null)}
              className="p-1.5 text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                {locale === 'km' ? 'ប្រវត្តិការទិញ' : 'Purchase History'}
              </h3>
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60">
                    <tr>
                      <th className="px-3 py-2">{locale === 'km' ? 'លេខវិក្កយបត្រ' : 'Invoice #'}</th>
                      <th className="px-3 py-2">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                      <th className="px-3 py-2 text-right">{locale === 'km' ? 'សរុប' : 'Total'}</th>
                      <th className="px-3 py-2 text-right">{locale === 'km' ? 'នៅជំពាក់' : 'Due'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {detailData.purchaseHistory.map((sale) => (
                      <tr key={sale.id}>
                        <td className="px-3 py-2 font-mono">{sale.invoice_number}</td>
                        <td className="px-3 py-2">{sale.status}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatMoney(Number(sale.total_usd), 'USD')}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-amber-700 dark:text-amber-400">
                          {formatMoney(Number(sale.outstanding_usd), 'USD')}
                        </td>
                      </tr>
                    ))}
                    {detailData.purchaseHistory.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-3 py-4 text-center text-slate-500">
                          —
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                {locale === 'km' ? 'ប្រវត្តិបំណុល និងការទូទាត់' : 'Customer Debt & Payment Ledger'}
              </h3>
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60">
                    <tr>
                      <th className="px-3 py-2">{locale === 'km' ? 'ប្រភេទ' : 'Type'}</th>
                      <th className="px-3 py-2">{locale === 'km' ? 'លេខយោង' : 'Ref'}</th>
                      <th className="px-3 py-2 text-right">{locale === 'km' ? 'ទឹកប្រាក់ (ដុល្លារ)' : 'Amount USD'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {detailData.ledgerHistory.map((entry) => (
                      <tr key={entry.id}>
                        <td className="px-3 py-2">{entry.entry_type}</td>
                        <td className="px-3 py-2 font-mono">{entry.reference_number ?? '—'}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatMoney(Number(entry.amount_usd), 'USD')}
                        </td>
                      </tr>
                    ))}
                    {detailData.ledgerHistory.length === 0 && (
                      <tr>
                        <td colSpan={3} className="px-3 py-4 text-center text-slate-500">
                          —
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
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
