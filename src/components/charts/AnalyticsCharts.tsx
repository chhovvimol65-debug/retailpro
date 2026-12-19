import React, { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, BarChart3, LineChart, Minus } from 'lucide-react';
import { formatMoney } from '@/src/lib/utils/currency';
import type { Locale, ReportComparisonRow, ReportRankingItem } from '@/src/types/domain';

export interface ChartSeriesSpec {
  id: string;
  labelEn: string;
  labelKm: string;
  color: string;
  dashed?: boolean;
  defaultVisible?: boolean;
}

export interface ChartDataPoint {
  bucketKey: string;
  labelEn: string;
  labelKm: string;
  values: Record<string, number>;
  compareLabelEn?: string;
  compareLabelKm?: string;
  count?: number;
}

export function formatNiceAxisValue(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  if (abs === 0) return '$0';
  return `${sign}$${abs.toFixed(0)}`;
}

export function DeltaBadgeText({
  delta,
  deltaPct,
  format = 'currency_usd',
  higherIsBetter = true,
  locale,
}: {
  delta: number;
  deltaPct: number | null;
  format?: 'currency_usd' | 'integer' | 'percent';
  higherIsBetter?: boolean;
  locale: Locale;
}) {
  const isZero = Math.abs(delta) < 0.0001;
  const isUp = delta > 0;
  const isGood = isZero ? null : higherIsBetter ? isUp : !isUp;

  const colorClass =
    isGood === null
      ? 'text-slate-500 dark:text-slate-400'
      : isGood
        ? 'text-emerald-700 dark:text-emerald-400'
        : 'text-red-600 dark:text-red-400';

  const formattedDelta =
    format === 'currency_usd'
      ? `${delta > 0 ? '+' : delta < 0 ? '-' : ''}${formatMoney(Math.abs(delta), 'USD')}`
      : format === 'percent'
        ? `${delta > 0 ? '+' : ''}${delta.toFixed(2)}%`
        : `${delta > 0 ? '+' : ''}${Math.round(delta).toLocaleString()}`;

  const pctStr =
    deltaPct === null
      ? locale === 'km'
        ? 'ថ្មី'
        : 'New'
      : `${deltaPct > 0 ? '+' : ''}${deltaPct.toFixed(1)}%`;

  return (
    <span className={`inline-flex items-center gap-1 font-mono tabular-nums text-[11px] font-medium ${colorClass}`}>
      {isZero ? (
        <Minus className="w-3 h-3 shrink-0" />
      ) : isUp ? (
        <ArrowUpRight className="w-3 h-3 shrink-0" />
      ) : (
        <ArrowDownRight className="w-3 h-3 shrink-0" />
      )}
      <span>{formattedDelta}</span>
      <span className="opacity-80">({pctStr})</span>
    </span>
  );
}

