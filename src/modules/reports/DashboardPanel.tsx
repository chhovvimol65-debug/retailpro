import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  EyeOff,
  RefreshCw,
  Save,
  SlidersHorizontal,
} from 'lucide-react';
import { Phase7SchemaNotice, usePhase7SchemaReady } from '@/src/components/common/Phase7SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type { DashboardWidgetConfig, RoleSummary } from '@/src/types/domain';

interface DashboardAnalyticsPayload {
  ok: true;
  permissions: {
    canSales: boolean;
    canFinance: boolean;
    canPurchases: boolean;
    canInventory: boolean;
  };
  kpis: {
    totalSalesUsd: number | null;
    invoiceCount: number | null;
    grossProfitUsd: number | null;
    operatingExpensesUsd: number | null;
    customerReceivablesUsd: number | null;
    inventoryValuationUsd: number | null;
  };
  byPeriod: Array<{ date: string; salesUsd: number; orders: number }>;
  byProduct: Array<{
    productId: string;
    nameEn: string;
    nameKm: string;
    qtyPcs: number;
    revenueUsd: number;
  }>;
  byStaff: Array<{ staffId: string; name: string; orders: number; salesUsd: number }>;
}

const WIDGET_LABELS: Record<
  DashboardWidgetConfig['id'],
  { en: string; km: string }
> = {
  kpi_sales: { en: 'Sales & Orders KPI', km: 'សង្ខេបការលក់ និងវិក្កយបត្រ' },
  kpi_profit: { en: 'Gross Profit & Expenses KPI', km: 'ប្រាក់ចំណេញដុល និងចំណាយ' },
  kpi_receivables_payables: {
    en: 'Receivables & Inventory Value KPI',
    km: 'បំណុលអតិថិជន និងតម្លៃស្តុក',
  },
  analytics_by_period: { en: 'Sales by Period', km: 'ការលក់តាមកាលបរិច្ឆេទ' },
  analytics_by_product: { en: 'Top Products Analytics', km: 'ការវិភាគតាមផលិតផល' },
  analytics_by_staff: { en: 'Performance by Staff', km: 'ការវិភាគតាមបុគ្គលិក' },
};

