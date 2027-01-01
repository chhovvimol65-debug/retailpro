import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BookCheck,
  Building2,
  Coins,
  Download,
  FileDown,
  FileSpreadsheet,
  GitCompareArrows,
  Package,
  Printer,
  Receipt,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShoppingCart,
  TrendingUp,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  HorizontalRankingChart,
  PeriodComparisonTable,
  TrendComparisonChart,
  type ChartDataPoint,
  type ChartSeriesSpec,
} from '@/src/components/charts/AnalyticsCharts';
import { Phase7SchemaNotice, usePhase7SchemaReady } from '@/src/components/common/Phase7SchemaNotice';
import { useI18n } from '@/src/i18n';
import { apiFetch } from '@/src/lib/api/client';
import { formatMoney } from '@/src/lib/utils/currency';
import {
  generateReportPdfBytes,
  triggerPdfBlobDownload,
} from '@/src/lib/utils/pdf-export';
import {
  formatReportSummaryLabel,
  formatReportSummaryValue,
  getReportSummaryTone,
} from '@/src/lib/utils/reportSummary';
import type { ReportExportColumn } from '@/src/lib/utils/reports';
import { useAuth } from '@/src/modules/auth/AuthContext';
import type {
  AdminSelfApprovalRecord,
  AnalyticsGranularity,
  ComparisonMode,
  ReportAnalyticsPayload,
  ReportTypeKey,
} from '@/src/types/domain';

interface GeneratedReport {
  reportType: ReportTypeKey;
  titleEn: string;
  titleKm: string;
  columns: ReportExportColumn[];
  rows: Array<Record<string, unknown>>;
  summary: Record<string, unknown>;
  analytics?: ReportAnalyticsPayload;
}

type ReportCategoryKey = 'operations' | 'profit_cash' | 'balance_debt';

interface ReportTypeDefinition {
  key: ReportTypeKey;
  category: ReportCategoryKey;
  en: string;
  km: string;
  icon: React.ComponentType<{ className?: string }>;
}

const REPORT_TYPES: ReportTypeDefinition[] = [
  { key: 'sales', category: 'operations', en: 'Sales Report', km: 'របាយការណ៍លក់', icon: TrendingUp },
  { key: 'purchases', category: 'operations', en: 'Purchase Report', km: 'របាយការណ៍បញ្ជាទិញ', icon: ShoppingCart },
  { key: 'stock', category: 'operations', en: 'Stock Report', km: 'របាយការណ៍ស្តុកទំនិញ', icon: Package },
  { key: 'cod-stuck', category: 'operations', en: 'Stuck COD (>7d)', km: 'បញ្ញើជាប់គាំង (>៧ថ្ងៃ)', icon: Truck },
  { key: 'profit-loss', category: 'profit_cash', en: 'Profit & Loss (P&L)', km: 'របាយការណ៍ចំណេញ និងខាត', icon: BarChart3 },
  { key: 'gross-profit', category: 'profit_cash', en: 'Gross Profit', km: 'ប្រាក់ចំណេញដុល', icon: Coins },
  { key: 'expenses', category: 'profit_cash', en: 'Expense Report', km: 'របាយការណ៍ចំណាយ', icon: Receipt },
  { key: 'cash-flow', category: 'profit_cash', en: 'Cash Flow Book', km: 'លំហូរសាច់ប្រាក់', icon: Wallet },
  { key: 'balance-sheet', category: 'balance_debt', en: 'Balance Sheet', km: 'តារាងតុល្យការ', icon: Scale },
  { key: 'customer-debt', category: 'balance_debt', en: 'Customer Debt', km: 'បំណុលអតិថិជន', icon: Users },
  { key: 'supplier-debt', category: 'balance_debt', en: 'Supplier Debt', km: 'បំណុលអ្នកផ្គត់ផ្គង់', icon: Building2 },
];

const REPORT_CATEGORIES: Array<{ key: ReportCategoryKey; en: string; km: string }> = [
  { key: 'operations', en: 'Operations', km: 'ប្រតិបត្តិការ' },
  { key: 'profit_cash', en: 'Profit & Cash', km: 'ចំណេញ និងសាច់ប្រាក់' },
  { key: 'balance_debt', en: 'Balance & Debt', km: 'តុល្យការ និងបំណុល' },
];

function isoDaysAgo(days: number): string {
  const dt = new Date(Date.now() + 7 * 3600_000 - days * 86_400_000);
  return dt.toISOString().slice(0, 10);
}

