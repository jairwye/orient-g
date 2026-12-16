"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Bar,
  ComposedChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  BUSINESS_CHART_COLORS,
  BUSINESS_X_AXIS,
  BUSINESS_Y_AXIS,
  BUSINESS_Y_AXIS_WIDTH,
  CHART_CHROME,
} from "../../lib/business_chart_colors";
import { averageOfValidMonths } from "../../lib/business_avg";
import { OG_FLUID_LAYOUT } from "../../lib/fluid_type";
import { formatDecimal1 } from "./format";
import type { MonthlySeries } from "./types";

/** 上年刻度：Tableau 式参考记号（非贯穿折线）。深色浅锌白 #e4e4e7，浅色深中性灰（theme.css --og-chart-prev-tick） */
export const PREV_YEAR_TICK = CHART_CHROME.prevTick;
/** 全年平均虚线：站点蓝浅蓝版（theme.css --og-chart-avg-line，深浅色各自可读） */
export const AVG_LINE_COLOR = CHART_CHROME.avgLine;
/** Y 轴占位（与 YAxis width 一致），用于按 plot 宽算柱比例 */
const Y_AXIS_W = BUSINESS_Y_AXIS_WIDTH;

/** 有效上年点：null/空/0 视为无数据，不画刻度 */
function hasPriorValue(v: number | null | undefined): v is number {
  return v != null && v !== 0;
}

type TickShapeProps = {
  cx?: number;
  cy?: number;
  tickHalf?: number;
};

/** 每个 category 一条短水平刻度；宽度随柱宽比例，略宽于本年柱 */
function PrevYearTickMark({ cx, cy, tickHalf = 12 }: TickShapeProps) {
  if (cx == null || cy == null || Number.isNaN(cx) || Number.isNaN(cy)) return null;
  return (
    <g>
      <line
        x1={cx - tickHalf}
        y1={cy}
        x2={cx + tickHalf}
        y2={cy}
        stroke={PREV_YEAR_TICK}
        strokeWidth={2.25}
        strokeLinecap="round"
      />
    </g>
  );
}

function YoyTooltip({
  active,
  payload,
  label,
  average,
  averageLabel,
}: {
  active?: boolean;
  payload?: { name: string; value?: number | null; dataKey: string }[];
  label?: string;
  average?: number | null;
  averageLabel?: string;
}) {
  if (!active || !payload?.length || label == null) return null;
  const items = payload.filter(
    (entry): entry is { name: string; value: number; dataKey: string } => entry.value != null
  );
  return (
    <div className="rounded-md border border-zinc-600 bg-zinc-900 px-3 py-2 shadow-lg">
      <p className="mb-1.5 text-xs font-medium text-zinc-400">{label}</p>
      <ul className="space-y-0.5 text-sm tabular-nums text-zinc-100">
        {items.map((entry) => (
          <li key={entry.dataKey}>
            {entry.name}: {formatDecimal1(entry.value)}
          </li>
        ))}
        {average != null && averageLabel && (
          <li style={{ color: AVG_LINE_COLOR }}>
            {averageLabel}: {formatDecimal1(average)}
          </li>
        )}
      </ul>
    </div>
  );
}

/**
 * 纯 React 固定图例（不用 Recharts Legend / payload）。
 * 即使无上年刻度数据，仍显示「本年」「上年」。
 */
function YoyLegend({
  currentLabel,
  previousLabel,
  averageLabel,
}: {
  currentLabel: string;
  previousLabel: string;
  /** 有值才显示「本年平均」虚线图例项 */
  averageLabel?: string;
}) {
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-0.5 pr-1 text-[11px] text-zinc-400">
      <span className="flex min-w-0 items-center gap-1 whitespace-nowrap">
        <i
          className="inline-block h-2 w-2 shrink-0 rounded-sm"
          style={{ background: BUSINESS_CHART_COLORS.current }}
        />
        {currentLabel}
      </span>
      <span className="flex min-w-0 items-center gap-1 whitespace-nowrap">
        <i
          className="inline-block h-[2px] w-3 shrink-0 rounded-full"
          style={{ background: PREV_YEAR_TICK }}
        />
        {previousLabel}
      </span>
      {averageLabel && (
        <span className="flex min-w-0 items-center gap-1 whitespace-nowrap">
          <svg width="14" height="2" aria-hidden className="shrink-0 overflow-visible">
            <line
              x1="0"
              y1="1"
              x2="14"
              y2="1"
              stroke={AVG_LINE_COLOR}
              strokeWidth={1.5}
              strokeDasharray="3 2"
            />
          </svg>
          {averageLabel}
        </span>
      )}
    </div>
  );
}

