import { useEffect, useState } from 'react';
import {
  BarChart3,
  FileDown,
  FileSpreadsheet,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import { Phase7SchemaNotice, usePhase7SchemaReady } from '@/src/components/common/Phase7SchemaNotice';
import { useI18n } from '@/src/i18n';
import {
  generateExecutiveSummaryPdfBytes,
  triggerPdfBlobDownload,
} from '@/src/lib/utils/pdf-export';
import { useAuth } from '@/src/modules/auth/AuthContext';
import {
  DashboardPanel,
  type DashboardAnalyticsPayload,
  type DashboardPanelProps,
} from '@/src/modules/reports/DashboardPanel';
import { ReportsCenterPanel } from '@/src/modules/reports/ReportsCenterPanel';

export type AnalyticsSubTab = 'overview' | 'reports';

export interface AnalyticsReportsWorkspaceProps {
  initialSubTab?: AnalyticsSubTab;
  onOpenSalesCourier?: DashboardPanelProps['onOpenSalesCourier'];
}

function toLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function AnalyticsReportsWorkspace({
  initialSubTab = 'overview',
  onOpenSalesCourier,
}: AnalyticsReportsWorkspaceProps) {
  const { locale, messages } = useI18n();
  const { hasPermission } = useAuth();
  const schemaReady = usePhase7SchemaReady();

  const canViewDashboard = hasPermission('dashboard.view');
  const canViewReports = hasPermission('reports.view');
  const canExport = hasPermission('reports.export');

  const resolvePermittedSubTab = (preferred: AnalyticsSubTab): AnalyticsSubTab => {
    if (preferred === 'reports' && canViewReports) return 'reports';
    if (preferred === 'overview' && canViewDashboard) return 'overview';
    if (canViewDashboard) return 'overview';
    return 'reports';
  };

  const [subTab, setSubTab] = useState<AnalyticsSubTab>(() =>
    resolvePermittedSubTab(initialSubTab),
  );
  const [sharedFromDate, setSharedFromDate] = useState('');
  const [sharedToDate, setSharedToDate] = useState('');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [customizingWidgets, setCustomizingWidgets] = useState(false);
  const [layoutSource, setLayoutSource] = useState<'USER' | 'ROLE' | 'GLOBAL'>('GLOBAL');
  const [dashboardAnalytics, setDashboardAnalytics] =
    useState<DashboardAnalyticsPayload | null>(null);
  const [exportingExecPdf, setExportingExecPdf] = useState(false);
  const [execPdfError, setExecPdfError] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(resolvePermittedSubTab(initialSubTab));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSubTab, canViewDashboard, canViewReports]);

  const handleExportExecutivePdf = async () => {
    if (!dashboardAnalytics?.businessSummary || !canViewReports || !canExport) return;
    setExportingExecPdf(true);
    setExecPdfError(null);
    try {
      const fromLbl =
        sharedFromDate ||
        dashboardAnalytics.comparison?.period.from ||
        (locale === 'km' ? 'ទាំងអស់' : 'All Time');
      const toLbl =
        sharedToDate ||
        dashboardAnalytics.comparison?.period.to ||
        (locale === 'km' ? 'ថ្ងៃនេះ' : 'Today');
      const pdfBytes = await generateExecutiveSummaryPdfBytes(
        {
          locale,
          periodLabel: `${fromLbl} → ${toLbl}`,
          exportedAt: new Date().toISOString(),
          kpis: dashboardAnalytics.kpis,
          businessSummary: dashboardAnalytics.businessSummary,
          decisionInsights: dashboardAnalytics.decisionInsights ?? [],
          topProducts: dashboardAnalytics.byProduct,
          topStaff: dashboardAnalytics.byStaff,
        },
        'landscape',
      );
      triggerPdfBlobDownload(
        pdfBytes,
        `retailpro-executive-summary-${toLocalYmd(new Date())}.pdf`,
      );
    } catch (err) {
      setExecPdfError(
        err instanceof Error ? err.message : messages.errors.INTERNAL_ERROR,
      );
    } finally {
      setExportingExecPdf(false);
    }
  };

  const now = new Date();
  const todayStr = toLocalYmd(now);
  const d7 = new Date(now);
  d7.setDate(d7.getDate() - 6);
  const d30 = new Date(now);
  d30.setDate(d30.getDate() - 29);
  const monthStart = `${todayStr.slice(0, 8)}01`;
  const yearStart = `${todayStr.slice(0, 4)}-01-01`;

  const periodPresets = [
    { key: 'ALL', label: locale === 'km' ? 'ទាំងអស់' : 'All Time', from: '', to: '' },
    { key: 'TODAY', label: locale === 'km' ? 'ថ្ងៃនេះ' : 'Today', from: todayStr, to: todayStr },
    { key: '7D', label: locale === 'km' ? '៧ ថ្ងៃ' : '7D', from: toLocalYmd(d7), to: todayStr },
    { key: '30D', label: locale === 'km' ? '៣០ ថ្ងៃ' : '30D', from: toLocalYmd(d30), to: todayStr },
    {
      key: 'MONTH',
      label: locale === 'km' ? 'ខែនេះ' : 'This Month',
      from: monthStart,
      to: todayStr,
    },
    { key: 'YEAR', label: locale === 'km' ? 'ឆ្នាំនេះ' : 'This Year', from: yearStart, to: todayStr },
  ];

  const activeSubTab = resolvePermittedSubTab(subTab);

  return (
    <div className="space-y-5">
      <div className="no-print space-y-4">
        <Phase7SchemaNotice schemaReady={schemaReady} />

        {/* Unified Workspace Header */}
        <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 [text-wrap:balance]">
              {messages.phase7.analyticsWorkspaceTitle}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {messages.phase7.analyticsWorkspaceSubtitle}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canViewDashboard && canViewReports && (
              <div
                role="tablist"
                aria-label={messages.phase7.analyticsWorkspaceTitle}
                className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100/80 dark:bg-slate-900"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSubTab === 'overview'}
                  onClick={() => setSubTab('overview')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeSubTab === 'overview'
                      ? 'bg-teal-700 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>{messages.phase7.subTabOverview}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSubTab === 'reports'}
                  onClick={() => setSubTab('reports')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeSubTab === 'reports'
                      ? 'bg-teal-700 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>{messages.phase7.subTabReports}</span>
                </button>
              </div>
            )}

            {activeSubTab === 'overview' &&
              canViewReports &&
              canExport &&
              dashboardAnalytics?.businessSummary && (
                <button
                  type="button"
                  disabled={exportingExecPdf}
                  onClick={() => void handleExportExecutivePdf()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>
                    {exportingExecPdf
                      ? messages.phase7.downloadingPdfBtn
                      : messages.phase7.execPdfBtn}
                  </span>
                </button>
              )}

            {activeSubTab === 'overview' && canViewDashboard && (
              <button
                type="button"
                onClick={() => setCustomizingWidgets((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  customizingWidgets
                    ? 'border-teal-700 bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:border-teal-700 dark:text-teal-300'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>
                  {locale === 'km'
                    ? `កែសម្រួលផ្ទាំង · ${layoutSource === 'USER' ? 'ផ្ទាល់ខ្លួន' : layoutSource === 'ROLE' ? 'តាមតួនាទី' : 'ទូទៅ'}`
                    : `Customize · ${layoutSource}`}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 active:bg-teal-900 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{messages.controls.refresh}</span>
            </button>
          </div>
        </div>

        {execPdfError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
          >
            {execPdfError}
          </div>
        )}

        {/* Shared Period Filter Bar across Overview & Reports */}
        <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {periodPresets.map((p) => {
              const active = sharedFromDate === p.from && sharedToDate === p.to;
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => {
                    setSharedFromDate(p.from);
                    setSharedToDate(p.to);
                  }}
                  className={`min-h-[30px] px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-teal-700 bg-teal-700 text-white'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-teal-600'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              <span className="whitespace-nowrap">
                {locale === 'km' ? 'ចាប់ពីថ្ងៃ' : 'From'}
              </span>
              <input
                type="date"
                value={sharedFromDate}
                onChange={(e) => setSharedFromDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 tabular-nums"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              <span className="whitespace-nowrap">
                {locale === 'km' ? 'ដល់ថ្ងៃ' : 'To'}
              </span>
              <input
                type="date"
                value={sharedToDate}
                onChange={(e) => setSharedToDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 tabular-nums"
              />
            </label>
            {(sharedFromDate || sharedToDate) && (
              <button
                type="button"
                onClick={() => {
                  setSharedFromDate('');
                  setSharedToDate('');
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {locale === 'km' ? 'សម្អាតកាលបរិច្ឆេទ' : 'Clear Dates'}
              </button>
            )}
          </div>
        </div>
      </div>

      {activeSubTab === 'overview' && canViewDashboard ? (
        <DashboardPanel
          embedded
          sharedFromDate={sharedFromDate}
          sharedToDate={sharedToDate}
          onSharedDateChange={(f, t) => {
            setSharedFromDate(f);
            setSharedToDate(t);
          }}
          externalRefreshNonce={refreshNonce}
          externalCustomizing={customizingWidgets}
          onExternalCustomizingChange={setCustomizingWidgets}
          onAnalyticsLoaded={setDashboardAnalytics}
          onLayoutSourceChange={setLayoutSource}
          onOpenSalesCourier={onOpenSalesCourier}
        />
      ) : (
        <ReportsCenterPanel
          embedded
          sharedFromDate={sharedFromDate}
          sharedToDate={sharedToDate}
          onSharedDateChange={(f, t) => {
            setSharedFromDate(f);
            setSharedToDate(t);
          }}
          externalRefreshNonce={refreshNonce}
        />
      )}
    </div>
  );
}
