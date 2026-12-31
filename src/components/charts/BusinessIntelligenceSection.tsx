import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Info,
  Package,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import {
  DeltaBadgeText,
  ProfitStructureBar,
  TrendComparisonChart,
  type ChartDataPoint,
  type ChartSeriesSpec,
} from '@/src/components/charts/AnalyticsCharts';
import { useI18n } from '@/src/i18n';
import { formatMoney } from '@/src/lib/utils/currency';
import type {
  BusinessDecisionInsight,
  BusinessInsightSeverity,
  BusinessIntelligenceSnapshot,
  Locale,
} from '@/src/types/domain';

function getSeverityMeta(
  severity: BusinessInsightSeverity,
  messages: ReturnType<typeof useI18n>['messages'],
) {
  switch (severity) {
    case 'CRITICAL':
      return {
        label: messages.businessInsights.severityCritical,
        icon: AlertCircle,
        borderClass: 'border-red-200 dark:border-red-900/70 bg-red-50/50 dark:bg-red-950/20',
        textClass: 'text-red-700 dark:text-red-400',
      };
    case 'WARNING':
      return {
        label: messages.businessInsights.severityWarning,
        icon: AlertTriangle,
        borderClass: 'border-amber-200 dark:border-amber-900/70 bg-amber-50/50 dark:bg-amber-950/20',
        textClass: 'text-amber-700 dark:text-amber-400',
      };
    case 'POSITIVE':
      return {
        label: messages.businessInsights.severityPositive,
        icon: CheckCircle2,
        borderClass: 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/50 dark:bg-emerald-950/20',
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    default:
      return {
        label: messages.businessInsights.severityInfo,
        icon: Info,
        borderClass: 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40',
        textClass: 'text-teal-700 dark:text-teal-400',
      };
  }
}

export function DecisionInsightsList({
  insights,
  locale,
  onJumpToTab,
  maxItems,
}: {
  insights: BusinessDecisionInsight[];
  locale: Locale;
  onJumpToTab?: (targetTab: string) => void;
  maxItems?: number;
}) {
  const { messages } = useI18n();
  const visible = maxItems ? insights.slice(0, maxItems) : insights;

  if (visible.length === 0) {
    return (
      <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 flex items-center gap-2.5 text-xs text-emerald-800 dark:text-emerald-300">
        <CheckCircle2 className="w-4 h-4 shrink-0" />
        <span>{messages.businessInsights.insightsEmpty}</span>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
      {visible.map((ins) => {
        const meta = getSeverityMeta(ins.severity, messages);
        const SevIcon = meta.icon;
        const canJump =
          onJumpToTab &&
          ins.targetTab &&
          ['pnl', 'cash-flow', 'balance-sheet', 'integrity'].includes(ins.targetTab);

        return (
          <div
            key={ins.id}
            className={`p-4 rounded-xl border ${meta.borderClass} flex flex-col justify-between gap-2.5`}
          >
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <SevIcon className={`w-4 h-4 shrink-0 ${meta.textClass}`} />
                  <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                    {locale === 'km' ? ins.titleKm : ins.titleEn}
                  </h4>
                </div>
                <span className={`text-[11px] font-semibold font-mono tabular-nums shrink-0 ${meta.textClass}`}>
                  {ins.metricValue}
                </span>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                {locale === 'km' ? ins.findingKm : ins.findingEn}
              </p>
            </div>

            <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/80 flex items-start justify-between gap-3 text-[11px]">
              <p className="text-slate-600 dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {messages.businessInsights.recommendedAction}:{' '}
                </span>
                {locale === 'km' ? ins.actionKm : ins.actionEn}
              </p>
              {canJump && ins.targetTab && (
                <button
                  type="button"
                  onClick={() => onJumpToTab(ins.targetTab!)}
                  className="inline-flex items-center gap-1 font-semibold text-teal-700 dark:text-teal-400 hover:underline shrink-0 cursor-pointer"
                >
                  <span>{messages.businessInsights.openTargetTab}</span>
                  <ArrowUpRight className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function BusinessRatiosStrip({
  snapshot,
  locale,
}: {
  snapshot: BusinessIntelligenceSnapshot;
  locale: Locale;
}) {
  const { messages } = useI18n();
  const r = snapshot.ratios;
  const d = snapshot.deltas;

  const cards = [
    {
      key: 'grossMargin',
      label: messages.businessInsights.grossMarginLabel,
      value: `${r.grossMarginPct.toFixed(1)}%`,
      sub: d ? (
        <DeltaBadgeText
          delta={d.grossMarginPct.delta}
          deltaPct={d.grossMarginPct.deltaPct}
          format="percent"
          higherIsBetter={true}
          locale={locale}
        />
      ) : (
        formatMoney(snapshot.pnlSummary.grossProfitUsd, 'USD')
      ),
      tone: r.grossMarginPct >= 25 ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400',
    },
    {
      key: 'netMargin',
      label: messages.businessInsights.netMarginLabel,
      value: `${r.netMarginPct.toFixed(1)}%`,
      sub: d ? (
        <DeltaBadgeText
          delta={d.netMarginPct.delta}
          deltaPct={d.netMarginPct.deltaPct}
          format="percent"
          higherIsBetter={true}
          locale={locale}
        />
      ) : (
        formatMoney(snapshot.pnlSummary.netProfitUsd, 'USD')
      ),
      tone: r.netMarginPct >= 10 ? 'text-emerald-700 dark:text-emerald-400' : r.netMarginPct < 0 ? 'text-red-600 dark:text-red-400' : 'text-amber-700 dark:text-amber-400',
    },
    {
      key: 'cashRunway',
      label: messages.businessInsights.cashRunwayLabel,
      value: r.cashRunwayDays !== null ? `${r.cashRunwayDays} ${messages.businessInsights.daysUnit}` : messages.businessInsights.healthyNa,
      sub: `1010+1020: ${formatMoney(snapshot.cashFlowSummary.closingTotalUsd, 'USD')}`,
      tone:
        r.cashRunwayDays !== null && r.cashRunwayDays < 30
          ? 'text-red-600 dark:text-red-400'
          : 'text-teal-700 dark:text-teal-400',
    },
    {
      key: 'arDso',
      label: messages.businessInsights.arDsoLabel,
      value: r.arDaysDso !== null ? `${r.arDaysDso} ${messages.businessInsights.daysUnit}` : `0 ${messages.businessInsights.daysUnit}`,
      sub: `${messages.businessInsights.codRiskLabel}: ${r.codAtRiskPct.toFixed(1)}%`,
      tone:
        r.arDaysDso !== null && r.arDaysDso > 35
          ? 'text-amber-700 dark:text-amber-400'
          : 'text-slate-900 dark:text-slate-100',
    },
    {
      key: 'slowStock',
      label: messages.businessInsights.invTurnoverLabel,
      value:
        r.inventoryTurnoverDays !== null
          ? `${r.inventoryTurnoverDays} ${messages.businessInsights.daysUnit}`
          : '—',
      sub: `${r.slowMovingStockCount} SKUs >=60d · ${formatMoney(r.slowMovingStockValueUsd, 'USD')}`,
      tone:
        r.slowMovingStockCount > 0
          ? 'text-amber-700 dark:text-amber-400'
          : 'text-slate-900 dark:text-slate-100',
    },
    {
      key: 'workingCap',
      label: messages.businessInsights.workingCapitalLabel,
      value: formatMoney(r.workingCapitalUsd, 'USD'),
      sub: `${messages.businessInsights.expenseRatioLabel}: ${r.expenseToRevenuePct.toFixed(1)}%`,
      tone: r.workingCapitalUsd >= 0 ? 'text-teal-700 dark:text-teal-400' : 'text-red-600 dark:text-red-400',
    },
  ];

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
      {cards.map((c) => (
        <div
          key={c.key}
          className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1"
        >
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
            {c.label}
          </p>
          <p className={`text-base sm:text-lg font-bold font-mono tabular-nums ${c.tone}`}>
            {c.value}
          </p>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
            {c.sub}
          </div>
        </div>
      ))}
    </div>
  );
}

export function BusinessIntelligenceSection({
  snapshot,
  locale,
  onJumpToTab,
  compact = false,
}: {
  snapshot: BusinessIntelligenceSnapshot;
  locale: Locale;
  onJumpToTab?: (targetTab: string) => void;
  compact?: boolean;
}) {
  const { messages } = useI18n();
  const hasPrev = Boolean(snapshot.comparePeriod);

  const pnlSeriesSpec: ChartSeriesSpec[] = [
    {
      id: 'netRevenueUsd',
      labelEn: 'Net Revenue',
      labelKm: 'ចំណូលសុទ្ធ',
      color: '#087F75',
    },
    {
      id: 'grossProfitUsd',
      labelEn: 'Gross Profit',
      labelKm: 'ប្រាក់ចំណេញដុល',
      color: '#0284C7',
      defaultVisible: false,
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
            id: 'prevRevenueUsd',
            labelEn: 'Prev Revenue',
            labelKm: 'ចំណូលគ្រាមុន',
            color: '#64748B',
            dashed: true,
          },
          {
            id: 'prevProfitUsd',
            labelEn: 'Prev Net Profit',
            labelKm: 'ចំណេញគ្រាមុន',
            color: '#94A3B8',
            dashed: true,
            defaultVisible: false,
          },
        ]
      : []),
  ];

  const pnlChartData: ChartDataPoint[] = snapshot.pnlSeries.map((b) => ({
    bucketKey: b.bucketKey,
    labelEn: b.labelEn,
    labelKm: b.labelKm,
    compareLabelEn: b.previous?.labelEn,
    compareLabelKm: b.previous?.labelKm,
    count: b.orderCount,
    values: {
      netRevenueUsd: b.netRevenueUsd,
      grossProfitUsd: b.grossProfitUsd,
      totalExpensesUsd: b.totalExpensesUsd,
      netProfitUsd: b.netProfitUsd,
      ...(b.previous
        ? {
            prevRevenueUsd: b.previous.netRevenueUsd,
            prevProfitUsd: b.previous.netProfitUsd,
          }
        : {}),
    },
  }));

  const cfSeriesSpec: ChartSeriesSpec[] = [
    {
      id: 'cashInUsd',
      labelEn: 'Cash Inflow',
      labelKm: 'សាច់ប្រាក់ចូល',
      color: '#16A34A',
    },
    {
      id: 'cashOutUsd',
      labelEn: 'Cash Outflow',
      labelKm: 'សាច់ប្រាក់ចេញ',
      color: '#D97706',
    },
    {
      id: 'closingBalanceUsd',
      labelEn: 'Closing Cash (1010+1020)',
      labelKm: 'សមតុល្យចុងគ្រា (1010+1020)',
      color: '#087F75',
      dashed: true,
    },
  ];

  const cfChartData: ChartDataPoint[] = snapshot.cashFlowBuckets.map((cb) => ({
    bucketKey: cb.bucketKey,
    labelEn: cb.labelEn,
    labelKm: cb.labelKm,
    values: {
      cashInUsd: cb.cashInUsd,
      cashOutUsd: cb.cashOutUsd,
      closingBalanceUsd: cb.closingBalanceUsd,
    },
  }));

  const totalAgingDenom = Math.max(0.01, snapshot.aging.totalReceivablesUsd);

  return (
    <div className="space-y-5">
      {/* Header & Period Info */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
            {messages.businessInsights.sectionTitle}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {messages.businessInsights.sectionSubtitle}
          </p>
        </div>
        <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
          {snapshot.period.from} → {snapshot.period.to}
          {snapshot.comparePeriod && (
            <>
              {' · '}vs {snapshot.comparePeriod.from} → {snapshot.comparePeriod.to}
            </>
          )}
        </div>
      </div>

      {/* 1. Financial Health Ratios Strip */}
      <BusinessRatiosStrip snapshot={snapshot} locale={locale} />

      {/* 2. Automated Executive Decision Insights */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
          <TrendingUp className="w-4 h-4 text-teal-700 dark:text-teal-400" />
          <span>{messages.businessInsights.widgetInsightsTitle}</span>
          <span className="text-slate-400 font-mono tabular-nums">({snapshot.insights.length})</span>
        </div>
        <DecisionInsightsList
          insights={snapshot.insights}
          locale={locale}
          onJumpToTab={onJumpToTab}
          maxItems={compact ? 4 : undefined}
        />
      </div>

      {!compact && (
        <>
          {/* 3. Margin & Profit Trend + Revenue Structure */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="xl:col-span-2">
              <TrendComparisonChart
                title={messages.businessInsights.pnlTrendTitle}
                subtitle={`${snapshot.period.from} → ${snapshot.period.to}${snapshot.comparePeriod ? ` vs ${snapshot.comparePeriod.from}..${snapshot.comparePeriod.to}` : ''}`}
                data={pnlChartData}
                series={pnlSeriesSpec}
                locale={locale}
                defaultChartType={snapshot.granularity === 'daily' ? 'line' : 'bar'}
              />
            </div>
            <ProfitStructureBar
              netRevenueUsd={snapshot.pnlSummary.netRevenueUsd}
              cogsUsd={snapshot.pnlSummary.totalCogsUsd}
              totalExpensesUsd={snapshot.pnlSummary.totalExpensesUsd}
              netProfitUsd={snapshot.pnlSummary.netProfitUsd}
              locale={locale}
            />
          </div>

          {/* 4. Cash Flow Trend + Debt Aging & 1030 COD Risk */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="xl:col-span-2">
              <TrendComparisonChart
                title={messages.businessInsights.cashFlowTrendTitle}
                subtitle={`1010+1020 Opening ${formatMoney(snapshot.cashFlowSummary.openingTotalUsd, 'USD')} → Closing ${formatMoney(snapshot.cashFlowSummary.closingTotalUsd, 'USD')}`}
                data={cfChartData}
                series={cfSeriesSpec}
                locale={locale}
                defaultChartType="bar"
              />
            </div>

            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 flex flex-col justify-between space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{messages.businessInsights.agingAndCodTitle}</h3>
                <Wallet className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
              </div>

              <div className="space-y-3 text-xs tabular-nums">
                {[
                  {
                    label: messages.businessInsights.agingCurrent,
                    amount: snapshot.aging.current0To30Usd,
                    color: '#087F75',
                  },
                  {
                    label: messages.businessInsights.aging31To60,
                    amount: snapshot.aging.overdue31To60Usd,
                    color: '#D97706',
                  },
                  {
                    label: messages.businessInsights.aging61Plus,
                    amount: snapshot.aging.overdue61PlusUsd,
                    color: '#DC2626',
                  },
                ].map((b) => {
                  const pct =
                    snapshot.aging.totalReceivablesUsd > 0
                      ? Math.min(100, (b.amount / totalAgingDenom) * 100)
                      : 0;
                  return (
                    <div key={b.label} className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-600 dark:text-slate-300">{b.label}</span>
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {formatMoney(b.amount, 'USD')} ({pct.toFixed(0)}%)
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.max(b.amount > 0 ? 3 : 0, pct)}%`, backgroundColor: b.color }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">{messages.businessInsights.supplierPayablesLabel}</span>
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                    {formatMoney(snapshot.aging.supplierPayablesUsd, 'USD')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">{messages.businessInsights.openCodClearingLabel}</span>
                  <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                    {formatMoney(snapshot.cashFlowSummary.codClearing1030Usd, 'USD')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">{messages.businessInsights.overdueCodLabel}</span>
                  <span className="font-mono font-semibold text-red-600 dark:text-red-400">
                    {snapshot.codRisk.overdueCodParcelsCount} · {formatMoney(snapshot.codRisk.overdueCodBalanceUsd, 'USD')}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* 5. Top Products + Slow-Moving Stock */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Package className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  <h3 className="text-sm font-semibold">{messages.businessInsights.topProductsTitle}</h3>
                </div>
                <span className="text-xs font-mono text-slate-500">{snapshot.topProducts.length}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="px-4 py-2.5">{messages.businessInsights.colProduct}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colQtySold}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colRevenue}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colMargin}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {snapshot.topProducts.map((tp) => (
                      <tr key={tp.productId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {locale === 'km' ? tp.nameKm : tp.nameEn}
                          </div>
                          <div className="text-[11px] font-mono text-slate-400">{tp.sku}</div>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">{tp.qtySoldPcs}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold">
                          {formatMoney(tp.revenueUsd, 'USD')}
                        </td>
                        <td
                          className={`px-4 py-2.5 text-right font-mono font-semibold ${
                            (tp.marginPct ?? 0) >= 25
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : (tp.marginPct ?? 0) < 10
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {tp.marginPct !== null ? `${tp.marginPct.toFixed(1)}%` : '—'}
                        </td>
                      </tr>
                    ))}
                    {snapshot.topProducts.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                          {locale === 'km' ? 'មិនមានទិន្នន័យលក់ផលិតផលទេ។' : 'No product sales in period.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  <h3 className="text-sm font-semibold">{messages.businessInsights.slowStockTitle}</h3>
                </div>
                <span className="text-xs font-mono font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                  {formatMoney(snapshot.inventorySummary.slowMovingValueUsd, 'USD')}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="px-4 py-2.5">{messages.businessInsights.colProduct}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colQtyOnHand}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colCapitalLocked}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colIdleDays}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {snapshot.slowMovingStock.slice(0, 10).map((ss) => (
                      <tr key={ss.variantId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {locale === 'km' ? ss.productNameKm : ss.productNameEn}
                          </div>
                          <div className="text-[11px] font-mono text-slate-400">
                            {ss.sku} · {ss.lastSaleDate ?? (locale === 'km' ? 'មិនទាន់ធ្លាប់លក់' : 'Never sold')}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">{ss.qtyOnHand}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-amber-700 dark:text-amber-400">
                          {formatMoney(ss.valuationUsd, 'USD')}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-red-600 dark:text-red-400">
                          {ss.daysSinceLastSale}d
                        </td>
                      </tr>
                    ))}
                    {snapshot.slowMovingStock.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                          {messages.businessInsights.slowStockEmpty}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* 6. Operating Expense Breakdown + Staff Performance & Discount Control */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-semibold">{messages.businessInsights.expenseMixTitle}</h3>
                <span className="text-xs font-mono text-slate-500">
                  {snapshot.expenseBreakdown.length}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="px-4 py-2.5">{messages.businessInsights.colCategory}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colShare}</th>
                      <th className="px-4 py-2.5 text-right">USD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {snapshot.expenseBreakdown.map((ex) => (
                      <tr key={ex.categoryCode} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5">
                          <span className="font-mono text-[11px] text-slate-400 mr-2">
                            {ex.categoryCode}
                          </span>
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            {locale === 'km' ? ex.nameKm : ex.nameEn}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-500">
                          {ex.sharePct.toFixed(1)}%
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-red-600 dark:text-red-400">
                          {formatMoney(ex.amountUsd, 'USD')}
                        </td>
                      </tr>
                    ))}
                    {snapshot.expenseBreakdown.length === 0 && (
                      <tr>
                        <td colSpan={3} className="px-4 py-8 text-center text-slate-500">
                          {messages.businessInsights.expenseMixEmpty}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  <h3 className="text-sm font-semibold">{messages.businessInsights.staffPerfTitle}</h3>
                </div>
                <span className="text-xs font-mono text-slate-500">{snapshot.staffPerformance.length}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="px-4 py-2.5">{messages.businessInsights.colStaff}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colInvoices}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colAvgTicket}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colDiscountRate}</th>
                      <th className="px-4 py-2.5 text-right">{messages.businessInsights.colRevenue}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {snapshot.staffPerformance.map((st) => (
                      <tr key={st.staffId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                          {st.name}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">{st.orders}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-600 dark:text-slate-300">
                          {formatMoney(st.avgTicketUsd, 'USD')}
                        </td>
                        <td
                          className={`px-4 py-2.5 text-right font-mono font-semibold ${
                            st.discountPct >= 10
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {st.discountPct.toFixed(1)}%
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold">
                          {formatMoney(st.netSalesUsd, 'USD')}
                        </td>
                      </tr>
                    ))}
                    {snapshot.staffPerformance.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                          {messages.businessInsights.staffPerfEmpty}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