/** 按容器宽 / category 数算柱宽、刻度半宽、圆角（有上下限） */
function computeBarGeometry(containerW: number, categoryCount: number) {
  const n = Math.max(1, categoryCount);
  const plotW = Math.max(0, containerW - Y_AXIS_W);
  const catW = plotW / n;
  // 本年柱：约占 category 槽 58%，夹在 20–56px
  const barSize = Math.round(Math.min(56, Math.max(20, catW * 0.58)));
  // 上年刻度全宽：比柱更宽（约 1.22×），再取半宽供 SVG line
  const tickFull = Math.round(Math.min(72, Math.max(barSize + 4, barSize * 1.22)));
  const tickHalf = tickFull / 2;
  // 比例圆角：约柱宽 22%，夹在 4–12px
  const barRx = Math.round(Math.min(12, Math.max(4, barSize * 0.22)));
  return { barSize, tickHalf, barRx };
}

/**
 * 月度同比：本年蓝渐变柱 + 上年短水平刻度（非白折线）。
 * 无有效上年数据时不渲染 Scatter 刻度层，但图例仍保留「本年 / 上年」。
 * @param alignTop 与左栏标题上沿齐：容器顶对齐、禁止垂直居中
 * @param currentLabel 本年系列的图例 / tooltip 文案（默认「本年」；资金卡传「本年现金流」）
 * @param previousLabel 上年系列的图例 / tooltip 文案（默认「上年」；资金卡传「上年现金流」）
 */
export function MonthlyYoyChart({
  data,
  alignTop = false,
  currentLabel = "本年",
  previousLabel = "上年",
  showAverage = false,
  averageLabel = "本年平均",
}: {
  data: MonthlySeries;
  alignTop?: boolean;
  currentLabel?: string;
  previousLabel?: string;
  /** 画贯穿全年（X 轴全宽）的本年平均虚线；仅流水卡开启 */
  showAverage?: boolean;
  averageLabel?: string;
}) {
  const gradientId = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState(() => computeBarGeometry(480, data.labels.length || 12));

  const chartData = useMemo(
    () =>
      data.labels.map((name, i) => {
        const prev = data.previousYear[i];
        return {
          name,
          本年: data.currentYear[i] ?? null,
          // 按月：无有效值 → null，Scatter 不画该点
          上年: hasPriorValue(prev) ? prev : null,
        };
      }),
    [data]
  );

  /** 本年平均：仅对已有月份（≤ 报告月，null 不计分母）求算术平均；无有效月 → null 不画线 */
  const average = useMemo(
    () => (showAverage ? averageOfValidMonths(data.currentYear) : null),
    [showAverage, data.currentYear]
  );

  /** 整系列无有效上年 → 不挂载 Scatter，避免空刻度层 */
  const hasAnyPriorTick = useMemo(
    () => chartData.some((row) => hasPriorValue(row.上年)),
    [chartData]
  );

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const apply = (w: number) => {
      setGeo(computeBarGeometry(w, chartData.length || 12));
    };
    apply(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w != null && w > 0) apply(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [chartData.length]);

  const { barSize, tickHalf, barRx } = geo;

  return (
    <div
      ref={wrapRef}
      className={`flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-hidden ${
        alignTop ? `h-full justify-start ${OG_FLUID_LAYOUT.chartFill}` : OG_FLUID_LAYOUT.chartMinH
      }`}
    >
      <YoyLegend
        currentLabel={currentLabel}
        previousLabel={previousLabel}
        averageLabel={average != null ? averageLabel : undefined}
      />
      <div className="min-h-0 min-w-0 flex-1">
        <ResponsiveContainer width="100%" height="100%" minHeight={120}>
          <ComposedChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id={gradientId} x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor={BUSINESS_CHART_COLORS.current} stopOpacity={0.25} />
                <stop offset="100%" stopColor={BUSINESS_CHART_COLORS.current} stopOpacity={1} />
              </linearGradient>
            </defs>
            <XAxis dataKey="name" {...BUSINESS_X_AXIS} />
            <YAxis {...BUSINESS_Y_AXIS} tickFormatter={(v: number) => formatDecimal1(v)} />
            <Tooltip
              content={<YoyTooltip average={average} averageLabel={averageLabel} />}
              cursor={{ fill: "rgba(39,39,42,0.35)" }}
            />
            {/* 全年平均：水平虚线，ReferenceLine 跨满 plot 宽（X 轴全宽）；isFront 保证压在蓝柱上仍可见 */}
            {average != null && (
              <ReferenceLine
                y={average}
                stroke={AVG_LINE_COLOR}
                strokeWidth={1.5}
                strokeDasharray="5 4"
                ifOverflow="extendDomain"
                isFront
              />
            )}
            <Bar
              dataKey="本年"
              name={currentLabel}
              fill={`url(#${gradientId})`}
              radius={[barRx, barRx, 0, 0]}
              barSize={barSize}
              maxBarSize={56}
            />
            {hasAnyPriorTick && (
              <Scatter
                dataKey="上年"
                name={previousLabel}
                fill={PREV_YEAR_TICK}
                shape={(props: TickShapeProps) => (
                  <PrevYearTickMark cx={props.cx} cy={props.cy} tickHalf={tickHalf} />
                )}
                isAnimationActive={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
