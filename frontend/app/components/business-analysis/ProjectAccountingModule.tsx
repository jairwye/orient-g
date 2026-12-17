"use client";

import { Fragment, useMemo } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import {
  CartesianGrid,
  Cell,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { OgScrollArea } from "../OgCustomScrollbar";
import {
  BUSINESS_CHART_COLORS,
  BUSINESS_GRID,
  BUSINESS_PANEL,
  BUSINESS_SERIES_EXTRA,
  BUSINESS_TREND_COLORS,
  BUSINESS_X_AXIS,
  BUSINESS_Y_AXIS,
  CHART_CHROME,
} from "../../lib/business_chart_colors";
import { OG_FLUID_TEXT } from "../../lib/fluid_type";
import { calcKpiRate } from "../../lib/business_chart_math";
import { resolveYoyBasis, yoyBasisLabel } from "../../lib/business_yoy_basis";
import { LOLLI_CLIP_T, isSoftClipped, softClipFractions } from "../../lib/lollipop_scale";
import { formatDecimal1 } from "./format";
import { FundsRatioBar } from "./KpiCard";
import { PREV_YEAR_TICK } from "./MonthlyYoyChart";
import { TabCarouselPanel } from "./TabCarouselPanel";
import { useProjectAccounting } from "./useBusinessAnalysis";
import type { ProjectAccountingPayload } from "./types";

function categoryColor(category: string): string {
  if (category === "端游") return BUSINESS_CHART_COLORS.current;
  if (category === "手游") return BUSINESS_SERIES_EXTRA.lime;
  return BUSINESS_CHART_COLORS.lastYear;
}

/** 单个指标：数值 + 标签，左侧细竖线（参考图版式，紧凑尺寸） */
function Metric({
  value,
  label,
  tone,
  sub,
  rule = false,
  align = "left",
  big = false,
}: {
  value: string;
  label?: string;
  tone?: "pos" | "neg";
  sub?: string;
  rule?: boolean;
  align?: "left" | "center" | "right";
  /** 主数字：无副标签，字号流体放大，纵向在整行高度内居中（竖线仍贯通整行） */
  big?: boolean;
}) {
  const alignCls =
    align === "right" ? "text-right justify-end" : align === "center" ? "text-center justify-center" : "";
  const toneColor =
    tone === "pos"
      ? BUSINESS_TREND_COLORS.up
      : tone === "neg"
        ? BUSINESS_TREND_COLORS.down
        : undefined;
  return (
    <div
      className={
        `min-w-0 ${rule ? "relative pl-2.5" : ""} ${alignCls} ` +
        (big ? "flex items-center self-stretch" : "")
      }
    >
      {rule ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 w-0 border-l border-zinc-800"
        />
      ) : null}
      <p
        className={
          `flex min-w-0 items-center gap-1 truncate font-bold tabular-nums leading-tight ${alignCls} ` +
          (toneColor ? "" : "og-text-strong")
        }
        style={{
          ...(toneColor ? { color: toneColor } : null),
          /* 主数字：随网格宽度（cqw）与所在段高（cqh）取小，流体放大并设上下限；
           * 次级数字：随段高缩放（段高 ≥ ~106px 为 17px） */
          fontSize: big ? "clamp(1rem, min(6cqw, 26cqh), 2rem)" : "clamp(0.6875rem, 16cqh, 1.0625rem)",
        }}
      >
        {tone === "pos" && <TrendingUp className="h-3.5 w-3.5 shrink-0" />}
        {tone === "neg" && <TrendingDown className="h-3.5 w-3.5 shrink-0" />}
        {value}
      </p>
      {label || sub ? (
        <p className="mt-0.5 truncate text-zinc-400" style={{ fontSize: "clamp(0.5625rem, 10.4cqh, 0.6875rem)" }}>
          {label}
          {sub ? <span className="text-zinc-500"> · {sub}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

function pct(v: number | null | undefined): string {
  return v == null ? "—" : `${Number(v).toFixed(1)}%`;
}

/** 嵌入轮播内容框（框已有边/圆角，这里仅留内边距） */
const EMBEDDED_PANEL = "flex h-full min-h-0 min-w-0 flex-col overflow-hidden p-[var(--og-space-4)]";

/** 列表贴卡片右缘：-mr-4 抵消 p-4，自绘条叠在卡片右缘 */
const LIST_SCROLL_SHELL = "min-h-0 flex-1 -mr-4 w-[calc(100%+1rem)] [container-type:size]";
const LIST_SCROLL_CONTENT = "pr-4";

function signed(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${formatDecimal1(Math.abs(v))}`;
}

/** 数字负号统一为「−」，避免与页面的正负号风格不一致 */
function fmtNeg(v: number): string {
  const s = formatDecimal1(v);
  return s.startsWith("-") ? `−${s.slice(1)}` : s;
}

/** 带符号百分比：正数加 +，负数用「−」 */
function signedPct(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;
}

type ProjectCardData = ProjectAccountingPayload["cards"][number];

/**
 * 全项目 / 端游 / 手游：同一套行结构（标题列 + 3 列 × 2 行，字段顺序与对齐一致）。
 * 三段平铺于同一张总卡，仅用细分隔线，不再套内嵌小卡。
 * 上行：流水(大号主数字) / 同比(额+率) / KPI 达成率；下行：利润(大号主数字) / 同比(额+率) / 利润率
 */
function SummaryRow({ card }: { card: ProjectCardData }) {
  // 有上年同期数才显示同比块（null / undefined / 0 均视为无）；无则中间块不渲染，右块仍落第 3 列右对齐
  const hasFlowPrior = card.flowLastYear != null && card.flowLastYear !== 0;
  const hasProfitPrior = card.profitLastYear != null && card.profitLastYear !== 0;
  const displayTitle = card.title === "全项目" ? "总体" : card.title;

  /* 行标签（流水 / 利润）：竖排直立（两字竖着排），在所在行高度内上下居中、列内水平居中；
   * 位于标题列与竖线之间 */
  const rowLabel = (text: string) => (
    <div className="col-start-2 flex min-w-0 items-center justify-center self-stretch">
      <span
        className={`${OG_FLUID_TEXT.muted} font-medium leading-none tracking-widest text-zinc-500`}
        style={{
          writingMode: "vertical-rl",
          textOrientation: "upright",
          /* 行标签（两字竖排）随段高缩放，避免小视口下撑高行 */
          fontSize: "clamp(0.6875rem, 13cqh, 1rem)",
        }}
      >
        {text}
      </span>
    </div>
  );

  return (
    /* 单一网格：标题(跨两行) | 行标签 | 3 数据列；三段共用同一列结构，竖向天然对齐 */
    <div
      data-summary-grid=""
      className="grid min-w-0 grid-cols-[1.5rem_1.25rem_minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,1fr)] items-start gap-x-[var(--og-space-2)]"
      style={{ containerType: "inline-size", rowGap: "clamp(0.125rem, 5cqh, var(--og-space-2))" }}
    >
      {/* 段标题：直立单字纵向排布，跨两行整段高度「上下两端对齐」（首字顶贴段首行顶、末字底贴段末行底）、
       * 列内水平居中；层级高于行标签（tab > muted）。padding 补偿字形/数字行盒的内部留白，随段高 cqh 缩放 */}
      <div
        data-summary-title=""
        className="col-start-1 row-span-2 flex min-w-0 flex-col items-center justify-between self-stretch"
        style={{ paddingTop: "3.2cqh", paddingBottom: "4cqh" }}
      >
        {Array.from(displayTitle).map((ch, idx) => (
          <span
            key={`${ch}-${idx}`}
            className={`${OG_FLUID_TEXT.tab} font-semibold leading-none text-zinc-300`}
          >
            {ch}
          </span>
        ))}
      </div>
      {/* 三列等宽铺满：左列左对齐 / 中列居中 / 右列右对齐（贴卡片内容右缘） */}
      {rowLabel("流水")}
      <Metric value={formatDecimal1(card.flow)} rule big />
      {hasFlowPrior ? (
        <Metric
          value={signed(card.flowYoy)}
          tone={card.flowYoy >= 0 ? "pos" : "neg"}
          label="同比"
          sub={card.flowYoyRate != null ? `${card.flowYoyRate.toFixed(1)}%` : "—"}
          align="center"
        />
      ) : null}
      <div className="col-start-5 min-w-0">
        <Metric value={pct(card.kpiRate)} label="KPI 达成率" align="right" />
      </div>

      {rowLabel("利润")}
      <Metric value={formatDecimal1(card.profit)} rule big />
      {hasProfitPrior ? (
        <Metric
          value={signed(card.profitYoy)}
          tone={card.profitYoy >= 0 ? "pos" : "neg"}
          label="同比"
          sub={card.profitYoyRate != null ? `${card.profitYoyRate.toFixed(1)}%` : "—"}
          align="center"
        />
      ) : null}
      <div className="col-start-5 min-w-0">
        <Metric value={pct(card.profitMargin)} label="利润率" align="right" />
      </div>
    </div>
  );
}

/** 3.1：一张总卡，全项目 / 端游 / 手游三段结构一致、平铺（细分隔线，无卡中卡）；视口适配，无滚动条 */
function CardRow({ data }: { data: ProjectAccountingPayload }) {
  const total = data.cards.find((c) => c.title === "全项目") ?? data.cards[data.cards.length - 1];
  const subs = data.cards.filter((c) => c !== total);
  const rows = [total, ...subs];

  return (
    <div className={`flex min-h-0 flex-1 flex-col ${BUSINESS_PANEL.cardPad}`}>
      {rows.map((c, i) => (
        <Fragment key={c.title}>
          {/* 段间分隔：两端渐消细线（与经营总览同一套 via-zinc-800，浅色主题由 theme.css 重映射） */}
          {i > 0 ? (
            <div
              aria-hidden
              data-section-divider=""
              className="h-px shrink-0 bg-gradient-to-r from-transparent via-zinc-800 to-transparent"
            />
          ) : null}
          {/* 每段是尺寸容器（container-type:size）：段高由 flex-1 均分卡高，内部字号/行距用 cqh 随段高缩放 */}
          <div className="min-h-0 min-w-0 flex-1" data-summary-seg="" style={{ containerType: "size" }}>
            <div
              className="flex h-full min-w-0 flex-col justify-center"
              style={{
                paddingTop: i === 0 ? 0 : "clamp(0.125rem, 6cqh, var(--og-space-2))",
                paddingBottom: i === rows.length - 1 ? 0 : "clamp(0.125rem, 6cqh, var(--og-space-2))",
              }}
            >
              <SummaryRow card={c} />
            </div>
          </div>
        </Fragment>
      ))}
    </div>
  );
}

/**
 * 3.2：海外流水占比。
 * 数据（总流水 / 海外 / 国内）单行排列；柱复用经营总览资金卡的 FundsRatioBar
 * （1.4rem 高、站点蓝 0.25→1 渐变、白刻度线、百分比在条上）。图例暂不显示。
 */
function OverseasRatioCard({ data }: { data: ProjectAccountingPayload }) {
  const domestic = data.overseasRatio.domestic;
  const overseas = data.overseasRatio.overseas;
  const total = domestic + overseas;
  const pctOf = (v: number) => (total > 0 ? (v / total) * 100 : 0);

  const overseasPct = Math.min(100, Math.max(0, pctOf(overseas)));
  /* 数据项字号/字重/色与经营总览资金卡副数据（FundsLabelAmount）一致：
   * 标签 body·medium·zinc-500、金额 tab·semibold·zinc-500，基线对齐 */
  const dataItem = (label: string, amount: string, cls: string) => (
    <span className={`inline-flex min-w-0 items-baseline gap-x-[var(--og-space-2)] leading-none ${cls}`}>
      <span className={`shrink-0 truncate leading-none ${OG_FLUID_TEXT.body} font-medium tracking-wide text-zinc-500`}>
        {label}
      </span>
      <span className={`min-w-0 truncate tabular-nums leading-none ${OG_FLUID_TEXT.tab} font-semibold text-zinc-500`}>
        {amount}
      </span>
    </span>
  );

  /* 高度随内容（shrink-0，无 h-full / 无 flex-1 留白）；多余高度由父列让给左 1 卡片 */
  return (
    <div className={`flex min-h-0 flex-col ${BUSINESS_PANEL.cardPad}`} data-overseas-card="">
      <p className="mb-1 shrink-0 truncate text-sm font-medium text-zinc-300">海外流水占比</p>

      <div className="flex min-w-0 flex-col gap-[var(--og-space-2)]">
        {/* 数据单行：不换行；窄时各段 truncate，不裁切相邻段 */}
        <div
          data-overseas-data-row=""
          className="flex min-w-0 shrink-0 flex-nowrap items-baseline justify-between gap-x-[var(--og-space-2)] whitespace-nowrap"
        >
          {dataItem("总流水", formatDecimal1(total), "justify-start")}
          {dataItem("海外", formatDecimal1(overseas), "justify-center")}
          {dataItem("国内", formatDecimal1(domestic), "justify-end")}
        </div>
        <FundsRatioBar ratioPct={total > 0 ? overseasPct : undefined} align="left" heightClass="h-[2rem]" />
      </div>
    </div>
  );
}

type ScatterPoint = ProjectAccountingPayload["flowProfitScatter"][number] & { z: number };

function FlowProfitScatterTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { payload: ScatterPoint }[];
}) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-md border border-zinc-600 bg-zinc-900 px-3 py-2 shadow-lg">
      <p className="mb-1.5 text-xs font-medium text-zinc-400">{p.name}</p>
      <ul className="space-y-0.5 text-sm tabular-nums text-zinc-100">
        <li>流水：{formatDecimal1(p.flow)}</li>
        <li>利润：{formatDecimal1(p.profit)}</li>
      </ul>
    </div>
  );
}

/** 生成「整齐」的整数刻度（1/2/5 × 10^n，最小步长 1），让坐标轴落在 100、500 这类整数上。 */
function niceIntegerTicks(min: number, max: number, target = 5): { domain: [number, number]; ticks: number[] } {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) {
    const v = Number.isFinite(max) ? max : 0;
    return { domain: [v - 1, v + 1], ticks: [v - 1, v, v + 1] };
  }
  const rough = Math.abs(max - min) / Math.max(2, target);
  const mag = Math.pow(10, Math.floor(Math.log10(rough || 1)));
  const norm = rough / mag;
  const step = Math.max(1, (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step * 1e-9; v += step) ticks.push(Number(v.toFixed(6)));
  return { domain: [lo, hi], ticks };
}

/**
 * 流水-利润分布：左右留白对称。
 * 左：Y 轴刻度文字左缘贴齐面板标题左缘（margin.left=0，YAxis 宽度仅容纳 4 位刻度）；
 * 右：仅留 X 轴末刻度文字半宽，使绘图区右缘贴齐面板内容右缘（与标题行右缘一致）。
 */
/**
 * 轴 / 网格统一取 BUSINESS_X_AXIS / BUSINESS_Y_AXIS / BUSINESS_GRID（business_chart_colors.ts）；
 * 此处仅把 Y 轴宽度覆盖为 SCATTER_YAXIS_W（紧凑 4 位刻度，对齐面板标题左缘）。
 * 零线 / 均值线用 BUSINESS_CHART_COLORS.lastYear（#52525b）。
 */
const CHART_AXIS_LINE_STROKE = CHART_CHROME.axisLine;
const SCATTER_YAXIS_W = 34;
/** bottom=0：图表底贴满面板内容区；X 轴高度仅容纳刻度文字（≈ 轴线+tickMargin+字高），
 * 使刻度文字下缘距面板外框底 ≈ 面板内边距（与标题左缘内边距一致） */
const SCATTER_MARGIN = { top: 20, right: 12, bottom: 0, left: 0 } as const;
const SCATTER_PLOT_LEFT = SCATTER_MARGIN.left + SCATTER_YAXIS_W;
const SCATTER_XAXIS_H = 18;
/** 象限标签（亏损侧）贴绘图区底边：容器底 → margin.bottom → X 轴高度 */
const SCATTER_PLOT_BOTTOM = SCATTER_MARGIN.bottom + SCATTER_XAXIS_H;

function FlowProfitScatter({
  data,
  onSelectProject,
}: {
  data: ProjectAccountingPayload;
  onSelectProject: (name: string) => void;
}) {
  // 3.7 只统计端游 / 手游；亏损点排在最后绘制，保证显示在最上层
  const points = useMemo(
    () =>
      data.flowProfitScatter
        .filter((p) => p.category === "端游" || p.category === "手游")
        .sort((a, b) => Number(a.profit < 0) - Number(b.profit < 0))
        .map((p) => ({ ...p, z: Math.max(1, Math.abs(p.flow)) })),
    [data]
  );
  const categories = useMemo(
    () => Array.from(new Set(points.map((p) => p.category || "其他"))),
    [points]
  );

  const flows = points.length ? points.map((p) => p.flow) : [0];
  const profits = points.length ? points.map((p) => p.profit) : [0];
  const avgFlow = flows.reduce((s, v) => s + v, 0) / flows.length;
  const minFlow = Math.min(...flows, 0);
  const maxFlow = Math.max(...flows, 1);
  const minProfit = Math.min(...profits, 0);
  const maxProfit = Math.max(...profits, 1);
  // 留白，避免点贴边；同时保证亏损/负值不会被裁掉
  const xPad = (maxFlow - minFlow) * 0.08 || 1;
  const yPad = (maxProfit - minProfit) * 0.08 || 1;
  const xDomain: [number, number] = [minFlow - xPad, maxFlow + xPad];
  const yDomain: [number, number] = [minProfit - yPad, maxProfit + yPad];
  const xNice = niceIntegerTicks(xDomain[0], xDomain[1]);
  const yNice = niceIntegerTicks(yDomain[0], yDomain[1]);

  // 全项目利润率参考线：利润 = 利润率 × 流水，裁剪到当前坐标范围内
  const overallMargin = data.cards.find((c) => c.title === "全项目")?.profitMargin ?? null;
  let marginSegment: [{ x: number; y: number }, { x: number; y: number }] | null = null;
  if (overallMargin != null && Number.isFinite(overallMargin)) {
    const slope = overallMargin / 100;
    const candidates: { x: number; y: number }[] = [];
    for (const x of xDomain) {
      const y = slope * x;
      if (y >= yDomain[0] && y <= yDomain[1]) candidates.push({ x, y });
    }
    if (slope !== 0) {
      for (const y of yDomain) {
        const x = y / slope;
        if (x >= xDomain[0] && x <= xDomain[1]) candidates.push({ x, y });
      }
    }
    const unique = candidates.filter(
      (p, i, arr) => arr.findIndex((q) => Math.abs(q.x - p.x) < 1e-9 && Math.abs(q.y - p.y) < 1e-9) === i
    );
    if (unique.length >= 2) {
      unique.sort((a, b) => a.x - b.x);
      marginSegment = [unique[0], unique[unique.length - 1]];
    }
  }
  const MARGIN_LINE_COLOR = BUSINESS_SERIES_EXTRA.amber;

  return (
    <div className={`flex h-full min-h-0 flex-col ${BUSINESS_PANEL.cardPad}`}>
      <div className="mb-1 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-zinc-300">流水-利润分布</h3>
        <div className="flex flex-wrap items-center gap-3 text-[10px] text-zinc-400">
          {categories.map((c) => (
            <span key={c} className="flex items-center gap-1">
              <i className="inline-block h-2 w-2 rounded-full" style={{ background: categoryColor(c) }} />
              {c}
            </span>
          ))}
          <span className="flex items-center gap-1">
            <i className="inline-block h-2 w-2 rounded-full border border-red-500" style={{ background: "transparent" }} />
            亏损
          </span>
          {marginSegment && overallMargin != null && (
            <span className="flex items-center gap-1">
              <i className="inline-block h-px w-4" style={{ background: MARGIN_LINE_COLOR }} />
              全项目利润率 {overallMargin.toFixed(1)}%
            </span>
          )}
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {/* 象限标签固定在四角，避免压住数据点 */}
        <div className="pointer-events-none absolute inset-0 z-10">
          <span className="absolute top-1 text-[10px] text-zinc-500" style={{ left: SCATTER_PLOT_LEFT + 4 }}>低流水 · 盈利</span>
          <span className="absolute top-1 text-[10px] text-zinc-500" style={{ right: SCATTER_MARGIN.right + 4 }}>高流水 · 盈利</span>
          <span className="absolute text-[10px] text-zinc-500" style={{ left: SCATTER_PLOT_LEFT + 4, bottom: SCATTER_PLOT_BOTTOM + 2 }}>低流水 · 亏损</span>
          <span className="absolute text-[10px] text-zinc-500" style={{ right: SCATTER_MARGIN.right + 4, bottom: SCATTER_PLOT_BOTTOM + 2 }}>高流水 · 亏损</span>
        </div>

        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={SCATTER_MARGIN}>
            <CartesianGrid {...BUSINESS_GRID} />
            <XAxis
              {...BUSINESS_X_AXIS}
              type="number"
              dataKey="flow"
              name="流水"
              height={SCATTER_XAXIS_H}
              domain={xNice.domain}
              ticks={xNice.ticks}
              allowDecimals={false}
              tickFormatter={(v: number) => Math.round(v).toLocaleString("zh-CN")}
            />
            <YAxis
              {...BUSINESS_Y_AXIS}
              type="number"
              dataKey="profit"
              name="利润"
              width={SCATTER_YAXIS_W}
              domain={yNice.domain}
              ticks={yNice.ticks}
              allowDecimals={false}
              tickFormatter={(v: number) => Math.round(v).toLocaleString("zh-CN")}
            />
            <ZAxis type="number" dataKey="z" range={[60, 420]} />
            {/* 四象限底色：横轴平均流水分界，纵轴 0 分界（盈利/亏损） */}
            <ReferenceArea x1={avgFlow} x2={xNice.domain[1]} y1={0} y2={yNice.domain[1]} fill="#22c55e" fillOpacity={0.05} stroke="none" />
            <ReferenceArea x1={xNice.domain[0]} x2={avgFlow} y1={0} y2={yNice.domain[1]} fill="#38bdf8" fillOpacity={0.05} stroke="none" />
            <ReferenceArea x1={avgFlow} x2={xNice.domain[1]} y1={yNice.domain[0]} y2={0} fill="#f59e0b" fillOpacity={0.05} stroke="none" />
            <ReferenceArea x1={xNice.domain[0]} x2={avgFlow} y1={yNice.domain[0]} y2={0} fill="#ef4444" fillOpacity={0.05} stroke="none" />
            <ReferenceLine x={avgFlow} stroke={BUSINESS_CHART_COLORS.lastYear} strokeDasharray="4 4" />
            <ReferenceLine y={0} stroke={BUSINESS_CHART_COLORS.lastYear} strokeDasharray="4 4" />
            {marginSegment && (
              <ReferenceLine
                segment={marginSegment}
                stroke={MARGIN_LINE_COLOR}
                strokeDasharray="6 4"
                strokeWidth={1.5}
              />
            )}
            <Tooltip cursor={{ strokeDasharray: "3 3", stroke: CHART_AXIS_LINE_STROKE }} content={<FlowProfitScatterTooltip />} />
            <Scatter data={points} shape="circle">
              {points.map((p, i) => (
                <Cell
                  key={i}
                  fill={categoryColor(p.category)}
                  fillOpacity={0.85}
                  stroke={p.profit < 0 ? "#ef4444" : "none"}
                  strokeWidth={p.profit < 0 ? 1.5 : 0}
                  style={{ cursor: "pointer" }}
                  onClick={() => onSelectProject(p.name)}
                />
              ))}
            </Scatter>
          </ScatterChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/**
 * 3.3 + 3.5 合并：项目流水达成（实际 vs 目标，含上年参考）
 * 版式参考「Target Achievement」：左侧名称、右侧分段进度条、超出滚动。
 */
/** 项目同比增减额：增 = 站点蓝，减 = 瀑布/树图「亏损橙」 */
const DELTA_UP_COLOR = BUSINESS_CHART_COLORS.current;
const DELTA_DOWN_COLOR = BUSINESS_SERIES_EXTRA.orange;
const deltaColor = (v: number) => (v >= 0 ? DELTA_UP_COLOR : DELTA_DOWN_COLOR);

/**
 * 右侧轮播图示尺寸（流体）：三张表统一行高 = 列表可视高度 ÷ 10（基于 LIST_SCROLL_SHELL 的
 * 容器高度 cqh），默认视口直接显示约 10 行，其余通过 OgScrollArea 自绘滚动条查看。
 * 行内字号 / 柱高随行高放大（clamp 限幅，防变形）。
 */
const ROW_H = "max(2.75rem, 10cqh)"; // 单行总高
const BAR_H = `calc(${ROW_H} - 13px)`; // 柱本体高（扣除行内上下留白 8px + 条下刻度 5px）
const FS_NAME = `clamp(13px, calc(${ROW_H} * 0.22), 16px)`; // 项目名
const FS_VAL = `clamp(11px, calc(${ROW_H} * 0.18), 14px)`; // 主数值
/**
 * 项目流水 / 项目利润：主柱（本年实际，蓝）高度 = 项目名字号 × BAR_TO_FONT_RATIO（当前 2.2，建议 1.8~2.2，微调只改此值）。
 * 底层全高柱（KPI-B / 上年全年）与上年同期刻度保持原相对比例：主柱占 BAR_MAIN_FRAC（72%），
 * 故整体柱区高 = 主柱高 ÷ 0.72；柱区在行内垂直居中（含条下 5px 刻度条的对称留白）。
 * 项目同比增减额图仍用 BAR_H，不受此比例影响。
 */
const BAR_TO_FONT_RATIO = 2.2; // 改前≈2.75，1.2 过细；1.8~2.2 可微调
const BAR_MAIN_FRAC = 0.72;
const BAR_AXIS_GAP = 5; // 条下刻度条高度（px）；柱区顶部同量留白，使柱本体在行内居中
const BAR_ROW_PAD = 2; // 柱区+上下留白与行边界之间的最小安全余量（px，上下合计）
/** 柱区高 = min(按字号比例，行内可用高度)：矮视口行高触底（2.75rem）时自动封顶，不溢出、不重叠，仍居中 */
const BAR_H_CHART = `min(calc(${FS_NAME} * ${BAR_TO_FONT_RATIO} / ${BAR_MAIN_FRAC}), calc(${ROW_H} - ${2 * BAR_AXIS_GAP + BAR_ROW_PAD}px))`;
const BAR_RADIUS = "0.375rem"; // 柱外端圆角（同 MonthlyYoyChart 圆角思路）

/** 本年蓝渐变（同 MonthlyYoyChart：current 0.25→1），从零轴向外端渐实；负值反向 */
function barGradient(color: string, negative: boolean): string {
  return `linear-gradient(to ${negative ? "left" : "right"}, ${color}40, ${color})`;
}
function currentGradient(negative: boolean): string {
  return barGradient(BUSINESS_CHART_COLORS.current, negative);
}
/** KPI-B 浅蓝渐变：与本年柱同向（约 25%→实色）。色走主题变量，浅色不会停在过淡的 blue-300。 */
function kpiGradient(negative: boolean): string {
  const color = CHART_CHROME.kpiSoft;
  return `linear-gradient(to ${negative ? "left" : "right"}, color-mix(in srgb, ${color} 25%, transparent), ${color})`;
}

const NAME_W = 112; // 项目名列宽（增减额图）
/** 项目流水 / 项目利润：项目名之后不再显示数字列，名称列独占左侧 */
const CHART_NAME_W = NAME_W + 24;

/**
 * 项目流水：行尾 KPI 达成率列（本年实际 ÷ KPI，恢复自原设计 RATE_W 列，但列宽改为按最长数字自适应）。
 * 字号沿用原次级数字（clamp 10~13px）；颜色走主题变量：>=100% 绿、<100% 琥珀（深/浅色各自取可读值）。
 */
const FS_RATE = `clamp(10px, calc(${ROW_H} * 0.16), 13px)`;
const RATE_OK_COLOR = "var(--og-rate-ok)";
const RATE_LOW_COLOR = "var(--og-rate-low)";
const RATE_HEAD_EM = 3.1; // 表头「达成率」10px×3 字 ≈ 30px，列宽下限保证 FS_RATE>=10px 时放得下

/** 达成率列宽（em，按 FS_RATE）：按实际最长「数字%」估算（数字/负号 0.6em，小数点/千分位 0.3em，% 0.85em） */
function rateColWidthEm(rates: (number | null)[]): number {
  let max = 1; // 至少容纳「—」
  for (const r of rates) {
    if (r == null) continue;
    let w = 0.1;
    for (const ch of `${fmtNeg(r)}%`) w += ch === "." || ch === "," ? 0.3 : ch === "%" ? 0.85 : 0.6;
    if (w > max) max = w;
  }
  return Math.max(max, RATE_HEAD_EM);
}

/**
 * 项目名列宽：按最长项目名撑开（不省略、不换行）。
 * 以「em 数」估算字宽（CJK=1em，大写/数字≈0.64em，小写≈0.56em，其余≈0.5em）× 当前项目名字号 FS_NAME，
 * 并留 6px 余量；不低于原固定宽度 base，字号随行高流体变化时列宽同步缩放。
 */
function nameColWidthCss(names: string[], base: number): string {
  let maxEm = 0;
  for (const n of names) {
    let em = 0;
    for (const ch of n) {
      const c = ch.codePointAt(0) ?? 0;
      em += c >= 0x2e80 ? 1 : /[A-Z0-9]/.test(ch) ? 0.64 : /[a-z]/.test(ch) ? 0.56 : 0.5;
    }
    if (em > maxEm) maxEm = em;
  }
  return `max(${base}px, calc(${FS_NAME} * ${maxEm.toFixed(2)} + 6px))`;
}

function ProjectTargetChart({ data, embedded = false }: { data: ProjectAccountingPayload; embedded?: boolean }) {
  const rows = data.flowAchievement.labels.map((name, i) => {
    const actual = data.flowAchievement.actual[i] ?? 0;
    const target = data.flowAchievement.target[i] ?? 0;
    const lastYear = data.flowByProject.previousYear[i] ?? 0;
    // 同比：有上年同期数据才计算，分母取绝对值以保留真实方向
    const yoyRate = lastYear !== 0 ? ((actual - lastYear) / Math.abs(lastYear)) * 100 : null;
    const rate = calcKpiRate(actual, target);
    return { name, actual, target, lastYear, yoyRate, rate };
  }).sort((a, b) => b.actual - a.actual); // 按本年实际流水从高到低
  const nameW = nameColWidthCss(rows.map((r) => r.name), CHART_NAME_W);
  const rateW = `${rateColWidthEm(rows.map((r) => r.rate))}em`;

  const posMax = Math.max(...rows.flatMap((r) => [r.actual, r.lastYear, r.target, 0]));
  const negMax = Math.max(...rows.flatMap((r) => [-r.actual, -r.lastYear, -r.target, 0]));
  // 刻度固定按 1000（万元）为步长，正负两侧都取 1000 的整数倍
  const step = 1000;
  const negAxis = Math.ceil(negMax / step) * step;
  const posAxis = Math.ceil(posMax / step) * step;
  const span = negAxis + posAxis || 1;
  const zeroPct = (negAxis / span) * 100;
  const toPct = (v: number) => ((v + negAxis) / span) * 100;
  const axisTicks: number[] = [];
  for (let v = -negAxis; v <= posAxis + step * 1e-9; v += step) axisTicks.push(v);

  // 负值从 0 向左画，正值向右画，颜色保持不变
  const barStyle = (v: number) => {
    const w = (Math.abs(v) / span) * 100;
    return v >= 0
      ? { left: `${zeroPct}%`, width: `${w}%` }
      : { left: `${zeroPct - w}%`, width: `${w}%` };
  };

  return (
    <div className={embedded ? EMBEDDED_PANEL : `flex h-full min-h-0 flex-col ${BUSINESS_PANEL.cardPad}`}>
      <div className={`mb-1 flex shrink-0 flex-wrap items-center gap-2 ${embedded ? "justify-end" : "justify-between"}`}>
        {!embedded && <h3 className="text-sm font-medium text-zinc-300">项目流水</h3>}
        <div className="flex shrink-0 items-center gap-3 whitespace-nowrap text-[10px] text-zinc-400">
          <span className="flex items-center gap-1 whitespace-nowrap">
            <i className="inline-block h-2 w-4 rounded-sm" style={{ background: kpiGradient(false) }} />
            KPI-B
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <i
              className="inline-block h-2 w-4 rounded-sm"
              style={{ background: currentGradient(false) }}
            />
            本年实际
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <i
              className="inline-block h-3 w-[2px] rounded-full"
              style={{ background: PREV_YEAR_TICK }}
            />
            上年同期
          </span>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-zinc-500">暂无数据</p>
      ) : (
        <>
          {/* 顶部刻度（唯一显示数字的位置） */}
          <div className="mb-1 flex shrink-0 items-center gap-2">
            <div style={{ width: nameW }} className="shrink-0" />
            <div className="relative h-4 min-w-0 flex-1">
              {axisTicks.filter((t) => t >= 0).map((t) => (
                <span
                  key={t}
                  className="absolute -translate-x-1/2 text-[10px] text-zinc-500"
                  style={{ left: `${toPct(t)}%` }}
                >
                  {fmtAxis(t)}
                </span>
              ))}
            </div>
            {/* 行尾 KPI 达成率列表头（与行内列同宽；字号与顶部刻度同为 10px） */}
            <div
              className="flex shrink-0 justify-end whitespace-nowrap text-right"
              style={{ width: rateW, fontSize: FS_RATE }}
              title="KPI 达成率 = 本年实际 ÷ KPI"
            >
              <span className="text-[10px] text-zinc-500">达成率</span>
            </div>
          </div>

          {/* 项目列表：约 10 行可见，其余滚动 */}
          <OgScrollArea
            className={LIST_SCROLL_SHELL}
            contentClassName={LIST_SCROLL_CONTENT}
            overflow="y"
          >
            {rows.map((r) => {
              const actualPct = toPct(r.actual);
              const rate = r.rate;
              return (
                <div
                  key={r.name}
                  className="group relative flex shrink-0 items-center gap-2"
                  style={{ height: ROW_H }}
                >
                  {/* 左侧仅项目名（数据见 hover 浮层） */}
                  <div className="flex shrink-0 items-baseline" style={{ width: nameW }}>
                    <span className="whitespace-nowrap text-zinc-200" style={{ fontSize: FS_NAME }}>{r.name}</span>
                  </div>
                  {/* 三层数据条 + 条下刻度线（不显示数字） */}
                  <div className="relative min-w-0 flex-1" style={{ paddingTop: BAR_AXIS_GAP }}>
                    <div className="relative" style={{ height: BAR_H_CHART }}>
                      <span className="absolute top-0 h-full w-px bg-zinc-600/70" style={{ left: `${zeroPct}%` }} />
                      {/* KPI-B：底层基准柱（全高，在本年柱与上年刻度之下） */}
                      {r.target !== 0 && (
                        <div
                          className="absolute top-0 h-full"
                          style={{
                            ...barStyle(r.target),
                            background: kpiGradient(r.target < 0),
                            borderRadius: r.target >= 0 ? `0 ${BAR_RADIUS} ${BAR_RADIUS} 0` : `${BAR_RADIUS} 0 0 ${BAR_RADIUS}`,
                          }}
                        />
                      )}
                      {/* 本年：站点蓝渐变圆角柱（外端圆角） */}
                      <div
                        className="absolute top-[14%] h-[72%]"
                        style={{
                          ...barStyle(r.actual),
                          background: currentGradient(r.actual < 0),
                          borderRadius: r.actual >= 0 ? `0 ${BAR_RADIUS} ${BAR_RADIUS} 0` : `${BAR_RADIUS} 0 0 ${BAR_RADIUS}`,
                        }}
                      />
                      {/* 上年同期：白色竖刻度（非柱），略高于本年柱 */}
                      {r.lastYear !== 0 && (
                        <span
                          className="absolute top-[4%] h-[92%] w-[3px] -translate-x-1/2 rounded-full"
                          style={{ left: `${toPct(r.lastYear)}%`, background: PREV_YEAR_TICK }}
                        />
                      )}
                    </div>
                    {/* 刻度线 */}
                    <div className="relative h-[5px]">
                      {axisTicks.map((t) => (
                        <span
                          key={t}
                          className="absolute top-0 h-[4px] w-px bg-zinc-600/70"
                          style={{ left: `${toPct(t)}%` }}
                        />
                      ))}
                    </div>
                    {/* hover 浮动标签：悬浮在本年数据条右端 */}
                    <div
                      className="pointer-events-none absolute top-1/2 z-30 hidden w-max rounded border border-zinc-600 bg-zinc-900 px-2 py-1 text-[10px] leading-relaxed text-zinc-200 shadow-lg group-hover:block"
                      style={
                        actualPct > 55
                          ? { left: `calc(${actualPct}% - 6px)`, transform: "translate(-100%, -50%)" }
                          : { left: `calc(${actualPct}% + 6px)`, transform: "translate(0, -50%)" }
                      }
                    >
                      <p className="mb-0.5 font-medium text-zinc-100">{r.name}</p>
                      <p>本年实际 {fmtNeg(r.actual)}</p>
                      <p>上年同期 {fmtNeg(r.lastYear)}</p>
                      <p>同比增长率 {r.yoyRate == null ? "—" : signedPct(r.yoyRate)}</p>
                      <p>KPI {fmtNeg(r.target)}</p>
                      <p>KPI达成率 {rate == null ? "—" : `${fmtNeg(rate)}%`}</p>
                    </div>
                  </div>
                  {/* 行尾：KPI 达成率（目标缺失 / 为 0 → 「—」） */}
                  <div
                    className="shrink-0 whitespace-nowrap text-right tabular-nums"
                    style={{ width: rateW, fontSize: FS_RATE }}
                  >
                    {rate == null ? (
                      <span className="text-zinc-600">—</span>
                    ) : (
                      <span style={{ color: rate >= 100 ? RATE_OK_COLOR : RATE_LOW_COLOR }}>{fmtNeg(rate)}%</span>
                    )}
                  </div>
                </div>
              );
            })}
          </OgScrollArea>
        </>
      )}
    </div>
  );
}

/** 刻度（单位：万元）紧凑显示：不足 1 亿用千分位，1 亿以上折算为「亿」，负值带负号 */
function fmtAxis(v: number): string {
  const abs = Math.abs(v);
  const sign = v < 0 ? "−" : "";
  if (abs >= 10000) {
    const yi = abs / 10000;
    return `${sign}${Number.isInteger(yi) ? yi : yi.toFixed(1)}亿`;
  }
  return `${sign}${Math.round(abs).toLocaleString("zh-CN")}`;
}

/**
 * 棒棒糖紧凑列宽（em + px 混合，按固定 LOLLI_FS=10px 精确估算，不再按 13px 上限过估）：
 *   列宽 = PAD + 负值侧(最长线 + 圆点间隙 + 最宽数字) + 正值侧(最长线 + 间隙 + 最宽数字) + SAFE
 * 线长随视口变化，数字与线长分取最大（不按单一参考像素挑「最宽的一行」），避免宽屏估窄裁切。
 * 数字宽度用 em 表达（tabular 数字/负号 ≈0.6em，小数点/千分位 ≈0.3em，% ≈0.85em，另加 0.1em 余量），
 * 因此列容器设 fontSize=LOLLI_FS 后，数字不截断、线与圆点不跨列。
 * 无负值列：负值侧为 0；有负值列：只预留实际出现的最长负数与最长线。
 */
/** 棒棒糖列固定字号（与表头 text-[10px] 同值，保证表头/各行 em 列宽一致；不用 cqh，因表头在列表容器外无法对齐） */
const LOLLI_FS = "10px";
const LOLLI_PAD = 2; // 轴左侧基础留白（无负值时）
/** 横线最大长度：随视口自适应（约 32~60px；原 clamp(24px, 2vw, 40px)，约 +33%~50%，拉宽两列、拉开线长差异）；列宽由它撑开 */
const LOLLI_LINE_MAX = "clamp(32px, 3vw, 60px)";
/** 增减额柱区最大宽度（随视口，约 240~560px）：宽屏不再用 flex-1 铺满剩余宽度；表头与柱区同步封顶。柱长比例逻辑不变 */
const DELTA_BAR_MAX_W = "clamp(240px, 30vw, 560px)";
const LOLLI_DOT_GAP_NEG = 6; // 负值：数字右缘 = 轴 - len - 6（圆点左缘 + 2px）
const LOLLI_DOT_GAP_POS = 5; // 正值：数字左缘 = 轴 + len + 5
const LOLLI_SAFE = 1; // 右侧余量
const LOLLI_MIN_W = 66; // 列宽下限（需容下表头「渠道费比例」10px × 5 字；原 54，随列加宽上调）

/** 尺寸 = e(em) + p(px) + f(× LOLLI_LINE_MAX，即线长占最大线长的比例) */
type Dim = { e: number; p: number; f: number };
/** fracs：与入参 values 同序的线长占比（softClipFractions：±T 内线性，超出软压缩） */
type LolliLayout = { axis: Dim; width: Dim; fracs: (number | null)[] };

const dimCss = (d: Dim, extraPx = 0, extraFrac = 0): string => {
  const f = d.f + extraFrac;
  const fPart = f === 0 ? "" : ` + ${f.toFixed(4)} * ${LOLLI_LINE_MAX}`;
  return `calc(${d.e}em + ${d.p + extraPx}px${fPart})`;
};

function lolliLabelEm(v: number): number {
  let w = 0.1;
  for (const ch of `${fmtNeg(v)}%`) w += ch === "." || ch === "," ? 0.3 : ch === "%" ? 0.85 : 0.6;
  return w;
}

/** 每列按数据自适应：负值侧、正值侧各自预留「最长线 + 最宽数字」；线长占比由 softClipFractions（固定阈值 ±100 百分点 + 超出软压缩，逐行独立）给出 */
function lolliLayout(values: (number | null)[]): LolliLayout {
  const fracs = softClipFractions(values);
  let negE = 0;
  let negF = 0;
  let hasNeg = false;
  let posE = 0;
  let posF = 0;
  let hasPos = false;
  values.forEach((v, i) => {
    const f = fracs[i];
    if (v == null || f == null) return;
    const e = lolliLabelEm(v);
    if (v < 0) {
      hasNeg = true;
      if (e > negE) negE = e;
      if (f > negF) negF = f;
    } else {
      hasPos = true;
      if (e > posE) posE = e;
      if (f > posF) posF = f;
    }
  });
  const neg: Dim = hasNeg ? { e: negE, p: LOLLI_DOT_GAP_NEG, f: negF } : { e: 0, p: 0, f: 0 };
  // 无正值时至少 14px，容纳缺失值「—」
  const pos: Dim = hasPos ? { e: posE, p: LOLLI_DOT_GAP_POS, f: posF } : { e: 0, p: 14, f: 0 };
  const axis: Dim = { e: neg.e, p: LOLLI_PAD + neg.p, f: neg.f };
  return { axis, width: { e: axis.e + pos.e, p: axis.p + pos.p + LOLLI_SAFE, f: axis.f + pos.f }, fracs };
}

/** 列容器宽度：不小于表头所需宽度 */
const lolliWidthCss = (l: LolliLayout): string => `max(${LOLLI_MIN_W}px, ${dimCss(l.width)})`;

/** 单列棒棒糖：轴线 + 短横（长度=比率大小）+ 圆点 + 百分比；数字始终紧贴圆点外侧。字号继承列容器（LOLLI_FS），em 才能对齐 */
function Lollipop({ ratio, frac, layout }: { ratio: number | null; frac: number | null; layout: LolliLayout }) {
  const ax = layout.axis;
  if (ratio == null || frac == null) {
    return <div className="relative h-full"><span className="absolute top-1/2 -translate-y-1/2 text-zinc-600" style={{ left: dimCss(ax, 4) }}>—</span></div>;
  }
  const lenCss = `calc(${frac.toFixed(4)} * ${LOLLI_LINE_MAX})`; // 线长（仅表示列内相对大小，数字为真实值）
  const pos = ratio >= 0;
  const color = deltaColor(ratio);
  const clipped = isSoftClipped(ratio);
  /* 已压缩标记「║」：线段近端（圆点中心内侧 9px）一对斜切短竖线，颜色随线，深浅底均可读；仅 |v|>T 显示 */
  const breakMark = (leftCss: string) => (
    <span
      aria-hidden
      className="absolute top-1/2 h-[10px] w-[4px]"
      style={{
        left: leftCss,
        transform: "translate(-50%, -50%) skewX(-22deg)",
        borderLeft: `1.5px solid ${color}`,
        borderRight: `1.5px solid ${color}`,
      }}
    />
  );
  return (
    <div
      className="relative h-full"
      title={clipped ? `${fmtNeg(ratio)}%（超出 ±${LOLLI_CLIP_T}% 已压缩显示，线长不代表真实比例）` : undefined}
    >
      {pos ? (
        <>
          <span className="absolute top-1/2 h-[2px] -translate-y-1/2 rounded-full" style={{ left: dimCss(ax), width: lenCss, background: color }} />
          {clipped && breakMark(dimCss(ax, -9, frac))}
          <span className="absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full" style={{ left: dimCss(ax, -4, frac), background: color }} />
          <span className="absolute top-1/2 -translate-y-1/2 whitespace-nowrap tabular-nums" style={{ left: dimCss(ax, LOLLI_DOT_GAP_POS, frac), color }}>
            {fmtNeg(ratio)}%
          </span>
        </>
      ) : (
        <>
          <span className="absolute top-1/2 h-[2px] -translate-y-1/2 rounded-full" style={{ left: dimCss(ax, 0, -frac), width: lenCss, background: color }} />
          {clipped && breakMark(dimCss(ax, 9, -frac))}
          <span className="absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full" style={{ left: dimCss(ax, -4, -frac), background: color }} />
          {/* 负数：数字右缘贴圆点左侧 2px */}
          <span
            className="absolute top-1/2 whitespace-nowrap tabular-nums"
            style={{ left: dimCss(ax, -LOLLI_DOT_GAP_NEG, -frac), transform: "translate(-100%, -50%)", color }}
          >
            {fmtNeg(ratio)}%
          </span>
        </>
      )}
    </div>
  );
}

/** 3.6 项目同比增减额：双向条 + 零轴，每行两条（收入或流水 / 利润；口径见 business_yoy_basis.ts） */
function DeltaBar({ data, embedded = false }: { data: ProjectAccountingPayload; embedded?: boolean }) {
  const ratioMap = new Map(data.projectRatios.labels.map((n, i) => [n, i]));

  /* 第一列口径：按数据所属报表年份（非浏览器时钟）+ 上年流水是否真有数据；
   * 旧后端无收入变动额字段时保持原流水口径 */
  const hasPrevFlow = data.flowByProject.previousYear.some((v) => v !== 0);
  const wantBasis = resolveYoyBasis(data.period?.currentYear, hasPrevFlow);
  const basis = wantBasis === "income" && !data.incomeDeltaByProject ? "flow" : wantBasis;
  const basisName = yoyBasisLabel(basis);
  const firstSeries = basis === "income" ? data.incomeDeltaByProject! : data.flowDeltaByProject;

  const rows = firstSeries.labels
    .map((name, i) => {
      const ri = ratioMap.get(name);
      return {
        name,
        flowDelta: firstSeries.delta[i] ?? 0,
        profitDelta: data.profitDeltaByProject.delta[i] ?? 0,
        profitMargin: ri != null ? data.projectRatios.profitMargin[ri] : null,
        channelFeeRatio: ri != null ? data.projectRatios.channelFeeRatio[ri] : null,
      };
    })
    .sort((a, b) => Math.max(Math.abs(b.flowDelta), Math.abs(b.profitDelta)) - Math.max(Math.abs(a.flowDelta), Math.abs(a.profitDelta)));

  const nameW = nameColWidthCss(rows.map((r) => r.name), NAME_W);
  const channelLayout = lolliLayout(rows.map((r) => r.channelFeeRatio));
  const marginLayout = lolliLayout(rows.map((r) => r.profitMargin));
  /* 零轴按正负极值比例定位（非固定居中）：负向增减额通常远小于正向，若零轴固定在 50%，
   * 柱区左半幅大面积留白、两列被推远；改为不对称轴，零轴靠左、正向柱铺满，保持列与柱区紧凑 */
  const allDeltas = rows.flatMap((r) => [r.flowDelta, r.profitDelta]);
  const posMax = Math.max(...allDeltas.filter((v) => v > 0), 0);
  const negMax = Math.max(...allDeltas.filter((v) => v < 0).map((v) => -v), 0);
  const zeroFrac = posMax + negMax > 0 ? Math.min(0.5, Math.max(0.06, negMax / (posMax + negMax))) : 0.5;
  const unit = Math.min(negMax > 0 ? zeroFrac / negMax : Infinity, posMax > 0 ? (1 - zeroFrac) / posMax : Infinity);
  const toPct = (v: number) => (Number.isFinite(unit) ? Math.abs(v) * unit * 100 : 0); // 占柱区宽度的百分比
  const zeroPct = zeroFrac * 100;

  // 颜色按正负统一：增（≥0）= 站点蓝，减（<0）= 亏损橙；流水 / 利润以上下两条区分
  const Bar2 = ({ v, top }: { v: number; top: string }) => {
    const w = toPct(v);
    const isPos = v >= 0;
    return (
      <div
        className="absolute h-[34%]"
        style={{
          top,
          width: `${w}%`,
          background: barGradient(deltaColor(v), !isPos),
          borderRadius: isPos ? `0 ${BAR_RADIUS} ${BAR_RADIUS} 0` : `${BAR_RADIUS} 0 0 ${BAR_RADIUS}`,
          left: isPos ? `${zeroPct}%` : `${zeroPct - w}%`,
        }}
      />
    );
  };

  return (
    <div className={embedded ? EMBEDDED_PANEL : `flex h-full min-h-0 flex-col ${BUSINESS_PANEL.cardPad}`}>
      <div className={`mb-1 flex shrink-0 flex-wrap items-center gap-2 ${embedded ? "justify-end" : "justify-between"}`}>
        {!embedded && <h3 className="text-sm font-medium text-zinc-300">项目同比增减额</h3>}
        <div className="flex items-center gap-3 text-[10px] text-zinc-400">
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded-sm" style={{ background: barGradient(DELTA_UP_COLOR, false) }} />增</span>
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded-sm" style={{ background: barGradient(DELTA_DOWN_COLOR, false) }} />减</span>
          <span className="text-zinc-500">上条{basisName} · 下条利润</span>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-zinc-500">暂无数据</p>
      ) : (
        <>
          {/* 表头：三列 */}
          <div className="mb-1 flex shrink-0 items-center gap-2 text-[10px] text-zinc-500">
            <div style={{ width: nameW }} className="shrink-0" />
            <div className="shrink-0 text-center" style={{ width: lolliWidthCss(channelLayout) }}>渠道费比例</div>
            <div className="shrink-0 text-center" style={{ width: lolliWidthCss(marginLayout) }}>利润率</div>
            <div className="ml-1 min-w-0 flex-1 truncate text-center" style={{ maxWidth: DELTA_BAR_MAX_W }}>{basisName} / 利润增减额</div>
            <div style={{ width: 72 }} className="shrink-0" />
          </div>

          <OgScrollArea
            className={LIST_SCROLL_SHELL}
            contentClassName={LIST_SCROLL_CONTENT}
            overflow="y"
          >
            {rows.map((r, ri) => (
              <div key={r.name} className="flex shrink-0 items-center gap-2" style={{ height: ROW_H }}>
                <div className="shrink-0 whitespace-nowrap text-zinc-200" style={{ width: nameW, fontSize: FS_NAME }}>
                  {r.name}
                </div>

                {/* 第 1 列：渠道费比例 */}
                <div className="relative shrink-0" style={{ width: lolliWidthCss(channelLayout), height: BAR_H, fontSize: LOLLI_FS }}>
                  <div className="absolute inset-y-0 w-px bg-zinc-600/70" style={{ left: dimCss(channelLayout.axis) }} />
                  <Lollipop ratio={r.channelFeeRatio} frac={channelLayout.fracs[ri]} layout={channelLayout} />
                </div>

                {/* 第 2 列：利润率 */}
                <div className="relative shrink-0" style={{ width: lolliWidthCss(marginLayout), height: BAR_H, fontSize: LOLLI_FS }}>
                  <div className="absolute inset-y-0 w-px bg-zinc-600/70" style={{ left: dimCss(marginLayout.axis) }} />
                  <Lollipop ratio={r.profitMargin} frac={marginLayout.fracs[ri]} layout={marginLayout} />
                </div>

                {/* 第 3 列：增减额双向条 */}
                <div className="relative ml-1 min-w-0 flex-1" style={{ height: BAR_H, maxWidth: DELTA_BAR_MAX_W }}>
                  <div className="absolute inset-y-0 w-px bg-zinc-600/80" style={{ left: `${zeroPct}%` }} />
                  <Bar2 v={r.flowDelta} top="12%" />
                  <Bar2 v={r.profitDelta} top="54%" />
                </div>

                <div className="shrink-0 text-right leading-snug tabular-nums" style={{ width: 72, fontSize: FS_VAL }}>
                  <p style={{ color: deltaColor(r.flowDelta) }}>
                    {signed(r.flowDelta)}
                  </p>
                  <p style={{ color: deltaColor(r.profitDelta) }}>
                    {signed(r.profitDelta)}
                  </p>
                </div>
              </div>
            ))}
          </OgScrollArea>
        </>
      )}
    </div>
  );
}

/** 3.4 项目利润：与 3.3 同版式，三层条（底→顶：上年全年 / 上年同期 / 本年实际） */
function ProfitTargetChart({ data, embedded = false }: { data: ProjectAccountingPayload; embedded?: boolean }) {
  const rows = data.profitAchievement.labels
    .map((name, i) => {
      const actual = data.profitAchievement.actual[i] ?? 0;
      const lastPeriod = data.profitAchievement.lastYearPeriod[i] ?? 0;
      const lastFull = data.profitAchievement.lastYearFull[i] ?? 0;
      const yoyRate = lastPeriod !== 0 ? ((actual - lastPeriod) / Math.abs(lastPeriod)) * 100 : null;
      return { name, actual, lastPeriod, lastFull, yoyRate };
    })
    .sort((a, b) => b.actual - a.actual);
  const nameW = nameColWidthCss(rows.map((r) => r.name), CHART_NAME_W);

  const posMax = Math.max(...rows.flatMap((r) => [r.actual, r.lastPeriod, r.lastFull, 0]));
  const negMax = Math.max(...rows.flatMap((r) => [-r.actual, -r.lastPeriod, -r.lastFull, 0]));
  // 刻度固定按 1000（万元）为步长，正负两侧都取 1000 的整数倍
  const step = 1000;
  const negAxis = Math.ceil(negMax / step) * step;
  const posAxis = Math.ceil(posMax / step) * step;
  const span = negAxis + posAxis || 1;
  // 0 基线在数据条区域中的位置（负值向左、正值向右）
  const zeroPct = (negAxis / span) * 100;
  const toPct = (v: number) => ((v + negAxis) / span) * 100;
  const axisValues: number[] = [];
  for (let v = -negAxis; v <= posAxis + step * 1e-9; v += step) {
    axisValues.push(Number(v.toFixed(10)));
  }

  // 负值从 0 向左画，正值向右画，颜色保持不变
  const barStyle = (v: number) => {
    const w = (Math.abs(v) / span) * 100;
    return v >= 0
      ? { left: `${zeroPct}%`, width: `${w}%` }
      : { left: `${zeroPct - w}%`, width: `${w}%` };
  };

  return (
    <div className={embedded ? EMBEDDED_PANEL : `flex h-full min-h-0 flex-col ${BUSINESS_PANEL.cardPad}`}>
      <div className={`mb-1 flex shrink-0 flex-wrap items-center gap-2 ${embedded ? "justify-end" : "justify-between"}`}>
        {!embedded && <h3 className="text-sm font-medium text-zinc-300">项目利润</h3>}
        <div className="flex items-center gap-3 text-[10px] text-zinc-400">
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded-sm" style={{ background: kpiGradient(false) }} />上年全年</span>
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded-sm" style={{ background: currentGradient(false) }} />本年实际</span>
          <span className="flex items-center gap-1"><i className="inline-block h-3 w-[2px] rounded-full" style={{ background: PREV_YEAR_TICK }} />上年同期</span>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-zinc-500">暂无数据</p>
      ) : (
        <>
          {/* 顶部刻度（唯一显示数字处） */}
          <div className="mb-1 flex shrink-0 items-center gap-2">
            <div style={{ width: nameW }} className="shrink-0" />
            <div className="relative h-4 min-w-0 flex-1">
              {axisValues.map((t) => (
                <span key={t} className="absolute -translate-x-1/2 text-[10px] text-zinc-500" style={{ left: `${toPct(t)}%` }}>
                  {fmtAxis(t)}
                </span>
              ))}
            </div>
          </div>

          <OgScrollArea
            className={LIST_SCROLL_SHELL}
            contentClassName={LIST_SCROLL_CONTENT}
            overflow="y"
          >
            {rows.map((r) => {
              const actualPct = toPct(r.actual);
              return (
                <div key={r.name} className="group relative flex shrink-0 items-center gap-2" style={{ height: ROW_H }}>
                  {/* 左侧仅项目名（数据见 hover 浮层）；列宽按最长项目名撑开，不省略 */}
                  <div className="flex shrink-0 items-baseline" style={{ width: nameW }}>
                    <span className="whitespace-nowrap text-zinc-200" style={{ fontSize: FS_NAME }}>{r.name}</span>
                  </div>
                  <div className="relative min-w-0 flex-1" style={{ paddingTop: BAR_AXIS_GAP }}>
                    <div className="relative" style={{ height: BAR_H_CHART }}>
                      <span className="absolute top-0 h-full w-px bg-zinc-600/70" style={{ left: `${zeroPct}%` }} />
                      {/* 上年全年：底层全高浅蓝渐变圆角柱（同项目流水图 KPI-B） */}
                      {r.lastFull !== 0 && (
                        <div
                          className="absolute top-0 h-full"
                          style={{
                            ...barStyle(r.lastFull),
                            background: kpiGradient(r.lastFull < 0),
                            borderRadius: r.lastFull >= 0 ? `0 ${BAR_RADIUS} ${BAR_RADIUS} 0` : `${BAR_RADIUS} 0 0 ${BAR_RADIUS}`,
                          }}
                        />
                      )}
                      {/* 本年实际：站点蓝渐变圆角柱（同项目流水图本年柱的高度/位置） */}
                      <div
                        className="absolute top-[14%] h-[72%]"
                        style={{
                          ...barStyle(r.actual),
                          background: currentGradient(r.actual < 0),
                          borderRadius: r.actual >= 0 ? `0 ${BAR_RADIUS} ${BAR_RADIUS} 0` : `${BAR_RADIUS} 0 0 ${BAR_RADIUS}`,
                        }}
                      />
                      {/* 上年同期：白色竖刻度（非柱），同项目流水图的上年刻度 */}
                      {r.lastPeriod !== 0 && (
                        <span
                          className="absolute top-[4%] h-[92%] w-[3px] -translate-x-1/2 rounded-full"
                          style={{ left: `${toPct(r.lastPeriod)}%`, background: PREV_YEAR_TICK }}
                        />
                      )}
                    </div>
                    <div className="relative h-[5px]">
                      {axisValues.map((t) => (
                        <span key={t} className="absolute top-0 h-[4px] w-px bg-zinc-600/70" style={{ left: `${toPct(t)}%` }} />
                      ))}
                    </div>
                    {/* hover 浮动标签 */}
                    <div
                      className="pointer-events-none absolute top-1/2 z-30 hidden w-max rounded border border-zinc-600 bg-zinc-900 px-2 py-1 text-[10px] leading-relaxed text-zinc-200 shadow-lg group-hover:block"
                      style={
                        actualPct > 55
                          ? { left: `calc(${actualPct}% - 6px)`, transform: "translate(-100%, -50%)" }
                          : { left: `calc(${actualPct}% + 6px)`, transform: "translate(0, -50%)" }
                      }
                    >
                      <p className="mb-0.5 font-medium text-zinc-100">{r.name}</p>
                      <p>本年利润 {fmtNeg(r.actual)}</p>
                      <p>上年同期 {fmtNeg(r.lastPeriod)}</p>
                      <p>同比增长率 {r.yoyRate == null ? "—" : signedPct(r.yoyRate)}</p>
                      <p>上年全年 {fmtNeg(r.lastFull)}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </OgScrollArea>
        </>
      )}
    </div>
  );
}

export function ProjectAccountingModule({
  onSelectProject,
}: {
  onSelectProject: (name: string) => void;
}) {
  const { data, loading } = useProjectAccounting();

  if (loading) return <p className="text-sm text-zinc-500">加载中…</p>;
  if (!data) return <p className="text-sm text-zinc-500">暂无数据。</p>;

  return (
    /* 高度由外层 pageShell 锁；与总览同顶/底/左右 inset，无额外 mt。
     * 左列（原左列宽）：全项目卡 → 海外流水占比横向柱状图 → 流水-利润分布；右侧：三轮播（项目流水/项目利润/项目同比增减额） */
    <div className="flex h-full min-h-0 w-full min-w-0 gap-[var(--og-overview-gap-y)]">
      <div className="flex h-full min-h-0 min-w-[min(100%,22rem)] flex-[30_1_0%] flex-col gap-[var(--og-overview-gap-y)]">
        {/* 海外卡按内容高度（shrink-0）；剩余高度按固定比例分给总体卡 : 散点卡 = 364 : 228
          * （1600×900 基线观感），basis 为 0 且均 min-h-0，二者比例不随视口/字号 token 变化；
          * 总体卡内容用容器查询单位（cqh）随卡高缩放，不再以内容高度撑住下限而挤扁散点图 */}
        <div className="flex min-h-0 min-w-0 flex-[364_1_0%] flex-col">
          <CardRow data={data} />
        </div>
        <div className="min-w-0 shrink-0">
          <OverseasRatioCard data={data} />
        </div>
        <div className="min-h-0 min-w-0 flex-[228_1_0%]">
          <FlowProfitScatter data={data} onSelectProject={onSelectProject} />
        </div>
      </div>
      <div className="flex h-full min-h-0 min-w-0 flex-[70_1_0%] flex-col">
        <TabCarouselPanel
          ariaLabel="项目总览图表切换"
          scroll={false}
          tabs={[
            { key: "flow", label: "项目流水", content: <ProjectTargetChart data={data} embedded /> },
            { key: "profit", label: "项目利润", content: <ProfitTargetChart data={data} embedded /> },
            { key: "delta", label: "项目同比增减额", content: <DeltaBar data={data} embedded /> },
          ]}
        />
      </div>
    </div>
  );
}