export function DashboardPanel() {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase7SchemaReady();

  const [widgets, setWidgets] = useState<DashboardWidgetConfig[]>([]);
  const [layoutSource, setLayoutSource] = useState<'USER' | 'ROLE' | 'GLOBAL'>('GLOBAL');
  const [analytics, setAnalytics] = useState<DashboardAnalyticsPayload | null>(null);
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [staffOptions, setStaffOptions] = useState<Array<{ id: string; label: string }>>([]);
  const [productOptions, setProductOptions] = useState<Array<{ id: string; label: string }>>([]);

  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [staffId, setStaffId] = useState('');
  const [productId, setProductId] = useState('');

  const [customizing, setCustomizing] = useState(false);
  const [saveScope, setSaveScope] = useState<'USER' | 'ROLE' | 'GLOBAL'>('USER');
  const [targetRoleId, setTargetRoleId] = useState('');

  const [loading, setLoading] = useState(true);
  const [savingLayout, setSavingLayout] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canManageSettings = hasPermission('settings.manage');

  const loadDashboard = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      if (staffId) qs.set('staffId', staffId);
      if (productId) qs.set('productId', productId);

      const [layoutRes, analyticsRes] = await Promise.all([
        apiFetch<{
          ok: true;
          source: 'USER' | 'ROLE' | 'GLOBAL';
          widgets: DashboardWidgetConfig[];
        }>('/api/dashboard/layout', { accessToken, locale }),
        apiFetch<DashboardAnalyticsPayload>(`/api/dashboard/analytics?${qs.toString()}`, {
          accessToken,
          locale,
        }),
      ]);

      setWidgets(layoutRes.widgets);
      setLayoutSource(layoutRes.source);
      setAnalytics(analyticsRes);

      if (analyticsRes.byStaff.length > 0 && staffOptions.length === 0) {
        setStaffOptions(
          analyticsRes.byStaff
            .filter((s) => /^[0-9a-f-]{36}$/i.test(s.staffId))
            .map((s) => ({ id: s.staffId, label: s.name })),
        );
      }

      if (canManageSettings && roles.length === 0) {
        const rolesRes = await apiFetch<{ ok: true; roles: RoleSummary[] }>('/api/roles', {
          accessToken,
          locale,
        }).catch(() => null);
        if (rolesRes) {
          setRoles(rolesRes.roles);
          if (!targetRoleId && rolesRes.roles[0]) {
            setTargetRoleId(rolesRes.roles[0].id);
          }
        }
      }

      if (hasPermission('products.view') && productOptions.length === 0) {
        const prodRes = await apiFetch<{
          ok: true;
          products: Array<{ id: string; sku: string; nameEn: string; nameKm: string }>;
        }>('/api/products?pageSize=100', { accessToken, locale }).catch(() => null);
        if (prodRes) {
          setProductOptions(
            prodRes.products.map((p) => ({
              id: p.id,
              label: `${p.sku} · ${locale === 'km' ? p.nameKm : p.nameEn}`,
            })),
          );
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    canManageSettings,
    fromDate,
    hasPermission,
    locale,
    messages.errors.INTERNAL_ERROR,
    productId,
    productOptions.length,
    roles.length,
    staffId,
    staffOptions.length,
    targetRoleId,
    toDate,
  ]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const moveWidget = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= widgets.length) return;
    const copy = [...widgets];
    const current = copy[index];
    const swap = copy[target];
    if (!current || !swap) return;
    copy[index] = swap;
    copy[target] = current;
    setWidgets(copy.map((w, i) => ({ ...w, order: i })));
  };

  const toggleWidgetVisible = (id: DashboardWidgetConfig['id']) => {
    setWidgets((prev) =>
      prev.map((w) => (w.id === id ? { ...w, visible: !w.visible } : w)),
    );
  };

  const setWidgetCols = (id: DashboardWidgetConfig['id'], cols: 1 | 2 | 3) => {
    setWidgets((prev) => prev.map((w) => (w.id === id ? { ...w, cols } : w)));
  };

  const handleSaveLayout = async () => {
    if (!accessToken) return;
    setSavingLayout(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: true; widgets: DashboardWidgetConfig[] }>(
        '/api/dashboard/layout',
        {
          method: 'PUT',
          accessToken,
          locale,
          body: {
            scopeType: saveScope,
            roleId: saveScope === 'ROLE' ? targetRoleId || null : null,
            widgets,
          },
        },
      );
      setWidgets(res.widgets);
      setLayoutSource(saveScope);
      setNotice(
        locale === 'km'
          ? 'បានរក្សាទុកការរៀបចំ Dashboard ដោយជោគជ័យ។'
          : 'Dashboard layout saved successfully.',
      );
      setCustomizing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSavingLayout(false);
    }
  };

  const maxPeriodSales = Math.max(
    1,
    ...(analytics?.byPeriod ?? []).map((p) => p.salesUsd),
  );

  const visibleWidgets = widgets.filter((w) => w.visible).sort((a, b) => a.order - b.order);

  const colClass = (cols: 1 | 2 | 3) =>
    cols === 3 ? 'md:col-span-3' : cols === 2 ? 'md:col-span-2' : 'md:col-span-1';

  return (
    <div className="space-y-6">
      <Phase7SchemaNotice schemaReady={schemaReady} />

      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {messages.phase7.dashboardTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {messages.phase7.dashboardSubtitle}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCustomizing((v) => !v)}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>
              {locale === 'km' ? 'កែសម្រួល Widget' : 'Customize Widgets'} ({layoutSource})
            </span>
          </button>
          <button
            type="button"
            onClick={() => void loadDashboard()}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{messages.controls.refresh}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Period, Staff & Product Filters (No Branch Filter per Spec) */}
      <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <label className="space-y-1">
          <span className="text-[11px] font-medium text-slate-500">
            {locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From Date'}
          </span>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] font-medium text-slate-500">
            {locale === 'km' ? 'ដល់ថ្ងៃ' : 'To Date'}
          </span>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] font-medium text-slate-500">
            {locale === 'km' ? 'បុគ្គលិក' : 'Staff'}
          </span>
          <select
            value={staffId}
            onChange={(e) => setStaffId(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">{locale === 'km' ? 'បុគ្គលិកទាំងអស់' : 'All Staff'}</option>
            {staffOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-[11px] font-medium text-slate-500">
            {locale === 'km' ? 'ផលិតផល' : 'Product'}
          </span>
          <select
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">{locale === 'km' ? 'ផលិតផលទាំងអស់' : 'All Products'}</option>
            {productOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Widget Customization Panel */}
      {customizing && (
        <section className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-teal-300 dark:border-teal-800 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-sm font-semibold">
              {locale === 'km'
                ? 'ប្ដូរទំហំ លំដាប់ និងការបង្ហាញ Widget'
                : 'Show/Hide, Reorder & Resize Dashboard Widgets'}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {canManageSettings && (
                <>
                  <select
                    value={saveScope}
                    onChange={(e) =>
                      setSaveScope(e.target.value as 'USER' | 'ROLE' | 'GLOBAL')
                    }
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="USER">My Personal Layout</option>
                    <option value="ROLE">Role Default Layout</option>
                    <option value="GLOBAL">Global Default Layout</option>
                  </select>
                  {saveScope === 'ROLE' && (
                    <select
                      value={targetRoleId}
                      onChange={(e) => setTargetRoleId(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {locale === 'km' ? r.nameKm : r.nameEn}
                        </option>
                      ))}
                    </select>
                  )}
                </>
              )}
              <button
                type="button"
                disabled={savingLayout}
                onClick={() => void handleSaveLayout()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{messages.controls.save}</span>
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
            {widgets.map((w, idx) => (
              <div
                key={w.id}
                className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => toggleWidgetVisible(w.id)}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer ${
                      w.visible
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300'
                        : 'border-slate-300 bg-slate-100 text-slate-500 dark:bg-slate-800 dark:border-slate-700'
                    }`}
                  >
                    {w.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                    <span>{w.visible ? 'Shown' : 'Hidden'}</span>
                  </button>
                  <span className="font-medium">
                    {locale === 'km' ? WIDGET_LABELS[w.id].km : WIDGET_LABELS[w.id].en}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded border border-slate-200 dark:border-slate-700 overflow-hidden">
                    {([1, 2, 3] as const).map((cols) => (
                      <button
                        key={cols}
                        type="button"
                        onClick={() => setWidgetCols(w.id, cols)}
                        className={`px-2 py-1 text-[11px] cursor-pointer ${
                          w.cols === cols
                            ? 'bg-teal-700 text-white'
                            : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {cols} Col
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveWidget(idx, -1)}
                    className="p-1.5 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                    aria-label="Move up"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === widgets.length - 1}
                    onClick={() => moveWidget(idx, 1)}
                    className="p-1.5 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                    aria-label="Move down"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Widgets Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {visibleWidgets.map((w) => {
          if (w.id === 'kpi_sales') {
            return (
              <div
                key={w.id}
                className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2`}
              >
                <p className="text-xs font-medium text-slate-500">
                  {locale === 'km' ? WIDGET_LABELS.kpi_sales.km : WIDGET_LABELS.kpi_sales.en}
                </p>
                {analytics?.permissions.canSales ? (
                  <>
                    <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatMoney(analytics.kpis.totalSalesUsd ?? 0, 'USD')}
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {analytics.kpis.invoiceCount ?? 0}{' '}
                      {locale === 'km' ? 'វិក្កយបត្រសកម្ម' : 'Active Invoices'}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-slate-400">
                    {locale === 'km' ? 'គ្មានសិទ្ធិមើលទិន្នន័យលក់' : 'Restricted by role permissions'}
                  </p>
                )}
              </div>
            );
          }

          if (w.id === 'kpi_profit') {
            return (
              <div
                key={w.id}
                className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2`}
              >
                <p className="text-xs font-medium text-slate-500">
                  {locale === 'km' ? WIDGET_LABELS.kpi_profit.km : WIDGET_LABELS.kpi_profit.en}
                </p>
                {analytics?.permissions.canFinance ? (
                  <>
                    <p className="text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatMoney(analytics.kpis.grossProfitUsd ?? 0, 'USD')}
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {locale === 'km' ? 'ចំណាយប្រតិបត្តិការ៖' : 'Operating Expenses:'}{' '}
                      {formatMoney(analytics.kpis.operatingExpensesUsd ?? 0, 'USD')}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-slate-400">
                    {locale === 'km' ? 'ត្រូវការសិទ្ធិ reports.view' : 'Requires reports.view permission'}
                  </p>
                )}
              </div>
            );
          }

          if (w.id === 'kpi_receivables_payables') {
            return (
              <div
                key={w.id}
                className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2`}
              >
                <p className="text-xs font-medium text-slate-500">
                  {locale === 'km'
                    ? WIDGET_LABELS.kpi_receivables_payables.km
                    : WIDGET_LABELS.kpi_receivables_payables.en}
                </p>
                <div className="space-y-1 text-xs tabular-nums">
                  <div className="flex justify-between">
                    <span className="text-slate-500">
                      {locale === 'km' ? 'បំណុលអតិថិជន' : 'Customer Receivables'}
                    </span>
                    <span className="font-semibold">
                      {analytics?.permissions.canSales
                        ? formatMoney(analytics.kpis.customerReceivablesUsd ?? 0, 'USD')
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">
                      {locale === 'km' ? 'តម្លៃស្តុក (WH-MAIN)' : 'Inventory Value (WH-MAIN)'}
                    </span>
                    <span className="font-semibold">
                      {analytics?.permissions.canInventory
                        ? formatMoney(analytics.kpis.inventoryValuationUsd ?? 0, 'USD')
                        : '—'}
                    </span>
                  </div>
                </div>
              </div>
            );
          }

          if (w.id === 'analytics_by_period') {
            return (
              <div
                key={w.id}
                className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4`}
              >
                <h2 className="text-sm font-semibold">
                  {locale === 'km'
                    ? WIDGET_LABELS.analytics_by_period.km
                    : WIDGET_LABELS.analytics_by_period.en}
                </h2>
                {analytics?.permissions.canSales ? (
                  (analytics.byPeriod ?? []).length === 0 ? (
                    <p className="text-xs text-slate-500">No sales in selected period.</p>
                  ) : (
                    <div className="space-y-2">
                      {analytics.byPeriod.map((row) => {
                        const pct = Math.max(4, Math.round((row.salesUsd / maxPeriodSales) * 100));
                        return (
                          <div key={row.date} className="space-y-1 text-xs">
                            <div className="flex justify-between tabular-nums">
                              <span className="font-mono text-slate-600 dark:text-slate-300">
                                {row.date} ({row.orders} orders)
                              </span>
                              <span className="font-semibold">
                                {formatMoney(row.salesUsd, 'USD')}
                              </span>
                            </div>
                            <progress
                              value={pct}
                              max={100}
                              className="w-full h-2 rounded-full overflow-hidden accent-teal-600"
                            />
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : (
                  <p className="text-xs text-slate-400">Restricted by role permissions.</p>
                )}
              </div>
            );
          }

          if (w.id === 'analytics_by_product') {
            return (
              <div
                key={w.id}
                className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3`}
              >
                <h2 className="text-sm font-semibold">
                  {locale === 'km'
                    ? WIDGET_LABELS.analytics_by_product.km
                    : WIDGET_LABELS.analytics_by_product.en}
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2">Product</th>
                        <th className="py-2 text-right">PCS</th>
                        <th className="py-2 text-right">Revenue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                      {(analytics?.byProduct ?? []).map((row) => (
                        <tr key={row.productId}>
                          <td className="py-2">
                            {locale === 'km' ? row.nameKm : row.nameEn}
                          </td>
                          <td className="py-2 text-right">{row.qtyPcs}</td>
                          <td className="py-2 text-right font-medium">
                            {formatMoney(row.revenueUsd, 'USD')}
                          </td>
                        </tr>
                      ))}
                      {(analytics?.byProduct ?? []).length === 0 && (
                        <tr>
                          <td colSpan={3} className="py-4 text-center text-slate-400">
                            No product sales data.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          }

          return (
            <div
              key={w.id}
              className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3`}
            >
              <h2 className="text-sm font-semibold">
                {locale === 'km'
                  ? WIDGET_LABELS.analytics_by_staff.km
                  : WIDGET_LABELS.analytics_by_staff.en}
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2">Staff</th>
                      <th className="py-2 text-right">Orders</th>
                      <th className="py-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                    {(analytics?.byStaff ?? []).map((row) => (
                      <tr key={row.staffId}>
                        <td className="py-2">{row.name}</td>
                        <td className="py-2 text-right">{row.orders}</td>
                        <td className="py-2 text-right font-medium">
                          {formatMoney(row.salesUsd, 'USD')}
                        </td>
                      </tr>
                    ))}
                    {(analytics?.byStaff ?? []).length === 0 && (
                      <tr>
                        <td colSpan={3} className="py-4 text-center text-slate-400">
                          No staff sales data.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