function todayPp(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

export interface ReportsCenterPanelProps {
  embedded?: boolean;
  sharedFromDate?: string;
  sharedToDate?: string;
  onSharedDateChange?: (from: string, to: string) => void;
  externalRefreshNonce?: number;
}

export function ReportsCenterPanel({
  embedded = false,
  sharedFromDate,
  sharedToDate,
  onSharedDateChange,
  externalRefreshNonce = 0,
}: ReportsCenterPanelProps = {}) {
  const { locale, messages } = useI18n();
  const { accessToken, hasPermission } = useAuth();
  const schemaReady = usePhase7SchemaReady();

  const [reportType, setReportType] = useState<ReportTypeKey>('sales');
  const [granularity, setGranularity] = useState<AnalyticsGranularity>('monthly');
  const [compareMode, setCompareMode] = useState<ComparisonMode>('previous_period');
  const [compareFrom, setCompareFrom] = useState('');
  const [compareTo, setCompareTo] = useState('');
  const [viewMode, setViewMode] = useState<'overview' | 'comparison'>('overview');
  const [localFromDate, setLocalFromDate] = useState('');
  const [localToDate, setLocalToDate] = useState('');
  const fromDate = embedded ? (sharedFromDate ?? '') : localFromDate;
  const toDate = embedded ? (sharedToDate ?? '') : localToDate;
  const setFromDate = (nextFrom: string) => {
    if (embedded && onSharedDateChange) {
      onSharedDateChange(nextFrom, toDate);
    } else {
      setLocalFromDate(nextFrom);
    }
  };
  const setToDate = (nextTo: string) => {
    if (embedded && onSharedDateChange) {
      onSharedDateChange(fromDate, nextTo);
    } else {
      setLocalToDate(nextTo);
    }
  };
  const setDateRange = (nextFrom: string, nextTo: string) => {
    if (embedded && onSharedDateChange) {
      onSharedDateChange(nextFrom, nextTo);
    } else {
      setLocalFromDate(nextFrom);
      setLocalToDate(nextTo);
    }
  };
  const [productId, setProductId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [stuckDays, setStuckDays] = useState('7');
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('landscape');

  const [products, setProducts] = useState<Array<{ id: string; sku: string; nameEn: string; nameKm: string }>>([]);
  const [categories, setCategories] = useState<Array<{ id: string; nameEn: string; nameKm: string }>>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; customerCode: string; nameEn: string; nameKm: string }>>([]);
  const [suppliers, setSuppliers] = useState<Array<{ id: string; code: string; nameEn: string; nameKm: string }>>([]);

  const [report, setReport] = useState<GeneratedReport | null>(null);
  const [printPreviewData, setPrintPreviewData] = useState<{
    report: GeneratedReport;
    exportedAt: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportingPack, setExportingPack] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selfApprovals, setSelfApprovals] = useState<AdminSelfApprovalRecord[]>([]);
  const [selfApprovalSummary, setSelfApprovalSummary] = useState<{
    totalRecords: number;
    totalAmountUsd: number;
    uniqueAdmins: number;
  } | null>(null);
  const [selfApprovalsLoading, setSelfApprovalsLoading] = useState(false);

  const canExport = hasPermission('reports.export');
  const canViewFinanceReports = hasPermission('reports.view');
  const canExportAccountantPack = canExport && canViewFinanceReports;
  const canViewSelfApprovals = canViewFinanceReports || hasPermission('audit.view');

  useEffect(() => {
    if (!accessToken) return;
    void Promise.allSettled([
      apiFetch<{ ok: true; products: typeof products }>('/api/products?pageSize=100', {
        accessToken,
        locale,
      }).then((r) => setProducts(r.products)),
      apiFetch<{ ok: true; categories: typeof categories }>('/api/categories', {
        accessToken,
        locale,
      }).then((r) => setCategories(r.categories)),
      apiFetch<{ ok: true; customers: typeof customers }>('/api/customers?pageSize=100', {
        accessToken,
        locale,
      }).then((r) => setCustomers(r.customers)),
      apiFetch<{ ok: true; suppliers: typeof suppliers }>('/api/suppliers', {
        accessToken,
        locale,
      }).then((r) => setSuppliers(r.suppliers)),
    ]);
  }, [accessToken, locale]);

  const buildFilterQuery = useCallback(() => {
    const qs = new URLSearchParams();
    qs.set('granularity', granularity);
    qs.set('compareMode', compareMode);
    if (compareMode === 'custom') {
      if (compareFrom) qs.set('compareFrom', compareFrom);
      if (compareTo) qs.set('compareTo', compareTo);
    }
    if (fromDate) qs.set('from', fromDate);
    if (toDate) qs.set('to', toDate);
    if (productId) qs.set('productId', productId);
    if (categoryId) qs.set('categoryId', categoryId);
    if (customerId) qs.set('customerId', customerId);
    if (supplierId) qs.set('supplierId', supplierId);
    if (statusFilter) qs.set('status', statusFilter);
    if (reportType === 'cod-stuck' && stuckDays.trim() !== '') {
      qs.set('stuckDays', stuckDays.trim());
    }
    return qs;
  }, [
    categoryId,
    compareFrom,
    compareMode,
    compareTo,
    customerId,
    fromDate,
    granularity,
    productId,
    reportType,
    statusFilter,
    stuckDays,
    supplierId,
    toDate,
  ]);

  const loadReport = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildFilterQuery();
      const res = await apiFetch<{ ok: true; report: GeneratedReport }>(
        `/api/reports/${reportType}?${qs.toString()}`,
        { accessToken, locale },
      );
      setReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setLoading(false);
    }
  }, [accessToken, buildFilterQuery, locale, messages.errors.INTERNAL_ERROR, reportType]);

  const loadSelfApprovals = useCallback(async () => {
    if (!accessToken || !canViewSelfApprovals) return;
    setSelfApprovalsLoading(true);
    try {
      const qs = new URLSearchParams();
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      const query = qs.toString() ? `?${qs.toString()}` : '';
      const res = await apiFetch<{
        ok: true;
        records: AdminSelfApprovalRecord[];
        summary: {
          totalRecords: number;
          totalAmountUsd: number;
          uniqueAdmins: number;
        };
      }>(`/api/reports/admin-self-approvals${query}`, { accessToken, locale });
      setSelfApprovals(res.records ?? []);
      setSelfApprovalSummary(res.summary ?? null);
    } catch {
      // Non-blocking governance panel fetch
    } finally {
      setSelfApprovalsLoading(false);
    }
  }, [accessToken, canViewSelfApprovals, fromDate, locale, toDate]);

  useEffect(() => {
    void loadReport();
  }, [loadReport, externalRefreshNonce]);

  useEffect(() => {
    void loadSelfApprovals();
  }, [loadSelfApprovals, externalRefreshNonce]);

  const handleDownloadXlsx = async () => {
    if (!accessToken || !canExport) return;
    setExporting(true);
    setError(null);
    try {
      const qs = buildFilterQuery();
      qs.set('format', 'xlsx');
      const res = await fetch(`/api/reports/${reportType}/export?${qs.toString()}`, {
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
              ? `នាំចេញបរាជ័យ (${res.status})`
              : `Export failed (${res.status})`),
        );
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `retailpro-${reportType}-${todayPp()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setExporting(false);
    }
  };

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
      if (toDate) qs.set('to', toDate);
      if (stuckDays.trim() !== '') qs.set('stuckDays', stuckDays.trim());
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

  const handleOpenPdfPrintPreview = async () => {
    if (!accessToken || !canExport) return;
    setExporting(true);
    setError(null);
    try {
      const qs = buildFilterQuery();
      qs.set('format', 'json');
      const res = await apiFetch<{
        ok: true;
        report: GeneratedReport;
        exportedAt: string;
      }>(`/api/reports/${reportType}/export?${qs.toString()}`, {
        accessToken,
        locale,
      });
      setPrintPreviewData({ report: res.report, exportedAt: res.exportedAt });
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!accessToken || !canExport) return;
    setExportingPdf(true);
    setError(null);
    try {
      const qs = buildFilterQuery();
      qs.set('format', 'json');
      const res = await apiFetch<{
        ok: true;
        report: GeneratedReport;
        exportedAt: string;
      }>(`/api/reports/${reportType}/export?${qs.toString()}`, {
        accessToken,
        locale,
      });
      const periodFrom =
        fromDate || res.report.analytics?.period.from || (locale === 'km' ? 'ទាំងអស់' : 'All Time');
      const periodTo =
        toDate || res.report.analytics?.period.to || (locale === 'km' ? 'ថ្ងៃនេះ' : 'Today');
      const pdfBytes = await generateReportPdfBytes({
        report: {
          ...res.report,
          exportedAt: res.exportedAt,
        },
        locale,
        orientation,
        periodLabel: `${periodFrom} → ${periodTo}`,
      });
      triggerPdfBlobDownload(pdfBytes, `retailpro-${reportType}-${todayPp()}.pdf`);
    } catch (err) {
      setError(err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR);
    } finally {
      setExportingPdf(false);
    }
  };

  const formatCell = (col: ReportExportColumn, val: unknown): string => {
    if (val === null || val === undefined || val === '') return '—';
    if (col.format === 'currency_usd') return formatMoney(Number(val), 'USD');
    if (col.format === 'currency_khr') return formatMoney(Number(val), 'KHR');
    if (col.format === 'percent') return `${Number(val).toFixed(2)}%`;
    if (col.format === 'integer') return Number(val).toLocaleString();
    return String(val);
  };

  const renderAnalyticsVisuals = (targetReport: GeneratedReport, printMode = false) => {
    const analytics = targetReport.analytics;
    if (!analytics) return null;

    if (analytics.chartKind === 'ranking') {
      const barColor =
        targetReport.reportType === 'cod-stuck' || targetReport.reportType === 'customer-debt'
          ? '#D97706'
          : targetReport.reportType === 'supplier-debt'
            ? '#DC2626'
            : '#087F75';
      return (
        <HorizontalRankingChart
          title={
            locale === 'km'
              ? `ចំណាត់ថ្នាក់កំពូលទាំង ១០ — ${targetReport.titleKm}`
              : `Top 10 Breakdown — ${targetReport.titleEn}`
          }
          subtitle={
            locale === 'km' ? analytics.seriesLabels.primaryKm : analytics.seriesLabels.primaryEn
          }
          items={analytics.ranking}
          locale={locale}
          barColor={barColor}
          printMode={printMode}
        />
      );
    }

    const labels = analytics.seriesLabels;
    const hasPrev = Boolean(analytics.comparePeriod);
    const seriesSpecs: ChartSeriesSpec[] = [
      {
        id: 'primaryUsd',
        labelEn: labels.primaryEn,
        labelKm: labels.primaryKm,
        color: '#087F75',
      },
      ...(labels.secondaryEn && labels.secondaryKm
        ? [
            {
              id: 'secondaryUsd',
              labelEn: labels.secondaryEn,
              labelKm: labels.secondaryKm,
              color: targetReport.reportType === 'profit-loss' ? '#DC2626' : '#D97706',
              defaultVisible: !hasPrev,
            },
          ]
        : []),
      ...(labels.tertiaryEn && labels.tertiaryKm
        ? [
            {
              id: 'tertiaryUsd',
              labelEn: labels.tertiaryEn,
              labelKm: labels.tertiaryKm,
              color: targetReport.reportType === 'expenses' ? '#DC2626' : '#16A34A',
            },
          ]
        : []),
      ...(hasPrev
        ? [
            {
              id: 'prevPrimaryUsd',
              labelEn: `Compare ${labels.primaryEn}`,
              labelKm: `គ្រាប្រៀបធៀប៖ ${labels.primaryKm}`,
              color: '#64748B',
              dashed: true,
            },
          ]
        : []),
    ];

    const chartData: ChartDataPoint[] = analytics.series.map((b) => ({
      bucketKey: b.bucketKey,
      labelEn: b.labelEn,
      labelKm: b.labelKm,
      compareLabelEn: b.previous?.labelEn,
      compareLabelKm: b.previous?.labelKm,
      count: b.count,
      values: {
        primaryUsd: b.primaryUsd,
        ...(b.secondaryUsd !== undefined ? { secondaryUsd: b.secondaryUsd } : {}),
        ...(b.tertiaryUsd !== undefined ? { tertiaryUsd: b.tertiaryUsd } : {}),
        ...(b.previous ? { prevPrimaryUsd: b.previous.primaryUsd } : {}),
      },
    }));

    const granLabel =
      analytics.granularity === 'daily'
        ? locale === 'km'
          ? 'ប្រចាំថ្ងៃ'
          : 'Daily'
        : analytics.granularity === 'monthly'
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
            ? `ក្រាហ្វិកនិន្នាការ (${granLabel}) — ${targetReport.titleKm}`
            : `${granLabel} Trend — ${targetReport.titleEn}`
        }
        subtitle={
          analytics.comparePeriod
            ? locale === 'km'
              ? `ប្រៀបធៀប ${analytics.period.from}..${analytics.period.to} ជាមួយ ${analytics.comparePeriod.from}..${analytics.comparePeriod.to}`
              : `Comparing ${analytics.period.from}..${analytics.period.to} vs ${analytics.comparePeriod.from}..${analytics.comparePeriod.to}`
            : `${analytics.period.from} → ${analytics.period.to}`
        }
        data={chartData}
        series={seriesSpecs}
        locale={locale}
        defaultChartType={analytics.granularity === 'daily' ? 'line' : 'bar'}
        printMode={printMode}
      />
    );
  };

  const activeReportMeta =
    REPORT_TYPES.find((rt) => rt.key === reportType) ?? REPORT_TYPES[0]!;

  return (
    <div className="space-y-5">
      <div className="no-print space-y-5">
        {!embedded && <Phase7SchemaNotice schemaReady={schemaReady} />}

        {!embedded && (
          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
            <div className="space-y-1 max-w-2xl">
              <h1 className="text-2xl font-bold tracking-tight [text-wrap:balance]">
                {messages.phase7.reportsTitle}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {messages.phase7.reportsSubtitle}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                void loadReport();
                void loadSelfApprovals();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-auto"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-teal-700 dark:text-teal-400 ${loading || selfApprovalsLoading ? 'animate-spin' : ''}`}
              />
              <span>{messages.controls.refresh}</span>
            </button>
          </div>
        )}

        {/* Unified Statement Directory + Export Toolbar Card */}
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden shadow-2xs">
          {/* Top Bar: Active Statement Context + Cohesive Export Strip */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3 bg-slate-50/50 dark:bg-slate-950/30">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-8 h-8 rounded-lg bg-teal-50 dark:bg-teal-950/60 border border-teal-200/70 dark:border-teal-800/70 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
                <activeReportMeta.icon className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {locale === 'km' ? activeReportMeta.km : activeReportMeta.en}
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                  {report
                    ? locale === 'km'
                      ? `${report.rows.length.toLocaleString()} ជួរ · ${fromDate || report.analytics?.period.from || 'ទាំងអស់'} → ${toDate || report.analytics?.period.to || 'ថ្ងៃនេះ'}`
                      : `${report.rows.length.toLocaleString()} rows · ${fromDate || report.analytics?.period.from || 'All Time'} → ${toDate || report.analytics?.period.to || 'Today'}`
                    : locale === 'km'
                      ? 'កំពុងទាញយកទិន្នន័យរបាយការណ៍...'
                      : 'Loading statement data...'}
                </p>
              </div>
            </div>

            {canExport && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <select
                  value={orientation}
                  onChange={(e) => setOrientation(e.target.value as 'portrait' | 'landscape')}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:border-teal-700"
                  aria-label={locale === 'km' ? 'ទម្រង់ទំព័រ PDF' : 'PDF Page Orientation'}
                >
                  <option value="portrait">{locale === 'km' ? 'A4 បញ្ឈរ' : 'A4 Portrait'}</option>
                  <option value="landscape">{locale === 'km' ? 'A4 ផ្ដេក' : 'A4 Landscape'}</option>
                </select>

                <button
                  type="button"
                  disabled={exportingPdf}
                  onClick={() => void handleDownloadPdf()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 active:bg-teal-900 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 transition-colors"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>
                    {exportingPdf
                      ? messages.phase7.downloadingPdfBtn
                      : messages.phase7.downloadPdfBtn}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleOpenPdfPrintPreview()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 transition-colors"
                >
                  <Printer className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  <span>{messages.phase7.printPreviewBtn}</span>
                </button>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleDownloadXlsx()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span>{locale === 'km' ? 'Excel (.xlsx)' : 'Excel (.xlsx)'}</span>
                </button>

                {canExportAccountantPack && (
                  <button
                    type="button"
                    disabled={exportingPack}
                    title={messages.businessInsights.accountantPackTooltip}
                    onClick={() => void handleDownloadAccountantPack()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 transition-colors"
                  >
                    <BookCheck className="w-3.5 h-3.5" />
                    <span>
                      {exportingPack
                        ? messages.accountingPhaseC.accountantPackDownloading
                        : messages.accountingPhaseC.accountantPackBtn}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Organized 3-Category Statement Directory */}
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {REPORT_CATEGORIES.map((cat) => {
              const items = REPORT_TYPES.filter((rt) => rt.category === cat.key);
              return (
                <div
                  key={cat.key}
                  className="px-4 sm:px-5 py-3 flex flex-col md:flex-row md:items-center gap-2.5 md:gap-4"
                >
                  <span className="md:w-40 shrink-0 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    {locale === 'km' ? cat.km : cat.en}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 flex-1">
                    {items.map((rt) => {
                      const Icon = rt.icon;
                      const isActive = reportType === rt.key;
                      return (
                        <button
                          key={rt.key}
                          type="button"
                          onClick={() => {
                            setStatusFilter('');
                            setReportType(rt.key);
                          }}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                            isActive
                              ? 'bg-teal-50/90 dark:bg-teal-950/60 border-teal-600 dark:border-teal-500 text-teal-800 dark:text-teal-200 ring-1 ring-teal-600/15 font-semibold'
                              : 'bg-slate-50/60 dark:bg-slate-950/40 border-slate-200/80 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800/80 hover:border-slate-300 dark:hover:border-slate-700'
                          }`}
                        >
                          <Icon
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isActive
                                ? 'text-teal-700 dark:text-teal-300'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          />
                          <span>{locale === 'km' ? rt.km : rt.en}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {error && (
          <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Analytics & Period Comparison Bar */}
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Daily / Monthly / Yearly */}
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
                    setDateRange('', '');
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

            {/* Quick Presets (hidden when embedded in unified workspace where top period bar owns dates) */}
            {!embedded && (
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  {
                    key: '7d',
                    km: '៧ ថ្ងៃ',
                    en: '7D',
                    apply: () => {
                      setGranularity('daily');
                      setDateRange(isoDaysAgo(6), todayPp());
                    },
                  },
                  {
                    key: '30d',
                    km: '៣០ ថ្ងៃ',
                    en: '30D',
                    apply: () => {
                      setGranularity('daily');
                      setDateRange(isoDaysAgo(29), todayPp());
                    },
                  },
                  {
                    key: 'month',
                    km: 'ខែនេះ',
                    en: 'This Month',
                    apply: () => {
                      const t = todayPp();
                      setGranularity('daily');
                      setDateRange(`${t.slice(0, 7)}-01`, t);
                    },
                  },
                  {
                    key: 'year',
                    km: 'ឆ្នាំនេះ',
                    en: 'This Year',
                    apply: () => {
                      const y = todayPp().slice(0, 4);
                      setGranularity('monthly');
                      setDateRange(`${y}-01-01`, `${y}-12-31`);
                    },
                  },
                  {
                    key: '5y',
                    km: '៥ ឆ្នាំ',
                    en: '5 Years',
                    apply: () => {
                      const y = Number(todayPp().slice(0, 4));
                      setGranularity('yearly');
                      setDateRange(`${y - 4}-01-01`, `${y}-12-31`);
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
            )}

            {/* View Switch */}
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => setViewMode('overview')}
                className={`px-3 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  viewMode === 'overview'
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {locale === 'km' ? 'ក្រាហ្វិក និងទិន្នន័យ' : 'Charts & Data'}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('comparison')}
                className={`px-3 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  viewMode === 'comparison'
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {locale === 'km' ? 'របាយការណ៍ប្រៀបធៀប' : 'Comparison Report'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            {!embedded && (
              <>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">
                    {locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From Date'}
                  </span>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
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
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
              </>
            )}
            <label className="space-y-1">
              <span className="flex items-center gap-1 text-[11px] font-medium text-slate-500">
                <GitCompareArrows className="w-3 h-3" />
                <span>{locale === 'km' ? 'របៀបប្រៀបធៀប' : 'Compare With'}</span>
              </span>
              <select
                value={compareMode}
                onChange={(e) => setCompareMode(e.target.value as ComparisonMode)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="none">{locale === 'km' ? 'គ្មានការប្រៀបធៀប' : 'No Comparison'}</option>
                <option value="previous_period">
                  {locale === 'km' ? 'គ្រាមុនជាប់គ្នា' : 'Previous Period'}
                </option>
                <option value="year_over_year">
                  {locale === 'km' ? 'ឆ្នាំមុនរយៈពេលដូចគ្នា' : 'Same Period Last Year'}
                </option>
                <option value="custom">
                  {locale === 'km' ? 'កំណត់គ្រាប្រៀបធៀបផ្ទាល់ខ្លួន' : 'Custom Period B'}
                </option>
              </select>
            </label>
            {compareMode === 'custom' ? (
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">
                    {locale === 'km' ? 'គ្រា B ចាប់ពី' : 'B From'}
                  </span>
                  <input
                    type="date"
                    value={compareFrom}
                    onChange={(e) => setCompareFrom(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-500">
                    {locale === 'km' ? 'គ្រា B ដល់' : 'B To'}
                  </span>
                  <input
                    type="date"
                    value={compareTo}
                    onChange={(e) => setCompareTo(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                  />
                </label>
              </div>
            ) : (
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-slate-500">
                  {locale === 'km' ? 'ប្រភេទទំនិញ' : 'Category'}
                </span>
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="">{locale === 'km' ? 'ប្រភេទទាំងអស់' : 'All Categories'}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {locale === 'km' ? c.nameKm : c.nameEn}
                    </option>
                  ))}
                </select>
              </label>
            )}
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
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} · {locale === 'km' ? p.nameKm : p.nameEn}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">
                {locale === 'km' ? 'អតិថិជន' : 'Customer'}
              </span>
              <select
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">{locale === 'km' ? 'អតិថិជនទាំងអស់' : 'All Customers'}</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} · {locale === 'km' ? c.nameKm : c.nameEn}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">
                {locale === 'km' ? 'អ្នកផ្គត់ផ្គង់' : 'Supplier'}
              </span>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="">{locale === 'km' ? 'អ្នកផ្គត់ផ្គង់ទាំងអស់' : 'All Suppliers'}</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {locale === 'km' ? s.nameKm : s.nameEn}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-500">
                {locale === 'km' ? 'ស្ថានភាព' : 'Status'}
              </span>
              <input
                type="text"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                placeholder={
                  locale === 'km'
                    ? reportType === 'cod-stuck'
                      ? 'ឧ. បរាជ័យ ឬ កំពុងដឹកជញ្ជូន'
                      : 'ឧ. បានបង់ អនុម័ត ឬ មានក្នុងស្តុក'
                    : reportType === 'cod-stuck'
                      ? 'FAILED or IN_TRANSIT'
                      : 'e.g. PAID, APPROVED, AVAILABLE'
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </label>
            {reportType === 'cod-stuck' && (
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-slate-500">
                  {messages.phase5.codStuckDaysLabel}
                </span>
                <input
                  type="number"
                  min={0}
                  max={3650}
                  value={stuckDays}
                  onChange={(e) => setStuckDays(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs tabular-nums"
                />
              </label>
            )}
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => {
                  setDateRange('', '');
                  setCompareMode('previous_period');
                  setCompareFrom('');
                  setCompareTo('');
                  setProductId('');
                  setCategoryId('');
                  setCustomerId('');
                  setSupplierId('');
                  setStatusFilter('');
                  setStuckDays('7');
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {locale === 'km' ? 'កំណត់តម្រងឡើងវិញ' : 'Reset Filters'}
              </button>
            </div>
          </div>
        </div>

        {/* Summary Cards */}
        {report && Object.keys(report.summary).length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {Object.entries(report.summary)
              .slice(0, 8)
              .map(([k, v]) => {
                const tone = getReportSummaryTone(k, v);
                const valColorClass =
                  tone === 'positive'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : tone === 'negative'
                      ? 'text-rose-700 dark:text-rose-400'
                      : tone === 'warning'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-900 dark:text-slate-100';
                return (
                  <div
                    key={k}
                    className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                  >
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">
                      {formatReportSummaryLabel(k, locale)}
                    </p>
                    <p className={`mt-1 text-base sm:text-lg font-bold tabular-nums ${valColorClass}`}>
                      {formatReportSummaryValue(k, v)}
                    </p>
                  </div>
                );
              })}
          </div>
        )}

        {/* Interactive Graphic Chart */}
        {report && renderAnalyticsVisuals(report, false)}

        {/* Period Comparison Table */}
        {report?.analytics && report.analytics.comparisonRows.length > 0 && (
          <PeriodComparisonTable
            title={
              locale === 'km'
                ? `របាយការណ៍ប្រៀបធៀប — ${report.titleKm}`
                : `Period Comparison — ${report.titleEn}`
            }
            periodALabel={`${report.analytics.period.from} → ${report.analytics.period.to}`}
            periodBLabel={`${report.analytics.comparePeriod?.from ?? ''} → ${report.analytics.comparePeriod?.to ?? ''}`}
            rows={report.analytics.comparisonRows}
            locale={locale}
          />
        )}

        {report?.analytics &&
          report.analytics.comparisonRows.length === 0 &&
          viewMode === 'comparison' && (
            <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
              {locale === 'km'
                ? 'សូមជ្រើសរើសរបៀបប្រៀបធៀប (គ្រាមុនជាប់គ្នា ឬឆ្នាំមុនរយៈពេលដូចគ្នា) សម្រាប់របាយការណ៍ប្រភេទតាមពេលវេលា ដើម្បីមើលតារាងប្រៀបធៀប។'
                : 'Select a comparison mode (Previous Period or Year-over-Year) on a time-based report to view period comparison deltas.'}
            </div>
          )}

        {/* Report Table & Mobile Cards */}
        {report && viewMode === 'overview' && (
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold">
                {locale === 'km' ? report.titleKm : report.titleEn}
              </h2>
              <span className="text-xs text-slate-500 tabular-nums">
                {locale === 'km' ? `${report.rows.length} ជួរ` : `${report.rows.length} rows`}
              </span>
            </div>

            <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
              {report.rows.map((row, idx) => {
                const primaryCol = report.columns[0];
                const secondaryCol = report.columns[1];
                const metricCols = report.columns.slice(2);
                return (
                  <div key={idx} className="p-4 space-y-2.5">
                    {primaryCol && (
                      <div>
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {formatCell(primaryCol, row[primaryCol.key])}
                        </p>
                        {secondaryCol && (
                          <p className="text-[11px] text-slate-500">
                            {secondaryCol.header}: {formatCell(secondaryCol, row[secondaryCol.key])}
                          </p>
                        )}
                      </div>
                    )}
                    {metricCols.length > 0 && (
                      <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 dark:bg-slate-950/60 p-2.5 rounded-lg tabular-nums">
                        {metricCols.map((col) => (
                          <div key={col.key}>
                            <span className="text-[10px] text-slate-500 block truncate">
                              {col.header}
                            </span>
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {formatCell(col, row[col.key])}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              {!loading && report.rows.length === 0 && (
                <div className="p-6 text-center text-xs text-slate-500">
                  {locale === 'km'
                    ? 'មិនមានទិន្នន័យត្រូវគ្នានឹងតម្រងដែលបានជ្រើសរើសទេ។'
                    : 'No data matched the selected filters.'}
                </div>
              )}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    {report.columns.map((col) => (
                      <th
                        key={col.key}
                        className={`px-4 py-3 whitespace-nowrap ${
                          col.format && col.format !== 'text' && col.format !== 'date'
                            ? 'text-right'
                            : ''
                        }`}
                      >
                        {col.header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                  {report.rows.map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      {report.columns.map((col) => (
                        <td
                          key={col.key}
                          className={`px-4 py-2.5 ${
                            col.format && col.format !== 'text' && col.format !== 'date'
                              ? 'text-right font-medium'
                              : ''
                          }`}
                        >
                          {formatCell(col, row[col.key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {!loading && report.rows.length === 0 && (
                    <tr>
                      <td
                        colSpan={report.columns.length}
                        className="px-4 py-8 text-center text-slate-500"
                      >
                        {locale === 'km'
                          ? 'មិនមានទិន្នន័យត្រូវគ្នានឹងតម្រងដែលបានជ្រើសរើសទេ។'
                          : 'No data matched the selected filters.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Admin Self-Approved Governance Audit Table */}
        {canViewSelfApprovals && (
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/60 overflow-hidden">
            <div className="px-5 py-4 border-b border-amber-200/70 dark:border-amber-900/50 bg-amber-50/60 dark:bg-amber-950/20 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {messages.phase7.adminSelfApprovalsTitle}
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {messages.phase7.adminSelfApprovalsSubtitle}
                  </p>
                </div>
              </div>
              {selfApprovalSummary && (
                <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
                  <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-medium">
                    {selfApprovalSummary.totalRecords} {locale === 'km' ? 'កំណត់ត្រា' : 'records'}
                  </span>
                  <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold text-amber-700 dark:text-amber-300">
                    {formatMoney(selfApprovalSummary.totalAmountUsd, 'USD')}
                  </span>
                  <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                    {selfApprovalSummary.uniqueAdmins} {locale === 'km' ? 'អ្នកគ្រប់គ្រង' : 'admins'}
                  </span>
                </div>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{locale === 'km' ? 'អ្នកអនុម័ត' : 'Admin Actor (Who)'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ម៉ូឌុល / តារាង' : 'Workflow / Table (What)'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'លេខឯកសារ' : 'Document'}</th>
                    <th className="px-4 py-3 text-right">{locale === 'km' ? 'ទឹកប្រាក់ (ដុល្លារ)' : 'Amount (USD)'}</th>
                    <th className="px-4 py-3">{locale === 'km' ? 'ពេលអនុម័ត' : 'Approved At (When)'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                  {selfApprovals.map((rec) => (
                    <tr
                      key={`${rec.tableName}:${rec.recordId}`}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {rec.actorName ?? rec.actorEmail ?? rec.actorUserId.slice(0, 8)}
                        </div>
                        {rec.actorEmail && rec.actorName && (
                          <div className="text-[11px] text-slate-500">{rec.actorEmail}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="font-mono text-[11px]">{rec.tableName}</span>
                        <span className="ml-2 text-[11px] uppercase text-slate-500">({rec.module})</span>
                      </td>
                      <td className="px-4 py-2.5 font-mono font-medium">{rec.documentNumber}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">
                        {formatMoney(rec.amountUsd, 'USD')}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">
                        {rec.approvedAt ? new Date(rec.approvedAt).toLocaleString() : '—'}
                      </td>
                    </tr>
                  ))}
                  {!selfApprovalsLoading && selfApprovals.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                        {locale === 'km'
                          ? 'មិនមានកំណត់ត្រាអនុម័តដោយខ្លួនឯងរបស់អ្នកគ្រប់គ្រងក្នុងរយៈពេលនេះទេ។'
                          : 'No Admin self-approved records found for the selected period.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Portrait / Landscape A4 Print-to-PDF Modal & Print Sheet */}
      {printPreviewData && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 p-4 overflow-y-auto print-modal-backdrop">
          <div
            className={`w-full max-w-5xl mx-auto my-2 rounded-xl bg-white text-slate-900 border border-slate-200 p-6 space-y-5 shadow-xl print-modal-sheet ${
              orientation === 'portrait' ? 'print-report-portrait' : 'print-report-landscape'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 no-print">
              <div className="flex items-center gap-3">
                <span className="text-sm font-semibold">
                  {locale === 'km'
                    ? `មើលមុនពេលបោះពុម្ព PDF (${orientation === 'portrait' ? 'ក្រដាស A4 បញ្ឈរ' : 'ក្រដាស A4 ផ្ដេក'})`
                    : `PDF Print Preview (${orientation === 'portrait' ? 'A4 Portrait' : 'A4 Landscape'})`}
                </span>
                <select
                  value={orientation}
                  onChange={(e) => setOrientation(e.target.value as 'portrait' | 'landscape')}
                  className="px-2.5 py-1 rounded border border-slate-300 text-xs"
                >
                  <option value="portrait">{locale === 'km' ? 'ក្រដាស A4 បញ្ឈរ' : 'A4 Portrait'}</option>
                  <option value="landscape">{locale === 'km' ? 'ក្រដាស A4 ផ្ដេក' : 'A4 Landscape'}</option>
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={exportingPdf}
                  onClick={() => void handleDownloadPdf()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-teal-700 text-teal-700 hover:bg-teal-50 text-xs font-medium cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>
                    {exportingPdf
                      ? messages.phase7.downloadingPdfBtn
                      : messages.phase7.downloadPdfBtn}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{locale === 'km' ? 'បោះពុម្ព / រក្សាទុកជា PDF' : 'Print / Save as PDF'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrintPreviewData(null)}
                  className="p-1.5 rounded-lg border border-slate-300 cursor-pointer"
                  aria-label={locale === 'km' ? 'បិទផ្ទាំងមើលមុនបោះពុម្ព' : 'Close print preview'}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-start justify-between border-b border-slate-300 pb-3">
                <div>
                  <h2 className="text-lg font-bold">
                    {locale === 'km'
                      ? printPreviewData.report.titleKm
                      : printPreviewData.report.titleEn}
                  </h2>
                  <p className="text-xs text-slate-600 mt-1">
                    {locale === 'km'
                      ? `រយៈពេល៖ ${fromDate || printPreviewData.report.analytics?.period.from || 'ទាំងអស់'} → ${toDate || printPreviewData.report.analytics?.period.to || 'ថ្ងៃនេះ'} · ទម្រង់៖ ${orientation === 'portrait' ? 'បញ្ឈរ' : 'ផ្ដេក'}`
                      : `Period: ${fromDate || printPreviewData.report.analytics?.period.from || 'All Time'} → ${toDate || printPreviewData.report.analytics?.period.to || 'Today'} · Orientation: ${orientation.toUpperCase()}`}
                  </p>
                </div>
                <div className="text-right text-[11px] text-slate-600 tabular-nums">
                  <p>
                    {locale === 'km' ? 'បង្កើតនៅ៖' : 'Generated:'}{' '}
                    {new Date(printPreviewData.exportedAt).toLocaleString()}
                  </p>
                  <p>
                    {locale === 'km' ? 'ចំនួនជួរ៖' : 'Rows:'} {printPreviewData.report.rows.length}
                  </p>
                </div>
              </div>

              {Object.keys(printPreviewData.report.summary).length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {Object.entries(printPreviewData.report.summary)
                    .slice(0, 8)
                    .map(([k, v]) => {
                      const tone = getReportSummaryTone(k, v);
                      const toneCls =
                        tone === 'positive'
                          ? 'text-emerald-700'
                          : tone === 'negative'
                            ? 'text-rose-700'
                            : tone === 'warning'
                              ? 'text-amber-700'
                              : 'text-slate-900';
                      return (
                        <div
                          key={k}
                          className="p-2.5 rounded-lg border border-slate-300 bg-slate-50/70"
                        >
                          <p className="text-[10px] font-medium text-slate-600 truncate">
                            {formatReportSummaryLabel(k, locale)}
                          </p>
                          <p className={`mt-0.5 text-sm font-bold font-mono tabular-nums ${toneCls}`}>
                            {formatReportSummaryValue(k, v)}
                          </p>
                        </div>
                      );
                    })}
                </div>
              )}

              {renderAnalyticsVisuals(printPreviewData.report, true)}

              {printPreviewData.report.analytics &&
                printPreviewData.report.analytics.comparisonRows.length > 0 && (
                  <PeriodComparisonTable
                    title={
                      locale === 'km'
                        ? `របាយការណ៍ប្រៀបធៀប — ${printPreviewData.report.titleKm}`
                        : `Period Comparison — ${printPreviewData.report.titleEn}`
                    }
                    periodALabel={`${printPreviewData.report.analytics.period.from} → ${printPreviewData.report.analytics.period.to}`}
                    periodBLabel={`${printPreviewData.report.analytics.comparePeriod?.from ?? ''} → ${printPreviewData.report.analytics.comparePeriod?.to ?? ''}`}
                    rows={printPreviewData.report.analytics.comparisonRows}
                    locale={locale}
                    printMode={true}
                  />
                )}

              <table className="w-full text-[11px] text-left border-collapse print-report-table">
                <thead className="bg-slate-100 border-y border-slate-300 font-semibold">
                  <tr>
                    {printPreviewData.report.columns.map((col) => (
                      <th
                        key={col.key}
                        className={`px-2.5 py-2 border-b border-slate-300 ${
                          col.format && col.format !== 'text' && col.format !== 'date'
                            ? 'text-right'
                            : ''
                        }`}
                      >
                        {col.header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 tabular-nums">
                  {printPreviewData.report.rows.map((row, idx) => (
                    <tr key={idx}>
                      {printPreviewData.report.columns.map((col) => (
                        <td
                          key={col.key}
                          className={`px-2.5 py-1.5 ${
                            col.format && col.format !== 'text' && col.format !== 'date'
                              ? 'text-right'
                              : ''
                          }`}
                        >
                          {formatCell(col, row[col.key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="pt-3 border-t border-slate-200 flex justify-between text-[10px] text-slate-500">
                <span>
                  {locale === 'km'
                    ? 'របាយការណ៍ហិរញ្ញវត្ថុ RetailPro'
                    : 'RetailPro Financial Report'}
                </span>
                <span>
                  {locale === 'km'
                    ? `ភាសាខ្មែរ · បោះពុម្ពទម្រង់ក្រដាស A4 ${orientation === 'portrait' ? 'បញ្ឈរ' : 'ផ្ដេក'}`
                    : `EN · Printed via A4 ${orientation}`}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
