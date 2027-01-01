import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Package,
  RefreshCw,
  Save,
  SlidersHorizontal,
  TrendingUp,
  Truck,
  Wallet,
} from 'lucide-react';
import {
  DeltaBadgeText,
  TrendComparisonChart,
  type ChartDataPoint,
  type ChartSeriesSpec,
} from '@/src/components/charts/AnalyticsCharts';
import { DecisionInsightsList } from '@/src/components/charts/BusinessIntelligenceSection';
import { Phase7SchemaNotice, usePhase7SchemaReady } from '@/src/components/common/Phase7SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  AgingBucketsSummary,
  BusinessDecisionInsight,
  BusinessRatiosSummary,
  CourierOverdueAlertType,
  DashboardCourierCodAnalytics,
  DashboardWidgetConfig,
  ExpenseCategoryBreakdownItem,
  PnlTrendBucket,
  RoleSummary,
} from '@/src/types/domain';

export interface DashboardAnalyticsPayload {
  ok: true;
  permissions: {
    canSales: boolean;
    canFinance: boolean;
    canPurchases: boolean;
    canInventory: boolean;
    canCourierCod: boolean;
  };
  kpis: {
    totalSalesUsd: number | null;
    invoiceCount: number | null;
    cogsUsd?: number | null;
    grossProfitUsd: number | null;
    operatingExpensesUsd: number | null;
    netProfitUsd?: number | null;
    customerReceivablesUsd: number | null;
    inventoryValuationUsd: number | null;
  };
  comparison?: {
    period: { from: string; to: string };
    comparePeriod: { from: string; to: string } | null;
    salesDeltaUsd: number | null;
    salesDeltaPct: number | null;
    ordersDelta: number | null;
    ordersDeltaPct: number | null;
    netProfitDeltaUsd: number | null;
    netProfitDeltaPct: number | null;
    grossMarginPct: number | null;
    netMarginPct: number | null;
    netMarginDeltaPts: number | null;
  } | null;
  businessSummary?: {
    ratios: BusinessRatiosSummary;
    expenseBreakdown: ExpenseCategoryBreakdownItem[];
    slowMovingStock: Array<{
      variantId: string;
      sku: string;
      productNameEn: string;
      productNameKm: string;
      qtyOnHand: number;
      valuationUsd: number | null;
      daysSinceLastSale: number;
    }>;
    cashFlowSummary: {
      openingTotalUsd: number;
      totalInflowUsd: number;
      totalOutflowUsd: number;
      netCashChangeUsd: number;
      closingTotalUsd: number;
      closingCashUsd: number;
      closingBankUsd: number;
      codClearing1030Usd: number;
    };
    aging: AgingBucketsSummary;
    pnlSeries: PnlTrendBucket[];
  } | null;
  decisionInsights?: BusinessDecisionInsight[];
  inventoryHealth?: {
    lowStockCount: number;
    outOfStockCount: number;
    negativeStockCount: number;
  } | null;
  courierCod: DashboardCourierCodAnalytics | null;
  courierPayoutReconciliationEnabled?: boolean;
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

type CodAlertFilterGroup =
  | 'ALL'
  | 'STUCK_FAILED'
  | 'STUCK_IN_TRANSIT'
  | 'OVERDUE_PAYOUT'
  | 'VARIANCE'
  | 'REVIEW_UNLINKED';

function toLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function matchesAlertGroup(alertType: CourierOverdueAlertType, group: CodAlertFilterGroup): boolean {
  if (group === 'ALL') return true;
  if (group === 'STUCK_FAILED') return alertType === 'STUCK_COD_FAILED';
  if (group === 'STUCK_IN_TRANSIT') return alertType === 'STUCK_COD_IN_TRANSIT';
  if (group === 'OVERDUE_PAYOUT') return alertType === 'OVERDUE_UNRECONCILED_PAYOUT';
  if (group === 'VARIANCE') return alertType === 'PAYOUT_VARIANCE';
  return (
    alertType === 'NEEDS_RESCAN' ||
    alertType === 'DRAFT_AI_REVIEW' ||
    alertType === 'UNLINKED_COD_WAYBILL'
  );
}

const WIDGET_LABELS: Record<
  DashboardWidgetConfig['id'],
  { en: string; km: string }
> = {
  kpi_sales: { en: 'Sales & Orders KPI', km: 'សង្ខេបការលក់ និងវិក្កយបត្រ' },
  kpi_profit: { en: 'Profitability, COGS & Expenses', km: 'ប្រាក់ចំណេញពិត COGS និងចំណាយ' },
  kpi_receivables_payables: {
    en: 'Receivables & Inventory Value KPI',
    km: 'បំណុលអតិថិជន និងតម្លៃស្តុក',
  },
  kpi_courier_cod: {
    en: 'Courier & COD Reconciliation KPIs',
    km: 'សូចនាករដឹកជញ្ជូន និងការផ្ទៀងផ្ទាត់ទូទាត់ពេលដឹក',
  },
  alerts_courier_cod: {
    en: 'Overdue COD & Waybill Alerts',
    km: 'ការជូនដំណឹងបញ្ញើយឺតយ៉ាវ និងប័ណ្ណដឹកជញ្ជូន',
  },
  insights_decisions: {
    en: 'Executive Decision Insights',
    km: 'ការណែនាំសម្រេចចិត្តអាជីវកម្ម',
  },
  analytics_business_trends: {
    en: 'Profit Margin, Cash Flow & Stock Trends',
    km: 'និន្នាការប្រាក់ចំណេញ លំហូរសាច់ប្រាក់ និងស្តុក',
  },
  analytics_by_product: { en: 'Top Products Analytics', km: 'ការវិភាគតាមផលិតផល' },
  analytics_by_staff: { en: 'Performance by Staff', km: 'ការវិភាគតាមបុគ្គលិក' },
};

function getAlertTypeMeta(
  alertType: CourierOverdueAlertType,
  locale: 'en' | 'km',
): { label: string; className: string } {
  switch (alertType) {
    case 'STUCK_COD_FAILED':
      return {
        label: locale === 'km' ? 'បញ្ញើបរាជ័យជាប់គាំង' : 'Stuck Failed COD',
        className:
          'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-900',
      };
    case 'STUCK_COD_IN_TRANSIT':
      return {
        label: locale === 'km' ? 'បញ្ញើកំពុងដឹកយឺត' : 'Stuck In Transit',
        className:
          'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900',
      };
    case 'OVERDUE_UNRECONCILED_PAYOUT':
      return {
        label: locale === 'km' ? 'យឺតទូទាត់ពីក្រុមហ៊ុនដឹកជញ្ជូន' : 'Overdue Payout',
        className:
          'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-900',
      };
    case 'PAYOUT_VARIANCE':
      return {
        label: locale === 'km' ? 'គម្លាតទឹកប្រាក់ទូទាត់' : 'Payout Variance',
        className:
          'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900',
      };
    case 'NEEDS_RESCAN':
      return {
        label: locale === 'km' ? 'ត្រូវស្កេនឡើងវិញ' : 'Needs Rescan',
        className:
          'bg-orange-50 text-orange-800 border-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:border-orange-900',
      };
    case 'DRAFT_AI_REVIEW':
      return {
        label: locale === 'km' ? 'ព្រាងស្វ័យប្រវត្តិរង់ចាំពិនិត្យ' : 'AI Draft Review',
        className:
          'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-900',
      };
    case 'UNLINKED_COD_WAYBILL':
      return {
        label: locale === 'km' ? 'មិនទាន់ភ្ជាប់វិក្កយបត្រ' : 'Unlinked COD Waybill',
        className:
          'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      };
  }
}

export interface DashboardPanelProps {
  onOpenSalesCourier?: (target: {
    tab: 'courierTracking' | 'codStuck';
    stuckDays?: number;
  }) => void;
  embedded?: boolean;
  sharedFromDate?: string;
  sharedToDate?: string;
  onSharedDateChange?: (from: string, to: string) => void;
  externalRefreshNonce?: number;
  externalCustomizing?: boolean;
  onExternalCustomizingChange?: (next: boolean) => void;
  onAnalyticsLoaded?: (payload: DashboardAnalyticsPayload | null) => void;
  onLayoutSourceChange?: (source: 'USER' | 'ROLE' | 'GLOBAL') => void;
}

export function DashboardPanel({
  onOpenSalesCourier,
  embedded = false,
  sharedFromDate,
  sharedToDate,
  onSharedDateChange,
  externalRefreshNonce = 0,
  externalCustomizing,
  onExternalCustomizingChange,
  onAnalyticsLoaded,
  onLayoutSourceChange,
}: DashboardPanelProps = {}) {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase7SchemaReady();

  const [widgets, setWidgets] = useState<DashboardWidgetConfig[]>([]);
  const [layoutSource, setLayoutSource] = useState<'USER' | 'ROLE' | 'GLOBAL'>('GLOBAL');
  const [analytics, setAnalytics] = useState<DashboardAnalyticsPayload | null>(null);
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [staffOptions, setStaffOptions] = useState<Array<{ id: string; label: string }>>([]);
  const [productOptions, setProductOptions] = useState<Array<{ id: string; label: string }>>([]);

  const [localFromDate, setLocalFromDate] = useState('');
  const [localToDate, setLocalToDate] = useState('');
  const fromDate = embedded ? (sharedFromDate ?? '') : localFromDate;
  const toDate = embedded ? (sharedToDate ?? '') : localToDate;
  const setDateRange = (nextFrom: string, nextTo: string) => {
    if (embedded && onSharedDateChange) {
      onSharedDateChange(nextFrom, nextTo);
    } else {
      setLocalFromDate(nextFrom);
      setLocalToDate(nextTo);
    }
  };
  const [staffId, setStaffId] = useState('');
  const [productId, setProductId] = useState('');
  const [stuckDays, setStuckDays] = useState('7');
  const [codAlertFilter, setCodAlertFilter] = useState<CodAlertFilterGroup>('ALL');

  const [localCustomizing, setLocalCustomizing] = useState(false);
  const customizing =
    embedded && externalCustomizing !== undefined ? externalCustomizing : localCustomizing;
  const setCustomizing = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(customizing) : next;
    if (embedded && onExternalCustomizingChange) {
      onExternalCustomizingChange(resolved);
    } else {
      setLocalCustomizing(resolved);
    }
  };
  const [saveScope, setSaveScope] = useState<'USER' | 'ROLE' | 'GLOBAL'>('USER');
  const [targetRoleId, setTargetRoleId] = useState('');

  const [loading, setLoading] = useState(true);
  const [savingLayout, setSavingLayout] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canManageSettings = hasPermission('settings.manage');
  const canOpenSalesHistory =
    hasPermission('pos.access') || hasPermission('cod.waybill.manage');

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
      if (stuckDays) qs.set('stuckDays', stuckDays);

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
      onLayoutSourceChange?.(layoutRes.source);
      setAnalytics(analyticsRes);
      onAnalyticsLoaded?.(analyticsRes);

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
    stuckDays,
    targetRoleId,
    toDate,
  ]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard, externalRefreshNonce]);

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
      onLayoutSourceChange?.(saveScope);
      setNotice(
        locale === 'km'
          ? 'បានរក្សាទុកការរៀបចំផ្ទាំងទិន្នន័យដោយជោគជ័យ។'
          : 'Dashboard layout saved successfully.',
      );
      setCustomizing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setSavingLayout(false);
    }
  };

  const visibleWidgets = widgets.filter((w) => w.visible).sort((a, b) => a.order - b.order);

  const colClass = (cols: 1 | 2 | 3) =>
    cols === 3 ? 'md:col-span-3' : cols === 2 ? 'md:col-span-2' : 'md:col-span-1';

  const filterInputClass =
    'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-700 dark:focus:border-teal-500 focus:ring-2 focus:ring-teal-700/15';

  return (
    <div className="space-y-6">
      {!embedded && <Phase7SchemaNotice schemaReady={schemaReady} />}

      {!embedded && (
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 [text-wrap:balance]">
              {messages.phase7.dashboardTitle}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {messages.phase7.dashboardSubtitle}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCustomizing((v) => !v)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                customizing
                  ? 'border-teal-700 bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:border-teal-700 dark:text-teal-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>
                {locale === 'km'
                  ? `កែសម្រួលផ្ទាំងទិន្នន័យ · ${layoutSource === 'USER' ? 'ផ្ទាល់ខ្លួន' : layoutSource === 'ROLE' ? 'តាមតួនាទី' : 'ទូទៅ'}`
                  : `Customize Widgets · ${layoutSource}`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void loadDashboard()}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 active:bg-teal-900 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{messages.controls.refresh}</span>
            </button>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2.5 text-xs text-red-700 dark:text-red-300"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs text-emerald-700 dark:text-emerald-300"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Period, Staff & Product Filters */}
      {embedded ? (
        <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-end gap-3 shadow-2xs">
          <label className="min-w-[180px] flex-1 space-y-1">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {locale === 'km' ? 'ត្រងតាមបុគ្គលិក' : 'Filter by Staff'}
            </span>
            <select
              value={staffId}
              onChange={(e) => setStaffId(e.target.value)}
              className={filterInputClass}
            >
              <option value="">{locale === 'km' ? 'បុគ្គលិកទាំងអស់' : 'All Staff'}</option>
              {staffOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-[200px] flex-1 space-y-1">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {locale === 'km' ? 'ត្រងតាមផលិតផល' : 'Filter by Product'}
            </span>
            <select
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              className={filterInputClass}
            >
              <option value="">{locale === 'km' ? 'ផលិតផលទាំងអស់' : 'All Products'}</option>
              {productOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          {(staffId || productId) && (
            <button
              type="button"
              onClick={() => {
                setStaffId('');
                setProductId('');
              }}
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
            >
              {locale === 'km' ? 'សម្អាតតម្រង' : 'Clear Filter'}
            </button>
          )}
        </div>
      ) : (
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(() => {
                const now = new Date();
                const todayStr = toLocalYmd(now);
                const d7 = new Date(now);
                d7.setDate(d7.getDate() - 6);
                const d30 = new Date(now);
                d30.setDate(d30.getDate() - 29);
                const monthStart = `${todayStr.slice(0, 8)}01`;
                const presets: Array<{ key: string; label: string; from: string; to: string }> = [
                  { key: 'ALL', label: locale === 'km' ? 'ទាំងអស់' : 'All Time', from: '', to: '' },
                  { key: 'TODAY', label: locale === 'km' ? 'ថ្ងៃនេះ' : 'Today', from: todayStr, to: todayStr },
                  { key: '7D', label: locale === 'km' ? '៧ ថ្ងៃ' : '7D', from: toLocalYmd(d7), to: todayStr },
                  { key: '30D', label: locale === 'km' ? '៣០ ថ្ងៃ' : '30D', from: toLocalYmd(d30), to: todayStr },
                  { key: 'MONTH', label: locale === 'km' ? 'ខែនេះ' : 'This Month', from: monthStart, to: todayStr },
                ];
                return presets.map((p) => {
                  const active = fromDate === p.from && toDate === p.to;
                  return (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setDateRange(p.from, p.to)}
                      className={`min-h-[30px] px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'border-teal-700 bg-teal-700 text-white'
                          : 'border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-teal-600'
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                });
              })()}
            </div>
            {(fromDate || toDate || staffId || productId) && (
              <button
                type="button"
                onClick={() => {
                  setDateRange('', '');
                  setStaffId('');
                  setProductId('');
                }}
                className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
              >
                {locale === 'km' ? 'កំណត់តម្រងឡើងវិញ' : 'Reset filters'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <label className="space-y-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From Date'}
              </span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setDateRange(e.target.value, toDate)}
                className={filterInputClass}
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {locale === 'km' ? 'ដល់ថ្ងៃ' : 'To Date'}
              </span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setDateRange(fromDate, e.target.value)}
                className={filterInputClass}
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {locale === 'km' ? 'បុគ្គលិក' : 'Staff'}
              </span>
              <select
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
                className={filterInputClass}
              >
                <option value="">{locale === 'km' ? 'បុគ្គលិកទាំងអស់' : 'All Staff'}</option>
                {staffOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {locale === 'km' ? 'ផលិតផល' : 'Product'}
              </span>
              <select
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
                className={filterInputClass}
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
        </div>
      )}

      {/* Widget Customization Panel */}
      {customizing && (
        <section className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-teal-500/40 dark:border-teal-700/60 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {locale === 'km'
                ? 'ប្ដូរទំហំ លំដាប់ និងការបង្ហាញផ្ទាំងទិន្នន័យ'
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
                    <option value="USER">
                      {locale === 'km' ? 'ប្លង់ផ្ទាល់ខ្លួនរបស់ខ្ញុំ' : 'My Personal Layout'}
                    </option>
                    <option value="ROLE">
                      {locale === 'km' ? 'ប្លង់លំនាំដើមតាមតួនាទី' : 'Role Default Layout'}
                    </option>
                    <option value="GLOBAL">
                      {locale === 'km' ? 'ប្លង់លំនាំដើមទូទាំងប្រព័ន្ធ' : 'Global Default Layout'}
                    </option>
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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{messages.controls.save}</span>
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            {widgets.map((w, idx) => (
              <div
                key={w.id}
                className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs bg-white dark:bg-slate-900"
              >
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => toggleWidgetVisible(w.id)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                      w.visible
                        ? 'border-teal-300 bg-teal-50 text-teal-800 dark:bg-teal-950/40 dark:border-teal-800 dark:text-teal-300'
                        : 'border-slate-200 bg-slate-100 text-slate-500 dark:bg-slate-800 dark:border-slate-700'
                    }`}
                  >
                    {w.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                    <span>
                      {w.visible
                        ? locale === 'km'
                          ? 'បង្ហាញ'
                          : 'Shown'
                        : locale === 'km'
                          ? 'លាក់'
                          : 'Hidden'}
                    </span>
                  </button>
                  <span className="font-medium text-slate-800 dark:text-slate-200">
                    {locale === 'km' ? WIDGET_LABELS[w.id].km : WIDGET_LABELS[w.id].en}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden">
                    {([1, 2, 3] as const).map((cols) => (
                      <button
                        key={cols}
                        type="button"
                        onClick={() => setWidgetCols(w.id, cols)}
                        className={`px-2 py-1 text-[11px] cursor-pointer transition-colors ${
                          w.cols === cols
                            ? 'bg-teal-700 text-white font-semibold'
                            : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {locale === 'km' ? `${cols} ជួរឈរ` : `${cols} Col`}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveWidget(idx, -1)}
                    className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    aria-label={locale === 'km' ? 'រំកិលឡើង' : 'Move up'}
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === widgets.length - 1}
                    onClick={() => moveWidget(idx, 1)}
                    className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    aria-label={locale === 'km' ? 'រំកិលចុះ' : 'Move down'}
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Initial Loading Skeletons */}
      {loading && !analytics ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4" aria-busy="true">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 animate-pulse"
            >
              <div className="h-3 w-28 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-7 w-36 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-3 w-24 rounded bg-slate-100 dark:bg-slate-800/70" />
            </div>
          ))}
        </div>
      ) : (
        /* Widgets Grid */
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {visibleWidgets.map((w) => {
            if (w.id === 'kpi_sales') {
              return (
                <div
                  key={w.id}
                  className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-3`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      {locale === 'km' ? WIDGET_LABELS.kpi_sales.km : WIDGET_LABELS.kpi_sales.en}
                    </p>
                    <TrendingUp className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                  </div>
                  {analytics?.permissions.canSales ? (
                    <div className="space-y-1.5">
                      <p className="text-2xl font-bold tabular-nums tracking-tight text-slate-900 dark:text-slate-100">
                        {formatMoney(analytics.kpis.totalSalesUsd ?? 0, 'USD')}
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        <span>
                          {analytics.kpis.invoiceCount ?? 0}{' '}
                          {locale === 'km' ? 'វិក្កយបត្រសកម្ម' : 'Active Invoices'}
                        </span>
                        {analytics.comparison?.salesDeltaUsd !== null &&
                          analytics.comparison?.salesDeltaUsd !== undefined && (
                            <DeltaBadgeText
                              delta={analytics.comparison.salesDeltaUsd}
                              deltaPct={analytics.comparison.salesDeltaPct}
                              higherIsBetter={true}
                              locale={locale}
                            />
                          )}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      {locale === 'km' ? 'គ្មានសិទ្ធិមើលទិន្នន័យលក់' : 'Restricted by role permissions'}
                    </p>
                  )}
                </div>
              );
            }

            if (w.id === 'kpi_profit') {
              const salesTotal = analytics?.kpis.totalSalesUsd ?? 0;
              const grossUsd = analytics?.kpis.grossProfitUsd ?? 0;
              const expUsd = analytics?.kpis.operatingExpensesUsd ?? 0;
              const cogsUsd =
                analytics?.kpis.cogsUsd ?? Math.max(0, salesTotal - grossUsd);
              const netProfitUsd = analytics?.kpis.netProfitUsd ?? grossUsd - expUsd;
              const grossMarginPct = salesTotal > 0 ? (grossUsd / salesTotal) * 100 : 0;
              const netMarginPct = salesTotal > 0 ? (netProfitUsd / salesTotal) * 100 : 0;

              return (
                <div
                  key={w.id}
                  className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-3`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      {locale === 'km' ? WIDGET_LABELS.kpi_profit.km : WIDGET_LABELS.kpi_profit.en}
                    </p>
                    <Wallet
                      className={`w-4 h-4 shrink-0 ${
                        netProfitUsd < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    />
                  </div>
                  {analytics?.permissions.canFinance ? (
                    <div className="space-y-2 tabular-nums">
                      <div>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            {locale === 'km' ? 'ប្រាក់ចំណេញសុទ្ធ (Net)' : 'Net Profit'}
                          </span>
                          <span
                            className={`text-[11px] font-semibold ${
                              netProfitUsd < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {netMarginPct.toFixed(1)}% {locale === 'km' ? 'អត្រា' : 'margin'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <p
                            className={`text-2xl font-bold tracking-tight ${
                              netProfitUsd < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {formatMoney(netProfitUsd, 'USD')}
                          </p>
                          {analytics.comparison?.netProfitDeltaUsd !== null &&
                            analytics.comparison?.netProfitDeltaUsd !== undefined && (
                              <DeltaBadgeText
                                delta={analytics.comparison.netProfitDeltaUsd}
                                deltaPct={analytics.comparison.netProfitDeltaPct}
                                higherIsBetter={true}
                                locale={locale}
                              />
                            )}
                        </div>
                      </div>

                      <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-500 dark:text-slate-400">
                            {locale === 'km' ? 'ប្រាក់ចំណេញដុល' : 'Gross Profit'}
                          </span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {formatMoney(grossUsd, 'USD')} ({grossMarginPct.toFixed(1)}%)
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-500 dark:text-slate-400">
                            {locale === 'km' ? 'ដើមទុនទំនិញ (COGS)' : 'COGS'}
                          </span>
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            {formatMoney(cogsUsd, 'USD')}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-500 dark:text-slate-400">
                            {locale === 'km' ? 'ចំណាយប្រតិបត្តិការ' : 'Operating Expenses'}
                          </span>
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            {formatMoney(expUsd, 'USD')}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      {locale === 'km'
                        ? 'ត្រូវការសិទ្ធិមើលរបាយការណ៍'
                        : 'Requires reports.view permission'}
                    </p>
                  )}
                </div>
              );
            }

            if (w.id === 'kpi_receivables_payables') {
              const health = analytics?.inventoryHealth;
              return (
                <div
                  key={w.id}
                  className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-3`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      {locale === 'km'
                        ? WIDGET_LABELS.kpi_receivables_payables.km
                        : WIDGET_LABELS.kpi_receivables_payables.en}
                    </p>
                    <Package className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                  </div>
                  <div className="space-y-2 text-xs tabular-nums">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">
                        {locale === 'km' ? 'បំណុលអតិថិជន' : 'Customer Receivables'}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {analytics?.permissions.canSales
                          ? formatMoney(analytics.kpis.customerReceivablesUsd ?? 0, 'USD')
                          : '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                      <span className="text-slate-500 dark:text-slate-400">
                        {locale === 'km' ? 'តម្លៃស្តុក (ឃ្លាំងធំ)' : 'Inventory Value (WH-MAIN)'}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {analytics?.permissions.canInventory
                          ? formatMoney(analytics.kpis.inventoryValuationUsd ?? 0, 'USD')
                          : '—'}
                      </span>
                    </div>
                    {analytics?.permissions.canInventory && health && (
                      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-slate-100 dark:border-slate-800 text-[11px]">
                        <span className="text-slate-500 dark:text-slate-400">
                          {locale === 'km' ? 'សុខភាពស្តុក' : 'Stock Alerts'}
                        </span>
                        <span className="font-semibold flex items-center gap-2">
                          <span
                            className={
                              health.lowStockCount > 0
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {locale === 'km'
                              ? `ជិតអស់ ${health.lowStockCount}`
                              : `Low ${health.lowStockCount}`}
                          </span>
                          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                            ·
                          </span>
                          <span
                            className={
                              health.outOfStockCount > 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {locale === 'km'
                              ? `អស់ ${health.outOfStockCount}`
                              : `Out ${health.outOfStockCount}`}
                          </span>
                          {health.negativeStockCount > 0 && (
                            <>
                              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                                ·
                              </span>
                              <span className="text-red-700 dark:text-red-400 font-bold">
                                {locale === 'km'
                                  ? `ខុសប្រក្រតី ${health.negativeStockCount}`
                                  : `Anomaly ${health.negativeStockCount}`}
                              </span>
                            </>
                          )}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            }

            if (w.id === 'kpi_courier_cod') {
              const c = analytics?.courierCod;
              const varianceKhr = c?.kpis.feeVarianceKhr ?? 0;
              return (
                <div
                  key={w.id}
                  className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Truck className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {messages.phase7.courierCodWidgetTitle}
                      </h2>
                    </div>
                    {canOpenSalesHistory && onOpenSalesCourier && (
                      <button
                        type="button"
                        onClick={() => onOpenSalesCourier({ tab: 'courierTracking' })}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 cursor-pointer whitespace-nowrap"
                      >
                        <span>{messages.phase7.courierOpenWaybillsBtn}</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {!analytics?.permissions.canCourierCod ? (
                    <p className="text-xs text-slate-400">
                      {locale === 'km'
                        ? 'គ្មានសិទ្ធិមើលទិន្នន័យដឹកជញ្ជូន និងបញ្ញើទូទាត់ពេលដឹកទេ'
                        : 'Requires pos.access, cod.waybill.manage, or reports.view permission'}
                    </p>
                  ) : (
                    <>
                      {c?.schemaPending && (
                        <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-[11px] text-amber-800 dark:text-amber-200">
                          {locale === 'km'
                            ? 'តារាងតាមដានការដឹកជញ្ជូនមិនទាន់បានបង្កើតក្នុងមូលដ្ឋានទិន្នន័យទេ — កំពុងបង្ហាញតែបញ្ញើជាប់គាំងពីវិក្កយបត្រលក់។'
                            : 'Courier tracking tables are not yet applied in Supabase — showing stuck COD orders from sales only.'}
                        </div>
                      )}
                      {analytics?.courierPayoutReconciliationEnabled ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                          <div className="p-3.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {messages.phase7.courierTotalShipments}
                            </p>
                            <p className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                              {c?.kpis.totalShipments ?? 0}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {c?.kpis.codShipmentCount ?? 0}{' '}
                              {locale === 'km' ? 'ទូទាត់ពេលដឹក' : 'COD'} ·{' '}
                              {c?.kpis.prepaidShipmentCount ?? 0}{' '}
                              {locale === 'km' ? 'បង់មុន' : 'Prepaid'}
                            </p>
                          </div>

                          <div className="p-3.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {messages.phase7.courierOpenCod}
                            </p>
                            <p className="text-xl font-bold tabular-nums text-amber-700 dark:text-amber-400">
                              {formatMoney(c?.kpis.openCodReceivableKhr ?? 0, 'KHR')}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {c?.kpis.openCodReceivableCount ?? 0}{' '}
                              {locale === 'km' ? 'ប័ណ្ណមិនទាន់ទូទាត់' : 'unreconciled'} ·{' '}
                              {c?.kpis.stuckCodCount ?? 0}{' '}
                              {locale === 'km' ? 'ជាប់គាំង' : 'stuck'}
                            </p>
                          </div>

                          <div className="p-3.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {messages.phase7.courierSettledNet}
                            </p>
                            <p className="text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                              {formatMoney(c?.kpis.settledNetPayoutKhr ?? 0, 'KHR')}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {c?.kpis.settledShipmentCount ?? 0}{' '}
                              {locale === 'km' ? 'ប័ណ្ណរួចរាល់' : 'settled'} ·{' '}
                              {c?.kpis.payoutBatchCount ?? 0}{' '}
                              {locale === 'km' ? 'បាច់' : 'batches'} (
                              {formatMoney(c?.kpis.batchSettledUsd ?? 0, 'USD')})
                            </p>
                            {(c?.kpis.writtenOffCount ?? 0) > 0 && (
                              <p className="text-[11px] text-amber-700 dark:text-amber-300 tabular-nums">
                                {locale === 'km'
                                  ? `មិនរាប់បញ្ចូលការលុបចោល៖ ${c?.kpis.writtenOffCount ?? 0} ប័ណ្ណ (${formatMoney(c?.kpis.writtenOffUsd ?? 0, 'USD')})`
                                  : `Excludes ${c?.kpis.writtenOffCount ?? 0} write-off(s) (${formatMoney(c?.kpis.writtenOffUsd ?? 0, 'USD')})`}
                              </p>
                            )}
                          </div>

                          <div className="p-3.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {messages.phase7.courierFeesVariance}
                            </p>
                            <p
                              className={`text-xl font-bold tabular-nums ${
                                varianceKhr !== 0 || (c?.kpis.varianceFlaggedCount ?? 0) > 0
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {varianceKhr > 0 ? '+' : ''}
                              {formatMoney(varianceKhr, 'KHR')}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {locale === 'km' ? 'ប៉ាន់ស្មាន' : 'Exp'}:{' '}
                              {formatMoney(c?.kpis.expectedCourierFeeKhr ?? 0, 'KHR')} ·{' '}
                              {c?.kpis.varianceFlaggedCount ?? 0}{' '}
                              {locale === 'km' ? 'គម្លាត' : 'flagged'}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                          <div className="p-3.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {messages.phase7.courierTotalShipments}
                            </p>
                            <p className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                              {c?.kpis.totalShipments ?? 0}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {c?.kpis.codShipmentCount ?? 0}{' '}
                              {locale === 'km' ? 'ទូទាត់ពេលដឹក' : 'COD'} ·{' '}
                              {c?.kpis.prepaidShipmentCount ?? 0}{' '}
                              {locale === 'km' ? 'បង់មុន' : 'Prepaid'}
                            </p>
                          </div>

                          <div className="p-3.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {messages.phase7.courierNoWaybillCount}
                            </p>
                            <p
                              className={`text-xl font-bold tabular-nums ${
                                (c?.kpis.noWaybillCount ?? 0) > 0
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {c?.kpis.noWaybillCount ?? 0}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {messages.phase5.noWaybillYetBadge}
                            </p>
                          </div>

                          <div className="p-3.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {messages.phase7.courierOpenCod}
                            </p>
                            <p className="text-xl font-bold tabular-nums text-amber-700 dark:text-amber-400">
                              {formatMoney(c?.kpis.openCodReceivableKhr ?? 0, 'KHR')}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {c?.kpis.openCodReceivableCount ?? 0}{' '}
                              {locale === 'km' ? 'បញ្ញើកំពុងដំណើរការ' : 'open'} ·{' '}
                              {c?.kpis.stuckCodCount ?? 0}{' '}
                              {locale === 'km' ? 'ជាប់គាំង' : 'stuck'}
                            </p>
                          </div>

                          <div className="p-3.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {messages.phase5.codFilterReceived}
                            </p>
                            <p className="text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                              {c?.kpis.settledShipmentCount ?? 0}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {formatMoney(c?.kpis.settledNetPayoutKhr ?? 0, 'KHR')}
                            </p>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            }

            if (w.id === 'alerts_courier_cod') {
              const alerts = analytics?.courierCod?.alerts;
              const kpis = analytics?.courierCod?.kpis;
              return (
                <div
                  key={w.id}
                  className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <AlertTriangle
                        className={`w-4 h-4 shrink-0 ${
                          (alerts?.highCount ?? 0) > 0
                            ? 'text-red-600 dark:text-red-400'
                            : (alerts?.totalAlertCount ?? 0) > 0
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      />
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {messages.phase7.courierAlertsWidgetTitle}
                      </h2>
                      {analytics?.permissions.canCourierCod && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                          {alerts?.totalAlertCount ?? 0}
                        </span>
                      )}
                    </div>

                    {analytics?.permissions.canCourierCod && (
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                          <span>{messages.phase7.courierStuckDaysLabel}:</span>
                          <select
                            value={stuckDays}
                            onChange={(e) => setStuckDays(e.target.value)}
                            className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-[11px] font-medium text-slate-800 dark:text-slate-100"
                          >
                            <option value="3">3</option>
                            <option value="7">7</option>
                            <option value="14">14</option>
                            <option value="30">30</option>
                          </select>
                        </label>
                        {canOpenSalesHistory && onOpenSalesCourier && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenSalesCourier({
                                tab: 'codStuck',
                                stuckDays: Number.parseInt(stuckDays, 10) || 7,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                          >
                            <span>{messages.phase7.courierOpenStuckBtn}</span>
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {!analytics?.permissions.canCourierCod ? (
                    <p className="text-xs text-slate-400">
                      {locale === 'km'
                        ? 'គ្មានសិទ្ធិមើលការជូនដំណឹងបញ្ញើទូទាត់ពេលដឹកទេ'
                        : 'Restricted by role permissions'}
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs tabular-nums">
                        <button
                          type="button"
                          onClick={() =>
                            setCodAlertFilter((prev) =>
                              prev === 'STUCK_FAILED' ? 'ALL' : 'STUCK_FAILED',
                            )
                          }
                          className={`text-left px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                            codAlertFilter === 'STUCK_FAILED'
                              ? 'border-red-600 ring-2 ring-red-500/25 bg-red-100/70 dark:bg-red-950/60'
                              : 'border-red-200/80 dark:border-red-900/60 bg-red-50/60 dark:bg-red-950/30 hover:border-red-400'
                          }`}
                        >
                          <p className="text-[11px] text-red-700 dark:text-red-300">
                            {locale === 'km' ? 'បរាជ័យជាប់គាំង' : 'Stuck Failed'}
                          </p>
                          <p className="text-base font-bold text-red-800 dark:text-red-200">
                            {alerts?.stuckFailedCount ?? 0}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCodAlertFilter((prev) =>
                              prev === 'STUCK_IN_TRANSIT' ? 'ALL' : 'STUCK_IN_TRANSIT',
                            )
                          }
                          className={`text-left px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                            codAlertFilter === 'STUCK_IN_TRANSIT'
                              ? 'border-amber-600 ring-2 ring-amber-500/25 bg-amber-100/70 dark:bg-amber-950/60'
                              : 'border-amber-200/80 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/30 hover:border-amber-400'
                          }`}
                        >
                          <p className="text-[11px] text-amber-800 dark:text-amber-300">
                            {locale === 'km' ? 'កំពុងដឹកយឺត' : 'Stuck In Transit'}
                          </p>
                          <p className="text-base font-bold text-amber-900 dark:text-amber-200">
                            {alerts?.stuckInTransitCount ?? 0}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCodAlertFilter((prev) =>
                              prev === 'OVERDUE_PAYOUT' ? 'ALL' : 'OVERDUE_PAYOUT',
                            )
                          }
                          className={`text-left px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                            codAlertFilter === 'OVERDUE_PAYOUT'
                              ? 'border-rose-600 ring-2 ring-rose-500/25 bg-rose-100/70 dark:bg-rose-950/60'
                              : 'border-rose-200/80 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/30 hover:border-rose-400'
                          }`}
                        >
                          <p className="text-[11px] text-rose-700 dark:text-rose-300">
                            {locale === 'km' ? 'យឺតទូទាត់' : 'Overdue Payout'}
                          </p>
                          <p className="text-base font-bold text-rose-800 dark:text-rose-200">
                            {alerts?.overdueUnreconciledCount ?? 0}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCodAlertFilter((prev) => (prev === 'VARIANCE' ? 'ALL' : 'VARIANCE'))
                          }
                          className={`text-left px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                            codAlertFilter === 'VARIANCE'
                              ? 'border-amber-600 ring-2 ring-amber-500/25 bg-amber-100/60 dark:bg-amber-950/50'
                              : 'border-amber-200/80 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20 hover:border-amber-400'
                          }`}
                        >
                          <p className="text-[11px] text-amber-800 dark:text-amber-300">
                            {locale === 'km' ? 'គម្លាតទឹកប្រាក់' : 'Variance'}
                          </p>
                          <p className="text-base font-bold text-amber-900 dark:text-amber-200">
                            {alerts?.varianceCount ?? 0}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCodAlertFilter((prev) =>
                              prev === 'REVIEW_UNLINKED' ? 'ALL' : 'REVIEW_UNLINKED',
                            )
                          }
                          className={`text-left px-3 py-2 rounded-lg border transition-colors cursor-pointer col-span-2 sm:col-span-1 ${
                            codAlertFilter === 'REVIEW_UNLINKED'
                              ? 'border-teal-600 ring-2 ring-teal-500/25 bg-teal-50/70 dark:bg-teal-950/40'
                              : 'border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50 hover:border-slate-400'
                          }`}
                        >
                          <p className="text-[11px] text-slate-600 dark:text-slate-400">
                            {locale === 'km' ? 'ពិនិត្យ / មិនទាន់ភ្ជាប់' : 'Review / Unlinked'}
                          </p>
                          <p className="text-base font-bold text-slate-900 dark:text-slate-100">
                            {alerts?.reviewOrUnlinkedCount ?? 0}
                          </p>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {(kpis?.stuckCodAtRiskUsd ?? 0) > 0 ? (
                          <p className="text-[11px] text-red-700 dark:text-red-300 tabular-nums">
                            {locale === 'km'
                              ? 'ហានិភ័យទឹកប្រាក់ជាប់គាំងសរុប៖ '
                              : 'Total stuck COD balance at risk: '}
                            <span className="font-semibold">
                              {formatMoney(kpis?.stuckCodAtRiskUsd ?? 0, 'USD')}
                            </span>
                          </p>
                        ) : (
                          <span />
                        )}
                        {codAlertFilter !== 'ALL' && (
                          <button
                            type="button"
                            onClick={() => setCodAlertFilter('ALL')}
                            className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                          >
                            {locale === 'km' ? 'បង្ហាញការជូនដំណឹងទាំងអស់' : 'Show all alerts'}
                          </button>
                        )}
                      </div>

                      {(() => {
                        const allItems = alerts?.items ?? [];
                        const filteredItems = allItems.filter((item) =>
                          matchesAlertGroup(item.alertType, codAlertFilter),
                        );
                        if (allItems.length === 0) {
                          return (
                            <div className="py-5 px-3 rounded-lg bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/50 flex items-center justify-center gap-2 text-xs text-emerald-800 dark:text-emerald-300">
                              <CheckCircle2 className="w-4 h-4 shrink-0" />
                              <span>{messages.phase7.courierAlertsEmpty}</span>
                            </div>
                          );
                        }
                        if (filteredItems.length === 0) {
                          return (
                            <div className="py-4 px-3 rounded-lg bg-slate-50 dark:bg-slate-950/40 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500 dark:text-slate-400">
                              {locale === 'km'
                                ? 'គ្មានបញ្ញើជាប់គាំងក្នុងប្រភេទតម្រងនេះទេ។'
                                : 'No alerts match this filter category.'}
                            </div>
                          );
                        }
                        return (
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs text-left">
                              <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                                <tr>
                                  <th className="py-2 pr-3 font-semibold">
                                    {locale === 'km' ? 'ប្រភេទបញ្ហា' : 'Alert'}
                                  </th>
                                  <th className="py-2 pr-3 font-semibold">
                                    {locale === 'km' ? 'វិក្កយបត្រ / លេខប័ណ្ណដឹក' : 'Invoice / AWB'}
                                  </th>
                                  <th className="py-2 pr-3 font-semibold">
                                    {locale === 'km' ? 'អតិថិជន' : 'Customer'}
                                  </th>
                                  <th className="py-2 pr-3 text-right font-semibold">
                                    {locale === 'km' ? 'អាយុ' : 'Age'}
                                  </th>
                                  <th className="py-2 pr-2 text-right font-semibold">
                                    {locale === 'km' ? 'ទឹកប្រាក់' : 'Amount'}
                                  </th>
                                  {canOpenSalesHistory && onOpenSalesCourier && (
                                    <th className="py-2 text-right font-semibold">
                                      {locale === 'km' ? 'ដោះស្រាយ' : 'Open'}
                                    </th>
                                  )}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 tabular-nums">
                                {filteredItems.map((item) => {
                                  const meta = getAlertTypeMeta(item.alertType, locale);
                                  const jumpToStuck =
                                    item.alertType === 'STUCK_COD_FAILED' ||
                                    item.alertType === 'STUCK_COD_IN_TRANSIT';
                                  return (
                                    <tr
                                      key={item.alertKey}
                                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                                    >
                                      <td className="py-2.5 pr-3">
                                        <span
                                          className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium whitespace-nowrap ${meta.className}`}
                                        >
                                          {meta.label}
                                        </span>
                                      </td>
                                      <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-700 dark:text-slate-200">
                                        <div>{item.invoiceNumber ?? '—'}</div>
                                        {item.awbNumber && (
                                          <div className="text-slate-500 dark:text-slate-400">
                                            {item.awbNumber}
                                          </div>
                                        )}
                                      </td>
                                      <td className="py-2.5 pr-3 text-slate-800 dark:text-slate-200">
                                        <div>{item.customerOrRecipient}</div>
                                        {item.courierName && (
                                          <div className="text-[11px] text-slate-400">
                                            {item.courierName}
                                          </div>
                                        )}
                                      </td>
                                      <td className="py-2.5 pr-3 text-right font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                                        {item.ageDays}
                                        {locale === 'km' ? ' ថ្ងៃ' : 'd'}
                                      </td>
                                      <td className="py-2.5 pr-2 text-right font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                        {item.amountKhr > 0
                                          ? formatMoney(item.amountKhr, 'KHR')
                                          : item.amountUsd > 0
                                            ? formatMoney(item.amountUsd, 'USD')
                                            : '—'}
                                      </td>
                                      {canOpenSalesHistory && onOpenSalesCourier && (
                                        <td className="py-2.5 text-right whitespace-nowrap">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              onOpenSalesCourier({
                                                tab: jumpToStuck ? 'codStuck' : 'courierTracking',
                                                stuckDays: Number.parseInt(stuckDays, 10) || 7,
                                              })
                                            }
                                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 cursor-pointer"
                                          >
                                            <span>{locale === 'km' ? 'បើក' : 'Go'}</span>
                                            <ArrowUpRight className="w-3 h-3" />
                                          </button>
                                        </td>
                                      )}
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        );
                      })()}
                    </>
                  )}
                </div>
              );
            }

            if (w.id === 'insights_decisions') {
              return (
                <div
                  key={w.id}
                  className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {messages.businessInsights.widgetInsightsTitle}
                      </h2>
                    </div>
                    {analytics?.comparison?.comparePeriod && (
                      <span className="text-[11px] font-mono tabular-nums text-slate-500">
                        {analytics.comparison.period.from}..{analytics.comparison.period.to} vs{' '}
                        {analytics.comparison.comparePeriod.from}..{analytics.comparison.comparePeriod.to}
                      </span>
                    )}
                  </div>
                  {!analytics?.permissions.canFinance ? (
                    <p className="text-xs text-slate-400">
                      {locale === 'km'
                        ? 'ត្រូវការសិទ្ធិមើលរបាយការណ៍ហិរញ្ញវត្ថុដើម្បីមើលការណែនាំចំណេញ និងសាច់ប្រាក់'
                        : 'Requires reports.view permission to view profitability and cash decision insights.'}
                    </p>
                  ) : (
                    <DecisionInsightsList
                      insights={analytics.decisionInsights ?? []}
                      locale={locale}
                      maxItems={4}
                    />
                  )}
                </div>
              );
            }

            if (w.id === 'analytics_business_trends') {
              const bs = analytics?.businessSummary;
              const chartSeries: ChartSeriesSpec[] = analytics?.permissions.canFinance && bs
                ? [
                    { id: 'netRevenueUsd', labelEn: 'Net Revenue', labelKm: 'ចំណូលសុទ្ធ', color: '#087F75' },
                    { id: 'netProfitUsd', labelEn: 'Net Profit', labelKm: 'ចំណេញសុទ្ធ', color: '#16A34A' },
                    {
                      id: 'prevRevenueUsd',
                      labelEn: 'Prev Revenue',
                      labelKm: 'ចំណូលគ្រាមុន',
                      color: '#64748B',
                      dashed: true,
                    },
                  ]
                : [{ id: 'salesUsd', labelEn: 'Sales', labelKm: 'ការលក់', color: '#087F75' }];

              const chartData: ChartDataPoint[] =
                analytics?.permissions.canFinance && bs
                  ? bs.pnlSeries.map((pt) => ({
                      bucketKey: pt.bucketKey,
                      labelEn: pt.labelEn,
                      labelKm: pt.labelKm,
                      compareLabelEn: pt.previous?.labelEn,
                      compareLabelKm: pt.previous?.labelKm,
                      count: pt.orderCount,
                      values: {
                        netRevenueUsd: pt.netRevenueUsd,
                        netProfitUsd: pt.netProfitUsd,
                        ...(pt.previous ? { prevRevenueUsd: pt.previous.netRevenueUsd } : {}),
                      },
                    }))
                  : (analytics?.byPeriod ?? []).map((pt) => ({
                      bucketKey: pt.date,
                      labelEn: pt.date.slice(5),
                      labelKm: pt.date.slice(5),
                      count: pt.orders,
                      values: { salesUsd: pt.salesUsd },
                    }));

              return (
                <div
                  key={w.id}
                  className={`${colClass(w.cols)} p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {messages.businessInsights.widgetTrendsTitle}
                    </h2>
                    {analytics?.permissions.canFinance && bs && (
                      <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        <span>
                          {messages.businessInsights.grossMarginLabel}:{' '}
                          <strong>{bs.ratios.grossMarginPct.toFixed(1)}%</strong>
                        </span>
                        <span className="text-slate-300 dark:text-slate-700">·</span>
                        <span>
                          {messages.businessInsights.cashRunwayLabel}:{' '}
                          <strong>
                            {bs.ratios.cashRunwayDays !== null
                              ? `${bs.ratios.cashRunwayDays}d`
                              : messages.businessInsights.healthyNa}
                          </strong>
                        </span>
                        <span className="text-slate-300 dark:text-slate-700">·</span>
                        <span className={bs.ratios.slowMovingStockCount > 0 ? 'text-amber-700 dark:text-amber-400' : ''}>
                          {locale === 'km' ? 'ស្តុកកកស្ទះ' : 'Slow Stock'}:{' '}
                          <strong>
                            {bs.ratios.slowMovingStockCount} ({formatMoney(bs.ratios.slowMovingStockValueUsd, 'USD')})
                          </strong>
                        </span>
                      </div>
                    )}
                  </div>

                  {analytics?.permissions.canSales ? (
                    <div className="space-y-4">
                      <TrendComparisonChart
                        title={
                          analytics.permissions.canFinance && bs
                            ? messages.businessInsights.pnlTrendTitle
                            : locale === 'km'
                              ? 'ការលក់តាមកាលបរិច្ឆេទ'
                              : 'Sales by Period'
                        }
                        data={chartData}
                        series={chartSeries}
                        locale={locale}
                        defaultChartType="line"
                      />

                      {analytics.permissions.canFinance && bs && (
                        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-5 text-xs tabular-nums">
                          <div className="space-y-1.5">
                            <p className="font-semibold text-slate-800 dark:text-slate-200">
                              {locale === 'km' ? 'សង្ខេបលំហូរសាច់ប្រាក់ (1010+1020)' : 'Cash & Bank Flow (1010+1020)'}
                            </p>
                            <div className="flex justify-between text-slate-500 dark:text-slate-400">
                              <span>{locale === 'km' ? 'សាច់ប្រាក់ចូល / ចេញ' : 'Inflow / Outflow'}</span>
                              <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                                +{formatMoney(bs.cashFlowSummary.totalInflowUsd, 'USD')} / -
                                {formatMoney(bs.cashFlowSummary.totalOutflowUsd, 'USD')}
                              </span>
                            </div>
                            <div className="flex justify-between text-slate-500 dark:text-slate-400">
                              <span>{locale === 'km' ? 'សមតុល្យចុងគ្រា' : 'Closing Balance'}</span>
                              <span className="font-mono font-semibold text-teal-700 dark:text-teal-400">
                                {formatMoney(bs.cashFlowSummary.closingTotalUsd, 'USD')}
                              </span>
                            </div>
                          </div>

                          <div className="space-y-1.5 md:border-l md:border-slate-200 dark:md:border-slate-800 md:pl-5">
                            <p className="font-semibold text-slate-800 dark:text-slate-200">
                              {locale === 'km' ? 'អាយុបំណុល និង COD 1030' : 'Receivables Aging & COD 1030'}
                            </p>
                            <div className="flex justify-between text-slate-500 dark:text-slate-400">
                              <span>{locale === 'km' ? 'បំណុលហួស ៣១+ ថ្ងៃ' : 'Overdue 31+ Days'}</span>
                              <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                                {formatMoney(
                                  bs.aging.overdue31To60Usd + bs.aging.overdue61PlusUsd,
                                  'USD',
                                )}
                              </span>
                            </div>
                            <div className="flex justify-between text-slate-500 dark:text-slate-400">
                              <span>{locale === 'km' ? 'រយៈពេលប្រមូលបំណុល (DSO)' : 'Receivable Days (DSO)'}</span>
                              <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                                {bs.ratios.arDaysDso ?? 0}d · COD 1030 {formatMoney(bs.cashFlowSummary.codClearing1030Usd, 'USD')}
                              </span>
                            </div>
                          </div>

                          <div className="space-y-1.5 md:border-l md:border-slate-200 dark:md:border-slate-800 md:pl-5">
                            <p className="font-semibold text-slate-800 dark:text-slate-200">
                              {locale === 'km' ? 'ចំណាយខ្ពស់ និងស្តុកកកស្ទះ' : 'Top Expenses & Slow Stock'}
                            </p>
                            <div className="flex justify-between text-slate-500 dark:text-slate-400">
                              <span className="truncate pr-2">
                                {bs.expenseBreakdown[0]
                                  ? locale === 'km'
                                    ? bs.expenseBreakdown[0].nameKm
                                    : bs.expenseBreakdown[0].nameEn
                                  : locale === 'km'
                                    ? 'គ្មានចំណាយធំ'
                                    : 'Top Expense'}
                              </span>
                              <span className="font-mono font-medium text-rose-600 dark:text-rose-400 shrink-0">
                                {bs.expenseBreakdown[0]
                                  ? `${formatMoney(bs.expenseBreakdown[0].amountUsd, 'USD')} (${bs.expenseBreakdown[0].sharePct.toFixed(0)}%)`
                                  : '—'}
                              </span>
                            </div>
                            <div className="flex justify-between text-slate-500 dark:text-slate-400">
                              <span>{locale === 'km' ? 'ស្តុកកកស្ទះ (>=៦០ថ្ងៃ)' : 'Slow Stock (>=60d)'}</span>
                              <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                                {bs.ratios.slowMovingStockCount} SKUs ·{' '}
                                {formatMoney(bs.ratios.slowMovingStockValueUsd, 'USD')}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      {locale === 'km' ? 'គ្មានសិទ្ធិមើលទិន្នន័យនេះទេ។' : 'Restricted by role permissions.'}
                    </p>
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
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {locale === 'km'
                      ? WIDGET_LABELS.analytics_by_product.km
                      : WIDGET_LABELS.analytics_by_product.en}
                  </h2>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                        <tr>
                          <th className="py-2 font-semibold">
                            {locale === 'km' ? 'ផលិតផល' : 'Product'}
                          </th>
                          <th className="py-2 text-right font-semibold">
                            {locale === 'km' ? 'ឯកតា' : 'PCS'}
                          </th>
                          <th className="py-2 text-right font-semibold">
                            {locale === 'km' ? 'ចំណូល' : 'Revenue'}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 tabular-nums">
                        {(analytics?.byProduct ?? []).map((row) => (
                          <tr
                            key={row.productId}
                            className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                          >
                            <td className="py-2.5 pr-2 font-medium text-slate-800 dark:text-slate-200">
                              {locale === 'km' ? row.nameKm : row.nameEn}
                            </td>
                            <td className="py-2.5 text-right text-slate-600 dark:text-slate-300">
                              {row.qtyPcs}
                            </td>
                            <td className="py-2.5 text-right font-semibold text-slate-900 dark:text-slate-100">
                              {formatMoney(row.revenueUsd, 'USD')}
                            </td>
                          </tr>
                        ))}
                        {(analytics?.byProduct ?? []).length === 0 && (
                          <tr>
                            <td colSpan={3} className="py-6 text-center text-slate-400">
                              {locale === 'km'
                                ? 'មិនទាន់មានទិន្នន័យលក់ផលិតផលទេ។'
                                : 'No product sales data.'}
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
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {locale === 'km'
                    ? WIDGET_LABELS.analytics_by_staff.km
                    : WIDGET_LABELS.analytics_by_staff.en}
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="py-2 font-semibold">
                          {locale === 'km' ? 'បុគ្គលិក' : 'Staff'}
                        </th>
                        <th className="py-2 text-right font-semibold">
                          {locale === 'km' ? 'វិក្កយបត្រ' : 'Orders'}
                        </th>
                        <th className="py-2 text-right font-semibold">
                          {locale === 'km' ? 'សរុប' : 'Total'}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 tabular-nums">
                      {(analytics?.byStaff ?? []).map((row) => (
                        <tr
                          key={row.staffId}
                          className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                        >
                          <td className="py-2.5 pr-2 font-medium text-slate-800 dark:text-slate-200">
                            {row.name}
                          </td>
                          <td className="py-2.5 text-right text-slate-600 dark:text-slate-300">
                            {row.orders}
                          </td>
                          <td className="py-2.5 text-right font-semibold text-slate-900 dark:text-slate-100">
                            {formatMoney(row.salesUsd, 'USD')}
                          </td>
                        </tr>
                      ))}
                      {(analytics?.byStaff ?? []).length === 0 && (
                        <tr>
                          <td colSpan={3} className="py-6 text-center text-slate-400">
                            {locale === 'km'
                              ? 'មិនទាន់មានទិន្នន័យលក់តាមបុគ្គលិកទេ។'
                              : 'No staff sales data.'}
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
      )}
    </div>
  );
}
