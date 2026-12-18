import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { ActionConfirmDialog, type ConfirmActionSpec } from '@/src/components/common/ActionConfirmDialog';
import { Phase4SchemaNotice, usePhase4SchemaReady } from '@/src/components/common/Phase4SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { SupplierRecord } from '@/src/types/domain';

interface SupplierDetailResponse {
  ok: true;
  supplier: SupplierRecord;
  purchaseHistory: Array<{
    id: string;
    po_number: string;
    status: string;
    currency_code: string;
    subtotal_usd: number;
    created_at: string;
  }>;
  ledgerHistory: Array<{
    id: string;
    entry_type: string;
    reference_number: string | null;
    amount_usd: number;
    currency_code: string;
    fx_rate_snapshot: number;
    notes: string | null;
    created_at: string;
  }>;
}

export function SuppliersPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase4SchemaReady();

  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [code, setCode] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameKm, setNameKm] = useState('');
  const [contactName, setContactName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [addressEn, setAddressEn] = useState('');
  const [addressKm, setAddressKm] = useState('');
  const [paymentTermsDays, setPaymentTermsDays] = useState('0');
  const [notes, setNotes] = useState('');

  const [detailData, setDetailData] = useState<SupplierDetailResponse | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionSpec | null>(null);

  const canCreate = hasPermission('purchases.create');

  const loadSuppliers = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const res = await apiFetch<{ ok: true; suppliers: SupplierRecord[] }>(`/api/suppliers${qs}`, {
        accessToken,
        locale,
      });
      setSuppliers(res.suppliers);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, locale, messages.errors.INTERNAL_ERROR, search]);

  useEffect(() => {
    void loadSuppliers();
  }, [loadSuppliers]);

  const resetForm = () => {
    setEditingId(null);
    setCode('');
    setNameEn('');
    setNameKm('');
    setContactName('');
    setPhone('');
    setEmail('');
    setAddressEn('');
    setAddressKm('');
    setPaymentTermsDays('0');
    setNotes('');
    setShowForm(false);
  };

  const openEdit = (sup: SupplierRecord) => {
    setEditingId(sup.id);
    setCode(sup.code);
    setNameEn(sup.nameEn);
    setNameKm(sup.nameKm);
    setContactName(sup.contactName ?? '');
    setPhone(sup.phone ?? '');
    setEmail(sup.email ?? '');
    setAddressEn(sup.addressEn ?? '');
    setAddressKm(sup.addressKm ?? '');
    setPaymentTermsDays(String(sup.paymentTermsDays));
    setNotes(sup.notes ?? '');
    setShowForm(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const payload = {
        code: code.trim(),
        nameEn: nameEn.trim(),
        nameKm: nameKm.trim(),
        contactName: contactName.trim(),
        phone: phone.trim(),
        email: email.trim(),
        addressEn: addressEn.trim(),
        addressKm: addressKm.trim(),
        paymentTermsDays: Number(paymentTermsDays) || 0,
        notes: notes.trim(),
        isActive: true,
      };
      if (editingId) {
        await apiFetch(`/api/suppliers/${editingId}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: payload,
        });
        setNotice(locale === 'km' ? 'បានកែប្រែអ្នកផ្គត់ផ្គង់រួចរាល់' : 'Supplier updated');
      } else {
        await apiFetch('/api/suppliers', {
          method: 'POST',
          accessToken,
          locale,
          body: payload,
        });
        setNotice(locale === 'km' ? 'បានបង្កើតអ្នកផ្គត់ផ្គង់រួចរាល់' : 'Supplier created');
      }
      resetForm();
      await loadSuppliers();
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const requestToggleActive = (sup: SupplierRecord) => {
    if (!accessToken) return;
    const nextActive = !sup.isActive;
    const displayName = locale === 'km' ? sup.nameKm : sup.nameEn;
    const payableUsd = sup.payableBalanceUsd ?? 0;
    const impactNotes = [
      locale === 'km'
        ? `សមតុល្យត្រូវបង់បច្ចុប្បន្ន៖ ${formatMoney(payableUsd, 'USD')}`
        : `Current payable balance: ${formatMoney(payableUsd, 'USD')}`,
      nextActive
        ? locale === 'km'
          ? 'អ្នកផ្គត់ផ្គង់នេះនឹងអាចជ្រើសរើសបានក្នុងបញ្ជាទិញថ្មីឡើងវិញ។'
          : 'This supplier will be selectable on new purchase orders again.'
        : locale === 'km'
          ? 'អ្នកផ្គត់ផ្គង់ដែលបិទដំណើរការមិនអាចបង្កើតបញ្ជាទិញថ្មីបានទេ ប៉ុន្តែប្រវត្តិបំណុលត្រូវបានរក្សាទុក។'
          : 'Deactivated suppliers cannot receive new purchase orders, while payables and PO history remain intact.',
    ];
    if (!nextActive && payableUsd > 0) {
      impactNotes.push(
        locale === 'km'
          ? 'ព្រមាន៖ នៅមានសមតុល្យត្រូវបង់ឱ្យអ្នកផ្គត់ផ្គង់នេះ។'
          : 'Warning: This supplier still has an unpaid payable balance.',
      );
    }

    setConfirmRequest({
      severity: nextActive ? 'info' : 'warning',
      title: nextActive
        ? locale === 'km'
          ? 'បញ្ជាក់ការបើកដំណើរការអ្នកផ្គត់ផ្គង់'
          : 'Activate Supplier'
        : locale === 'km'
          ? 'បញ្ជាក់ការបិទដំណើរការអ្នកផ្គត់ផ្គង់'
          : 'Deactivate Supplier',
      targetLabel: sup.code,
      targetMeta: displayName,
      description: nextActive
        ? locale === 'km'
          ? 'តើអ្នកចង់បើកដំណើរការអ្នកផ្គត់ផ្គង់នេះឡើងវិញមែនទេ?'
          : 'Re-activate this supplier?'
        : locale === 'km'
          ? 'តើអ្នកចង់បិទដំណើរការអ្នកផ្គត់ផ្គង់នេះមែនទេ?'
          : 'Deactivate this supplier?',
      impactNotes,
      confirmLabel: nextActive ? messages.users.activate : messages.users.deactivate,
      onConfirm: async () => {
        setError(null);
        setNotice(null);
        await apiFetch(`/api/suppliers/${sup.id}`, {
          method: 'PATCH',
          accessToken,
          locale,
          body: { isActive: nextActive },
        });
        setNotice(
          nextActive
            ? locale === 'km'
              ? 'បានបើកដំណើរការអ្នកផ្គត់ផ្គង់។'
              : 'Supplier activated.'
            : locale === 'km'
              ? 'បានបិទដំណើរការអ្នកផ្គត់ផ្គង់។'
              : 'Supplier deactivated.',
        );
        await loadSuppliers();
      },
    });
  };

  const openDetails = async (id: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      const res = await apiFetch<SupplierDetailResponse>(`/api/suppliers/${id}`, {
        accessToken,
        locale,
      });
      setDetailData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    }
  };

  const totalPayablesUsd = suppliers.reduce((sum, s) => sum + (s.payableBalanceUsd ?? 0), 0);

  return (
    <div className="space-y-6">
      <Phase4SchemaNotice schemaReady={schemaReady} />

      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {messages.phase4.suppliersTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {messages.phase4.suppliersSubtitle}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadSuppliers()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
          {canCreate && (
            <button
              type="button"
              onClick={() => {
                resetForm();
                setShowForm(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{messages.phase4.newSupplier}</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'អ្នកផ្គត់ផ្គង់សកម្ម' : 'Active Suppliers'}
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums">
            {suppliers.filter((s) => s.isActive).length}
          </p>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'សមតុល្យត្រូវបង់សរុប (ដុល្លារ)' : 'Total Payable Balance (USD)'}
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-amber-700 dark:text-amber-400">
            {formatMoney(totalPayablesUsd, 'USD')}
          </p>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {locale === 'km' ? 'តម្លៃទិញសរុប (ដុល្លារ)' : 'Total Received Purchases (USD)'}
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums">
            {formatMoney(
              suppliers.reduce((sum, s) => sum + (s.totalPurchasedUsd ?? 0), 0),
              'USD',
            )}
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
                  ? 'កែប្រែព័ត៌មានអ្នកផ្គត់ផ្គង់'
                  : 'Edit Supplier'
                : messages.phase4.newSupplier}
            </h2>
            <button type="button" onClick={resetForm} className="p-1 text-slate-500 hover:text-slate-800">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium">{locale === 'km' ? 'កូដ *' : 'Code *'}</span>
              <input
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="SUP-001"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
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
              <span className="text-xs font-medium">
                {locale === 'km' ? 'ឈ្មោះអ្នកទំនាក់ទំនង' : 'Contact Name'}
              </span>
              <input
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'លេខទូរស័ព្ទ' : 'Phone'}
              </span>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'អ៊ីមែល' : 'Email'}
              </span>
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
            <label className="block space-y-1">
              <span className="text-xs font-medium">
                {locale === 'km' ? 'លក្ខខណ្ឌទូទាត់ (ថ្ងៃ)' : 'Payment Terms (Days)'}
              </span>
              <input
                type="number"
                min={0}
                value={paymentTermsDays}
                onChange={(e) => setPaymentTermsDays(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-xs font-medium">
              {locale === 'km' ? 'កំណត់ចំណាំ' : 'Notes'}
            </span>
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

      {/* Search & Supplier Table */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              locale === 'km'
                ? 'ស្វែងរកតាមកូដ ឈ្មោះ ឬលេខទូរស័ព្ទ...'
                : 'Search by supplier code, name, or phone...'
            }
            className="w-full bg-transparent text-sm focus:outline-none"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">{locale === 'km' ? 'កូដ' : 'Code'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ឈ្មោះអ្នកផ្គត់ផ្គង់' : 'Supplier'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ទំនាក់ទំនង' : 'Contact'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'ទិញសរុប' : 'Purchased'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'សមតុល្យត្រូវបង់' : 'Payable Balance'}</th>
                <th className="px-4 py-3">{locale === 'km' ? 'ស្ថានភាព' : 'Status'}</th>
                <th className="px-4 py-3 text-right">{locale === 'km' ? 'សកម្មភាព' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {suppliers.map((sup) => (
                <tr key={sup.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-3 font-mono text-xs font-semibold">{sup.code}</td>
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900 dark:text-slate-100">
                      {locale === 'km' ? sup.nameKm : sup.nameEn}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                    <p>{sup.contactName || '—'}</p>
                    <p className="tabular-nums">{sup.phone || ''}</p>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-xs">
                    {formatMoney(sup.totalPurchasedUsd ?? 0, 'USD')}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold text-amber-700 dark:text-amber-400">
                    {formatMoney(sup.payableBalanceUsd ?? 0, 'USD')}
                  </td>
                  <td className="px-4 py-3 text-xs font-medium">
                    <span
                      className={
                        sup.isActive
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-400'
                      }
                    >
                      {sup.isActive ? messages.status.active : messages.status.inactive}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void openDetails(sup.id)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{locale === 'km' ? 'លម្អិត' : 'Details'}</span>
                      </button>
                      {canCreate && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEdit(sup)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>{messages.users.edit}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => requestToggleActive(sup)}
                            className="text-xs text-slate-500 hover:underline cursor-pointer"
                          >
                            {sup.isActive ? messages.users.deactivate : messages.users.activate}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {suppliers.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                    {loading
                      ? messages.controls.checking
                      : locale === 'km'
                        ? 'មិនទាន់មានអ្នកផ្គត់ផ្គង់ទេ'
                        : 'No suppliers found'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Supplier Details & Ledger Drawer */}
      {detailData && (
        <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
          <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-base font-semibold">
                {detailData.supplier.code} ·{' '}
                {locale === 'km' ? detailData.supplier.nameKm : detailData.supplier.nameEn}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {locale === 'km' ? 'សមតុល្យត្រូវបង់៖ ' : 'Payable Balance: '}
                <strong className="text-amber-700 dark:text-amber-400">
                  {formatMoney(detailData.supplier.payableBalanceUsd ?? 0, 'USD')}
                </strong>
                {' · '}
                {locale === 'km' ? 'លក្ខខណ្ឌទូទាត់៖ ' : 'Payment Terms: '}
                {detailData.supplier.paymentTermsDays} {locale === 'km' ? 'ថ្ងៃ' : 'days'}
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
                {locale === 'km' ? 'ប្រវត្តិការបញ្ជាទិញ' : 'Purchase History'}
              </h3>
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60">
                    <tr>
                      <th className="px-3 py-2">
                        {locale === 'km' ? 'លេខបញ្ជាទិញ' : 'PO #'}
                      </th>
                      <th className="px-3 py-2">
                        {locale === 'km' ? 'ស្ថានភាព' : 'Status'}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {locale === 'km' ? 'សរុបរង' : 'Subtotal'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {detailData.purchaseHistory.map((po) => (
                      <tr key={po.id}>
                        <td className="px-3 py-2 font-mono">{po.po_number}</td>
                        <td className="px-3 py-2">{po.status}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatMoney(Number(po.subtotal_usd), 'USD')}
                        </td>
                      </tr>
                    ))}
                    {detailData.purchaseHistory.length === 0 && (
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

            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                {locale === 'km' ? 'ប្រវត្តិបំណុល និងការទូទាត់' : 'Payable & Payment Ledger'}
              </h3>
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60">
                    <tr>
                      <th className="px-3 py-2">
                        {locale === 'km' ? 'ប្រភេទ' : 'Type'}
                      </th>
                      <th className="px-3 py-2">
                        {locale === 'km' ? 'លេខយោង' : 'Ref'}
                      </th>
                      <th className="px-3 py-2 text-right">
                        {locale === 'km' ? 'ទឹកប្រាក់ (ដុល្លារ)' : 'Amount USD'}
                      </th>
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