export function TrendComparisonChart({
  title,
  subtitle,
  data,
  series,
  locale,
  defaultChartType = 'bar',
  printMode = false,
}: {
  title: string;
  subtitle?: string;
  data: ChartDataPoint[];
  series: ChartSeriesSpec[];
  locale: Locale;
  defaultChartType?: 'bar' | 'line';
  printMode?: boolean;
}) {
  const [chartType, setChartType] = useState<'bar' | 'line'>(defaultChartType);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const s of series) {
      if (s.defaultVisible === false) initial.add(s.id);
    }
    return initial;
  });
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const visibleSeries = useMemo(
    () => series.filter((s) => !hiddenIds.has(s.id)),
    [hiddenIds, series],
  );

  const toggleSeries = (id: string) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else if (series.length - next.size > 1) {
        next.add(id);
      }
      return next;
    });
  };

  const { minVal, maxVal, yTicks } = useMemo(() => {
    let minV = 0;
    let maxV = 0;
    for (const pt of data) {
      for (const s of visibleSeries) {
        const val = Number(pt.values[s.id] ?? 0);
        if (val < minV) minV = val;
        if (val > maxV) maxV = val;
      }
    }
    if (maxV === 0 && minV === 0) {
      maxV = 100;
    } else {
      maxV = maxV > 0 ? maxV * 1.12 : 0;
      minV = minV < 0 ? minV * 1.12 : 0;
    }
    const ticks: number[] = [];
    const span = Math.max(1, maxV - minV);
    const steps = 4;
    for (let i = 0; i <= steps; i += 1) {
      ticks.push(minV + (span * i) / steps);
    }
    return { minVal: minV, maxVal: maxV, yTicks: ticks };
  }, [data, visibleSeries]);

  const width = 820;
  const height = 270;
  const padLeft = 64;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const valueToY = (v: number): number => {
    const span = Math.max(1e-6, maxVal - minVal);
    return padTop + plotH - ((v - minVal) / span) * plotH;
  };
  const zeroY = valueToY(0);

  const count = Math.max(1, data.length);
  const stepX = plotW / count;
  const labelInterval = count <= 12 ? 1 : count <= 20 ? 2 : count <= 35 ? 5 : Math.ceil(count / 8);

  const solidVisible = visibleSeries.filter((s) => !s.dashed);
  const dashedVisible = visibleSeries.filter((s) => s.dashed);

  const hoveredPoint = activeIndex !== null && data[activeIndex] ? data[activeIndex] : null;

  const cardBg = printMode
    ? 'bg-white text-slate-900 border-slate-300'
    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800';

  return (
    <div className={`rounded-xl border ${cardBg} p-4 sm:p-5 space-y-3`}>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          {subtitle && (
            <p className={`text-[11px] ${printMode ? 'text-slate-600' : 'text-slate-500 dark:text-slate-400'}`}>
              {subtitle}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
            <button
              type="button"
              onClick={() => setChartType('bar')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                chartType === 'bar'
                  ? 'bg-teal-700 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              <BarChart3 className="w-3 h-3" />
              <span>{locale === 'km' ? 'ដុំ' : 'Bar'}</span>
            </button>
            <button
              type="button"
              onClick={() => setChartType('line')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                chartType === 'line'
                  ? 'bg-teal-700 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              <LineChart className="w-3 h-3" />
              <span>{locale === 'km' ? 'ខ្សែ' : 'Trend'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Interactive Series Legend */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
        {series.map((s) => {
          const isHidden = hiddenIds.has(s.id);
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => toggleSeries(s.id)}
              className={`inline-flex items-center gap-1.5 cursor-pointer transition-opacity ${
                isHidden ? 'opacity-40 line-through' : 'opacity-100'
              }`}
            >
              <span
                className="w-3 h-1.5 inline-block rounded-xs"
                style={{
                  backgroundColor: s.dashed ? 'transparent' : s.color,
                  borderTop: s.dashed ? `2px dashed ${s.color}` : undefined,
                }}
              />
              <span className={printMode ? 'text-slate-700 font-medium' : 'text-slate-700 dark:text-slate-300 font-medium'}>
                {locale === 'km' ? s.labelKm : s.labelEn}
              </span>
            </button>
          );
        })}
      </div>

      {/* Chart Canvas */}
      {data.length === 0 ? (
        <div className="py-12 text-center text-xs text-slate-500">
          {locale === 'km' ? 'មិនមានទិន្នន័យសម្រាប់បង្ហាញក្រាហ្វិកទេ។' : 'No chart data available for this period.'}
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto select-none overflow-visible"
            role="img"
            aria-label={title}
            onMouseLeave={() => setActiveIndex(null)}
          >
            {/* Horizontal grid lines + Y-axis labels */}
            {yTicks.map((tickVal, idx) => {
              const y = valueToY(tickVal);
              const isZero = Math.abs(tickVal) < 1e-4;
              return (
                <g key={idx}>
                  <line
                    x1={padLeft}
                    x2={width - padRight}
                    y1={y}
                    y2={y}
                    strokeWidth={isZero ? 1.2 : 1}
                    strokeDasharray={isZero ? undefined : '3 3'}
                    className={
                      printMode
                        ? isZero
                          ? 'stroke-slate-400'
                          : 'stroke-slate-200'
                        : isZero
                          ? 'stroke-slate-300 dark:stroke-slate-600'
                          : 'stroke-slate-200 dark:stroke-slate-800'
                    }
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize={10}
                    className={`font-mono tabular-nums ${
                      printMode ? 'fill-slate-600' : 'fill-slate-500 dark:fill-slate-400'
                    }`}
                  >
                    {formatNiceAxisValue(tickVal)}
                  </text>
                </g>
              );
            })}

            {/* Hover column guide */}
            {activeIndex !== null && data[activeIndex] && (
              <rect
                x={padLeft + activeIndex * stepX}
                y={padTop}
                width={stepX}
                height={plotH}
                className="fill-teal-500/8 dark:fill-teal-400/10 pointer-events-none"
              />
            )}

            {/* Bar Mode */}
            {chartType === 'bar' &&
              data.map((pt, idx) => {
                const groupLeft = padLeft + idx * stepX;
                const innerPad = Math.max(2, stepX * 0.14);
                const availW = Math.max(4, stepX - innerPad * 2);
                const barsPerGroup = Math.max(1, visibleSeries.length);
                const gap = barsPerGroup > 1 ? 2 : 0;
                const singleW = Math.max(2, (availW - gap * (barsPerGroup - 1)) / barsPerGroup);

                return (
                  <g key={pt.bucketKey}>
                    {visibleSeries.map((s, sIdx) => {
                      const val = Number(pt.values[s.id] ?? 0);
                      const yVal = valueToY(val);
                      const rectY = Math.min(yVal, zeroY);
                      const rectH = Math.max(val === 0 ? 0 : 1.5, Math.abs(zeroY - yVal));
                      const x = groupLeft + innerPad + sIdx * (singleW + gap);
                      return (
                        <rect
                          key={s.id}
                          x={x}
                          y={rectY}
                          width={singleW}
                          height={rectH}
                          rx={Math.min(2.5, singleW / 2)}
                          fill={s.color}
                          fillOpacity={s.dashed ? 0.35 : 0.9}
                          stroke={s.dashed ? s.color : 'none'}
                          strokeWidth={s.dashed ? 1.2 : 0}
                          strokeDasharray={s.dashed ? '3 2' : undefined}
                        />
                      );
                    })}
                  </g>
                );
              })}

            {/* Line Mode (also overlays dashed comparison lines cleanly in Line mode) */}
            {chartType === 'line' &&
              [...solidVisible, ...dashedVisible].map((s) => {
                const pts = data.map((pt, idx) => {
                  const cx = padLeft + idx * stepX + stepX / 2;
                  const cy = valueToY(Number(pt.values[s.id] ?? 0));
                  return { cx, cy, val: Number(pt.values[s.id] ?? 0) };
                });
                const polylinePoints = pts.map((p) => `${p.cx},${p.cy}`).join(' ');
                return (
                  <g key={s.id}>
                    {pts.length > 1 && (
                      <polyline
                        fill="none"
                        stroke={s.color}
                        strokeWidth={s.dashed ? 2 : 2.5}
                        strokeDasharray={s.dashed ? '5 4' : undefined}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={polylinePoints}
                      />
                    )}
                    {pts.map((p, idx) => (
                      <circle
                        key={idx}
                        cx={p.cx}
                        cy={p.cy}
                        r={activeIndex === idx ? 4.5 : pts.length > 20 ? 2 : 3}
                        fill={s.dashed ? '#FFFFFF' : s.color}
                        stroke={s.color}
                        strokeWidth={1.75}
                      />
                    ))}
                  </g>
                );
              })}

            {/* X-axis labels */}
            {data.map((pt, idx) => {
              if (idx % labelInterval !== 0 && idx !== data.length - 1) return null;
              const cx = padLeft + idx * stepX + stepX / 2;
              return (
                <text
                  key={pt.bucketKey}
                  x={cx}
                  y={height - 12}
                  textAnchor="middle"
                  fontSize={10}
                  className={printMode ? 'fill-slate-600' : 'fill-slate-500 dark:fill-slate-400'}
                >
                  {locale === 'km' ? pt.labelKm : pt.labelEn}
                </text>
              );
            })}

            {/* Invisible interactive hit columns */}
            {!printMode &&
              data.map((pt, idx) => (
                <rect
                  key={`hit-${pt.bucketKey}`}
                  x={padLeft + idx * stepX}
                  y={padTop}
                  width={stepX}
                  height={plotH + padBottom}
                  fill="transparent"
                  className="cursor-crosshair"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => setActiveIndex(idx === activeIndex ? null : idx)}
                />
              ))}
          </svg>

          {/* Interactive Details Strip below chart when hovering/clicking a bucket */}
          {hoveredPoint && !printMode && (
            <div className="mt-2 px-3.5 py-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                <span>{locale === 'km' ? hoveredPoint.labelKm : hoveredPoint.labelEn}</span>
                <span className="font-mono text-[11px] text-slate-500">({hoveredPoint.bucketKey})</span>
                {hoveredPoint.compareLabelEn && (
                  <span className="text-[11px] font-normal text-slate-500">
                    vs {locale === 'km' ? hoveredPoint.compareLabelKm : hoveredPoint.compareLabelEn}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {visibleSeries.map((s) => (
                  <div key={s.id} className="inline-flex items-center gap-1.5 tabular-nums">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: s.color }} />
                    <span className="text-slate-500 dark:text-slate-400">
                      {locale === 'km' ? s.labelKm : s.labelEn}:
                    </span>
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {formatMoney(Number(hoveredPoint.values[s.id] ?? 0), 'USD')}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ProfitStructureBar({
  netRevenueUsd,
  cogsUsd,
  totalExpensesUsd,
  netProfitUsd,
  locale,
  printMode = false,
}: {
  netRevenueUsd: number;
  cogsUsd: number;
  totalExpensesUsd: number;
  netProfitUsd: number;
  locale: Locale;
  printMode?: boolean;
}) {
  const denom = Math.max(0.01, netRevenueUsd);
  const cogsPct = netRevenueUsd > 0 ? Math.min(100, (Math.max(0, cogsUsd) / denom) * 100) : 0;
  const expPct = netRevenueUsd > 0 ? Math.min(100 - cogsPct, (Math.max(0, totalExpensesUsd) / denom) * 100) : 0;
  const profitPct = netRevenueUsd > 0 ? Math.max(0, 100 - cogsPct - expPct) : 0;
  const actualMarginPct = netRevenueUsd > 0 ? (netProfitUsd / denom) * 100 : 0;

  const cardBg = printMode
    ? 'bg-white text-slate-900 border-slate-300'
    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800';

  const items = [
    {
      key: 'cogs',
      label: locale === 'km' ? 'ថ្លៃដើមទំនិញលក់ (COGS)' : 'Cost of Goods Sold',
      amount: cogsUsd,
      pct: netRevenueUsd > 0 ? (cogsUsd / denom) * 100 : 0,
      color: '#D97706',
    },
    {
      key: 'expenses',
      label: locale === 'km' ? 'ចំណាយប្រតិបត្តិការ និងផ្សេងៗ' : 'Operating & Other Expenses',
      amount: totalExpensesUsd,
      pct: netRevenueUsd > 0 ? (totalExpensesUsd / denom) * 100 : 0,
      color: '#DC2626',
    },
    {
      key: 'netProfit',
      label: locale === 'km' ? 'ប្រាក់ចំណេញ / (ខាត) សុទ្ធ' : 'Net Profit / (Loss)',
      amount: netProfitUsd,
      pct: actualMarginPct,
      color: netProfitUsd >= 0 ? '#16A34A' : '#991B1B',
    },
  ];

  return (
    <div className={`rounded-xl border ${cardBg} p-4 sm:p-5 flex flex-col justify-between space-y-4`}>
      <div>
        <h3 className="text-sm font-semibold">
          {locale === 'km' ? 'រចនាសម្ព័ន្ធចំណូល និងចំណាយ' : 'Revenue & Cost Structure'}
        </h3>
        <p className={`text-[11px] mt-0.5 ${printMode ? 'text-slate-600' : 'text-slate-500 dark:text-slate-400'}`}>
          {locale === 'km'
            ? 'សមាមាត្រធៀបនឹងចំណូលលក់សុទ្ធ'
            : 'Breakdown against Net Sales Revenue'}
        </p>
      </div>

      <div className="space-y-2">
        <div className="h-4 w-full rounded-full overflow-hidden bg-slate-100 dark:bg-slate-800 flex">
          {cogsPct > 0 && <div style={{ width: `${cogsPct}%`, backgroundColor: '#D97706' }} />}
          {expPct > 0 && <div style={{ width: `${expPct}%`, backgroundColor: '#DC2626' }} />}
          {profitPct > 0 && netProfitUsd > 0 && (
            <div style={{ width: `${profitPct}%`, backgroundColor: '#16A34A' }} />
          )}
        </div>
        <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
          <span>{locale === 'km' ? 'ចំណូលសុទ្ធ ១០០%' : '100% Net Revenue'}</span>
          <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
            {formatMoney(netRevenueUsd, 'USD')}
          </span>
        </div>
      </div>

      <div className="space-y-2.5 pt-1 border-t border-slate-100 dark:border-slate-800">
        {items.map((item) => (
          <div key={item.key} className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: item.color }} />
              <span className="truncate text-slate-700 dark:text-slate-300">{item.label}</span>
            </div>
            <div className="text-right tabular-nums shrink-0">
              <span className="font-mono font-semibold">{formatMoney(item.amount, 'USD')}</span>
              <span className="ml-1.5 text-[11px] text-slate-500 font-mono">
                ({item.pct.toFixed(1)}%)
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function HorizontalRankingChart({
  title,
  subtitle,
  items,
  locale,
  barColor = '#087F75',
  printMode = false,
}: {
  title: string;
  subtitle?: string;
  items: ReportRankingItem[];
  locale: Locale;
  barColor?: string;
  printMode?: boolean;
}) {
  const maxVal = Math.max(0.01, ...items.map((it) => Math.max(0, it.valueUsd)));
  const cardBg = printMode
    ? 'bg-white text-slate-900 border-slate-300'
    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800';

  return (
    <div className={`rounded-xl border ${cardBg} p-4 sm:p-5 space-y-3`}>
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {subtitle && (
          <p className={`text-[11px] ${printMode ? 'text-slate-600' : 'text-slate-500 dark:text-slate-400'}`}>
            {subtitle}
          </p>
        )}
      </div>
      {items.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500">
          {locale === 'km' ? 'មិនមានទិន្នន័យសម្រាប់ចំណាត់ថ្នាក់ទេ។' : 'No ranking items available.'}
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((item, idx) => {
            const pct = Math.max(2, Math.min(100, (Math.max(0, item.valueUsd) / maxVal) * 100));
            return (
              <div key={`${item.key}-${idx}`} className="space-y-1">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-[11px] text-slate-400 w-5 shrink-0">
                      #{idx + 1}
                    </span>
                    <span className="font-medium truncate">
                      {locale === 'km' ? item.labelKm : item.labelEn}
                    </span>
                    {item.subLabel && (
                      <span className="text-[11px] text-slate-500 font-mono shrink-0">
                        ({item.subLabel})
                      </span>
                    )}
                  </div>
                  <span className="font-mono font-semibold tabular-nums shrink-0">
                    {formatMoney(item.valueUsd, 'USD')}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${pct}%`, backgroundColor: barColor }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PeriodComparisonTable({
  title,
  periodALabel,
  periodBLabel,
  rows,
  locale,
  printMode = false,
}: {
  title: string;
  periodALabel: string;
  periodBLabel: string;
  rows: ReportComparisonRow[];
  locale: Locale;
  printMode?: boolean;
}) {
  const formatVal = (val: number, fmt: ReportComparisonRow['format']) => {
    if (fmt === 'currency_usd') return formatMoney(val, 'USD');
    if (fmt === 'percent') return `${val.toFixed(2)}%`;
    return Math.round(val).toLocaleString();
  };

  const cardBg = printMode
    ? 'bg-white text-slate-900 border-slate-300'
    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800';

  return (
    <div className={`rounded-xl border ${cardBg} overflow-hidden`}>
      <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <div className="text-[11px] text-slate-500 font-mono tabular-nums">
          <span>{periodALabel}</span>
          <span className="mx-2 text-slate-400">vs</span>
          <span>{periodBLabel}</span>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead
            className={
              printMode
                ? 'bg-slate-100 border-b border-slate-300 font-semibold text-slate-700'
                : 'bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 font-semibold text-slate-600 dark:text-slate-300'
            }
          >
            <tr>
              <th className="px-4 py-3">{locale === 'km' ? 'មាត្រដ្ឋាន' : 'Metric'}</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">
                {locale === 'km' ? 'គ្រាបច្ចុប្បន្ន' : 'Current Period'}
              </th>
              <th className="px-4 py-3 text-right whitespace-nowrap">
                {locale === 'km' ? 'គ្រាប្រៀបធៀប' : 'Comparison Period'}
              </th>
              <th className="px-4 py-3 text-right whitespace-nowrap">
                {locale === 'km' ? 'គម្លាត និង %' : 'Change & %'}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
            {rows.map((r) => (
              <tr key={r.metricKey} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                <td className="px-4 py-2.5 font-medium">{locale === 'km' ? r.labelKm : r.labelEn}</td>
                <td className="px-4 py-2.5 text-right font-mono font-semibold">
                  {formatVal(r.currentValue, r.format)}
                </td>
                <td className="px-4 py-2.5 text-right font-mono text-slate-600 dark:text-slate-400">
                  {formatVal(r.previousValue, r.format)}
                </td>
                <td className="px-4 py-2.5 text-right">
                  <DeltaBadgeText
                    delta={r.deltaValue}
                    deltaPct={r.deltaPct}
                    format={r.format}
                    higherIsBetter={r.higherIsBetter}
                    locale={locale}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
