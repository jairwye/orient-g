"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { BUSINESS_CHART_COLORS, BUSINESS_TREND_COLORS, CHART_CHROME } from "../../lib/business_chart_colors";
import { OG_FLUID_TEXT } from "../../lib/fluid_type";
import { FIT_TEXT_HERO_MAX_PX, FIT_TEXT_MIN_PX, FitText } from "./FitText";
import type { KpiCardItem } from "./types";

/** 资金刻度柱固定高（原 0.7rem ×2） */
const FUNDS_RATIO_BAR_H = "h-[1.4rem]";

/** 与 MonthlyYoyChart `computeBarGeometry.barRx` 同式：min(12, max(4, size×0.22)) */
function chartLikeBarRx(sizePx: number): number {
  return Math.round(Math.min(12, Math.max(4, sizePx * 0.22)));
}

/**
 * 与 MonthlyYoyChart 本年柱 defs 一致：current，opacity 0.25→1。
 * 柱图为底→顶；资金行横向左→右。
 */
function fundsBlueBarGradient(cur: string): string {
  return `linear-gradient(90deg, color-mix(in srgb, ${cur} 25%, transparent) 0%, ${cur} 100%)`;
}

type MetricItem = {
  key: string;
  value: string;
  label: string;
  tone?: "pos" | "neg";
  arrow?: boolean;
};

function fmtNum(v: number): string {
  return v.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function fmtPct(v: number): string {
  return `${Number(v).toFixed(1)}%`;
}

function signedNum(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmtNum(Math.abs(v))}`;
}

function signedPct(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;
}

/** 上年同期有有效数据才展示同比相关（null/空/0 视为无） */
function hasPriorYear(lastYear: number | null | undefined): lastYear is number {
  return lastYear != null && lastYear !== 0;
}

function toneOf(v: number | null | undefined): "pos" | "neg" | undefined {
  if (v == null) return undefined;
  return v >= 0 ? "pos" : "neg";
}

/** 流水 / 利润副数据行共用右内边距，保证「达成率」与利润同比列右缘垂直对齐 */
const LEFT_BAND_SUB_ROW_PR = "pr-[var(--og-space-6)]";

/** 流水底栏：KPI 目标 / 达成率（同行左右；各自用本卡字段） */
function buildKpiPair(card: KpiCardItem): { kpi?: MetricItem; kpiRate?: MetricItem } {
  return {
    kpi: card.kpi != null ? { key: "kpi", value: fmtNum(card.kpi), label: "KPI目标" } : undefined,
    kpiRate:
      card.kpiRate != null
        ? { key: "kpiRate", value: fmtPct(card.kpiRate), label: "达成率" }
        : undefined,
  };
}

/** 利润副行：同比增减 / 同比增减率（有上年同期才展示） */
function buildYoyPair(card: KpiCardItem): { yoy?: MetricItem; yoyRate?: MetricItem } {
  const lastYear = hasPriorYear(card.lastYear) ? card.lastYear : null;
  return {
    yoy:
      lastYear != null && card.yoy != null
        ? {
            key: "yoy",
            value: signedNum(card.yoy),
            label: "同比增减",
            tone: toneOf(card.yoy),
            arrow: true,
          }
        : undefined,
    yoyRate:
      lastYear != null && card.yoyRate != null
        ? {
            key: "yoyRate",
            value: signedPct(card.yoyRate),
            label: "同比增减率",
            tone: toneOf(card.yoyRate),
            arrow: true,
          }
        : undefined,
  };
}

/**
 * 流水中区 extras：上年/同比；海外轻量附后（不含 KPI/达成率，二者走底栏同行）。
 * 利润不走中区 extras——上年/同比进副数据行三等分。
 */
function buildFlowLeftBandExtras(card: KpiCardItem): MetricItem[] {
  const items: MetricItem[] = [];
  const lastYear = hasPriorYear(card.lastYear) ? card.lastYear : null;

  if (lastYear != null) {
    items.push({ key: "lastYear", value: fmtNum(lastYear), label: "上年同期" });
  }
  if (lastYear != null && card.yoy != null) {
    items.push({
      key: "yoy",
      value: signedNum(card.yoy),
      label: "同比增减",
      tone: toneOf(card.yoy),
      arrow: true,
    });
  }
  if (lastYear != null && card.yoyRate != null) {
    items.push({
      key: "yoyRate",
      value: signedPct(card.yoyRate),
      label: "同比增减率",
      tone: toneOf(card.yoyRate),
      arrow: true,
    });
  }
  if (card.overseas != null) {
    items.push({ key: "overseas", value: fmtNum(card.overseas), label: "海外" });
  }
  if (card.overseasRatio != null) {
    items.push({ key: "overseasRatio", value: fmtPct(card.overseasRatio), label: "海外占比" });
  }

  return items;
}

/** 资金副区：海外金额 + overseasRatio（供标签行 / 刻度柱；无字段时组内空态） */
function buildFundsOverseasRow(card: KpiCardItem): {
  amount?: string;
  ratioPct?: number;
} | null {
  if (card.overseas == null && card.overseasRatio == null) return null;
  return {
    amount: card.overseas != null ? fmtNum(card.overseas) : undefined,
    ratioPct: card.overseasRatio ?? undefined,
  };
}

/** 资金副区：融资金额 + financingRatio（供标签行 / 刻度柱；无字段时组内空态） */
function buildFundsFinancingRow(card: KpiCardItem): {
  amount?: string;
  ratioPct?: number;
} | null {
  if (card.financing == null && card.financingRatio == null) return null;
  return {
    amount: card.financing != null ? fmtNum(card.financing) : undefined,
    ratioPct: card.financingRatio ?? undefined,
  };
}

function YoyArrow({ tone }: { tone: "pos" | "neg" }) {
  const Icon = tone === "pos" ? TrendingUp : TrendingDown;
  const color = tone === "pos" ? BUSINESS_TREND_COLORS.up : BUSINESS_TREND_COLORS.down;
  return <Icon className="h-3 w-3 shrink-0" style={{ color }} />;
}

function KpiTitle({ title }: { title: string }) {
  return (
    <p className={`shrink-0 truncate text-left ${OG_FLUID_TEXT.body} font-medium tracking-wide text-zinc-400`}>
      {title}
    </p>
  );
}

/**
 * 主数行单位：贴主数区右缘；字号随左侧 FitText（data-fit-px）×0.3，
 * max(0.6875rem, …) 保证极小主数时仍可读。
 * 槽宽固定（不随字号变），避免单位变宽回挤 FitText 可用宽导致振荡。
 * 4.5rem 盖住上限 80px ×0.3 的「万元」（两字约 48px + 左内边距），nowrap 防止换行把行高顶回去。
 */
function MainValueUnit({ fitPx }: { fitPx: number | null }) {
  const fontSize =
    fitPx != null && Number.isFinite(fitPx)
      ? `max(0.6875rem, ${fitPx * 0.3}px)`
      : "max(0.6875rem, 0.3em)";
  return (
    <span
      className="inline-flex w-[4.5rem] shrink-0 items-end justify-end self-end whitespace-nowrap pl-[var(--og-space-2)] text-right font-medium leading-none text-zinc-500"
      style={{ fontSize }}
    >
      万元
    </span>
  );
}

/**
 * 左栏主数：左数字（FitText fill 左齐）| 右「万元」（右缘）；口径说明已并入卡标题。
 * FitText 只包数字；单位固定槽宽从可用宽扣掉，长数字不被单位挤裁；三卡共用。
 */
function LeftBandHero({ value }: { value: number }) {
  const text = fmtNum(value);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [fitPx, setFitPx] = useState<number | null>(null);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const sync = () => {
      const fitEl = row.querySelector<HTMLElement>("[data-fit-text]");
      const raw = fitEl?.getAttribute("data-fit-px");
      const next = raw != null ? parseFloat(raw) : NaN;
      setFitPx((prev) => {
        if (!Number.isFinite(next)) return null;
        if (prev != null && Math.abs(prev - next) < 0.2) return prev;
        return next;
      });
    };
    sync();
    const fitEl = row.querySelector("[data-fit-text]");
    const mo = fitEl != null ? new MutationObserver(sync) : null;
    if (fitEl && mo) mo.observe(fitEl, { attributes: true, attributeFilter: ["data-fit-px"] });
    const ro = new ResizeObserver(sync);
    ro.observe(row);
    return () => {
      mo?.disconnect();
      ro.disconnect();
    };
  }, [text]);

  return (
    /*
     * 禁止 overflow-x-hidden + overflow-y-visible：按 CSS 规范后者会算成 auto，
     * 矮视口下左栏会冒原生滚动条。装不下时由 FitText 缩字，勿靠 truncate。
     */
    <div className="flex min-h-0 min-w-0 flex-1 flex-col items-start justify-center overflow-hidden text-left">
      <div
        ref={rowRef}
        className={`flex min-h-0 min-w-0 w-full max-w-full flex-1 items-end justify-between overflow-hidden ${LEFT_BAND_SUB_ROW_PR}`}
      >
        <FitText
          mode="fill"
          watch={text}
          align="left"
          vAlign="bottom"
          minPx={FIT_TEXT_MIN_PX}
          maxPx={FIT_TEXT_HERO_MAX_PX}
          className="h-full min-w-0 flex-1 font-bold leading-none tracking-tight text-zinc-50"
        >
          <span className="tabular-nums">{text}</span>
        </FitText>
        <MainValueUnit fitPx={fitPx} />
      </div>
    </div>
  );
}

/** 左栏副指标单元：标签在上、数值在下；色跟主数旁单位/副文案 (zinc-500) */
function LeftBandMetricCell({
  item,
  align = "left",
  /** 利润三等分：数值相对父格 @container 的 cqw 缩放（父级需挂 @container） */
  scaleValue = false,
}: {
  item: MetricItem;
  align?: "left" | "center" | "right";
  scaleValue?: boolean;
}) {
  const alignCls =
    align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";
  const justifyCls =
    align === "right" ? "justify-end" : align === "center" ? "justify-center" : "";
  const valueSize = scaleValue
    ? "text-[length:clamp(0.625rem,4.2cqw,var(--og-text-tab))]"
    : OG_FLUID_TEXT.tab;
  return (
    <div className={`min-w-0 ${alignCls}`}>
      <p
        className={`truncate font-medium tracking-wide text-zinc-500 ${
          scaleValue
            ? "text-[length:clamp(0.5625rem,3.4cqw,var(--og-text-body))]"
            : OG_FLUID_TEXT.body
        }`}
      >
        {item.label}
      </p>
      <p
        className={`mt-0.5 flex min-w-0 items-center gap-1 truncate tabular-nums ${valueSize} font-semibold text-zinc-500 ${justifyCls}`}
      >
        {item.arrow && item.tone && <YoyArrow tone={item.tone} />}
        <span className="min-w-0 truncate">{item.value}</span>
      </p>
    </div>
  );
}

function LeftBandExtrasStack({ items }: { items: MetricItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex min-h-0 min-w-0 shrink overflow-hidden flex-col gap-y-[var(--og-space-1)]">
      {items.map((it) => (
        <LeftBandMetricCell key={it.key} item={it} />
      ))}
    </div>
  );
}

/**
 * 流水达成率环：站点蓝填 + zinc 轨；环上/环心不标 %。
 * 比例与右侧「达成率」同源（card.kpiRate）。
 */
function FlowKpiRateRing({ ratePct }: { ratePct?: number }) {
  const capped =
    ratePct != null && Number.isFinite(Number(ratePct))
      ? Math.max(0, Math.min(100, Number(ratePct)))
      : 0;
  const data = useMemo(() => {
    if (capped <= 0) return [{ key: "rest", value: 1 }];
    if (capped >= 100) return [{ key: "done", value: 1 }];
    return [
      { key: "done", value: capped },
      { key: "rest", value: 100 - capped },
    ];
  }, [capped]);
  /* 未填充底轨走主题变量（深 #3f3f46 / 浅 zinc-200），与利润驱动横向柱底轨同源 */
  const fillOf = (key: string) =>
    key === "done" ? BUSINESS_CHART_COLORS.current : CHART_CHROME.track;

  return (
    <div
      className="mx-auto h-[2.75rem] w-[2.75rem] min-w-0 shrink-0"
      data-flow-kpi-rate-ring=""
      aria-label={ratePct != null ? `达成率 ${fmtPct(ratePct)}` : "达成率"}
    >
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={data}
            dataKey="value"
            nameKey="key"
            innerRadius="68%"
            outerRadius="100%"
            paddingAngle={0}
            stroke="none"
            startAngle={90}
            endAngle={-270}
            isAnimationActive={false}
          >
            {data.map((d) => (
              <Cell key={d.key} fill={fillOf(d.key)} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * 流水底栏三块：左 KPI目标 | 中 达成率环（无 % 字）| 右 达成率。
 * 落在 LeftBand 第 4–5 行合并区（row-span-2）内垂直居中；右缘与利润副行对齐。
 */
function LeftBandKpiPairRow({
  kpi,
  kpiRate,
  kpiRatePct,
}: {
  kpi?: MetricItem;
  kpiRate?: MetricItem;
  kpiRatePct?: number;
}) {
  if (!kpi && !kpiRate && kpiRatePct == null) return null;
  return (
    <div
      className={`grid min-w-0 grid-cols-3 items-center gap-x-[var(--og-space-2)] ${LEFT_BAND_SUB_ROW_PR}`}
    >
      <div className="min-w-0 overflow-hidden">
        {kpi ? <LeftBandMetricCell item={kpi} align="left" /> : null}
      </div>
      <div className="flex min-w-0 items-center justify-center overflow-hidden">
        {kpiRatePct != null || kpiRate ? <FlowKpiRateRing ratePct={kpiRatePct} /> : null}
      </div>
      <div className="min-w-0 overflow-hidden">
        {kpiRate ? <LeftBandMetricCell item={kpiRate} align="right" /> : null}
      </div>
    </div>
  );
}

/**
 * 利润底栏：上年同期 | 同比增减 | 同比增减率 三等分（左/中/右对齐）。
 * 共用 LEFT_BAND_SUB_ROW_PR，右缘与流水「达成率」对齐；格内字号随 cqw 缩放防叠字。
 */
function LeftBandProfitSubRow({
  lastYear,
  yoy,
  yoyRate,
}: {
  lastYear?: MetricItem;
  yoy?: MetricItem;
  yoyRate?: MetricItem;
}) {
  if (!lastYear && !yoy && !yoyRate) return null;

  return (
    <div
      className={`grid min-w-0 grid-cols-3 gap-x-[var(--og-space-2)] ${LEFT_BAND_SUB_ROW_PR}`}
    >
      <div className="@container min-w-0 overflow-hidden">
        {lastYear ? <LeftBandMetricCell item={lastYear} align="left" scaleValue /> : null}
      </div>
      <div className="@container min-w-0 overflow-hidden">
        {yoy ? <LeftBandMetricCell item={yoy} align="center" scaleValue /> : null}
      </div>
      <div className="@container min-w-0 overflow-hidden">
        {yoyRate ? <LeftBandMetricCell item={yoyRate} align="right" scaleValue /> : null}
      </div>
    </div>
  );
}

/**
 * 横向刻度柱：固定约 1.4rem 高；蓝渐变 + pct 白刻度。
 * 百分比按所属列左/右对齐（非贴刻度中心）。无 ratio → 不画柱。
 */
export function FundsRatioBar({
  ratioPct,
  align = "left",
  heightClass = FUNDS_RATIO_BAR_H,
}: {
  ratioPct?: number;
  align?: "left" | "right";
  /** 可选高度 class（须为字面量 Tailwind class）；默认 1.4rem，经营总览资金卡不传即不变 */
  heightClass?: string;
}) {
  const showTrack = ratioPct != null && Number.isFinite(Number(ratioPct));
  const raw = showTrack ? Number(ratioPct) : 0;
  const barWidth = showTrack ? Math.max(0, Math.min(100, raw)) : 0;
  const pctLabel = showTrack ? `${Math.round(raw)}%` : "";
  const cur = BUSINESS_CHART_COLORS.current;

  const trackRef = useRef<HTMLDivElement>(null);
  const [barRx, setBarRx] = useState(4);

  useLayoutEffect(() => {
    if (!showTrack) return;
    const track = trackRef.current;
    if (!track) return;

    const measure = () => {
      const h = track.clientHeight;
      if (h > 0) setBarRx(chartLikeBarRx(h));
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    return () => ro.disconnect();
  }, [showTrack]);

  if (!showTrack) return null;

  const pctPosCls =
    align === "right"
      ? "right-1 left-auto text-right"
      : "left-1 right-auto text-left";

  return (
    <div
      ref={trackRef}
      className={`relative ${heightClass} w-full min-w-0 overflow-hidden`}
      style={{ borderRadius: `${barRx}px` }}
      data-funds-ratio-bar=""
      aria-label={`占比 ${pctLabel}`}
    >
      <div className="absolute inset-0" style={{ background: fundsBlueBarGradient(cur) }} />
      <div
        className="absolute inset-y-0 w-0.5 -translate-x-1/2"
        style={{ left: `${barWidth}%`, background: "var(--og-funds-tick)" }}
        aria-hidden
      />
      <span
        className={`pointer-events-none absolute inset-y-0 z-[1] flex items-center tabular-nums ${OG_FLUID_TEXT.caption} font-semibold leading-none text-white [text-shadow:0_0_2px_rgba(0,0,0,0.55),0_1px_2px_rgba(0,0,0,0.35)] ${pctPosCls}`}
      >
        {pctLabel}
      </span>
    </div>
  );
}

/**
 * 资金第 4/5 行：标签 + 金额同行基线对齐（leading-none + items-baseline）。
 * items-end 只齐盒子底，字号不同时视觉仍「字低数高」；基线对齐才齐字形。
 * 字色对齐副文案 (zinc-500)。
 */
function FundsLabelAmount({
  label,
  amount,
  align = "left",
}: {
  label: string;
  amount?: string;
  align?: "left" | "right";
}) {
  const rowJustify = align === "right" ? "justify-end" : "justify-start";
  const textAlign = align === "right" ? "text-right" : "text-left";

  return (
    <div
      className={`flex h-full min-h-0 min-w-0 w-full items-end overflow-hidden ${rowJustify} ${textAlign}`}
    >
      {/* inline-flex + items-baseline：共享文字基线，避免字号差导致光学「字低数高」 */}
      <span
        className={`inline-flex max-w-full min-w-0 items-baseline gap-x-[var(--og-space-2)] leading-none`}
      >
        <span
          className={`shrink-0 truncate leading-none ${OG_FLUID_TEXT.body} font-medium tracking-wide text-zinc-500`}
        >
          {label}
        </span>
        <span
          className={`min-w-0 truncate tabular-nums leading-none ${OG_FLUID_TEXT.tab} font-semibold text-zinc-500`}
        >
          {amount ?? "—"}
        </span>
      </span>
    </div>
  );
}

/**
 * 资金第 4/5 行：左海外 | 右融资（仅标签+金额）。
 * 右缘 LEFT_BAND_SUB_ROW_PR 与主数「万元」对齐。
 */
function FundsSecondaryLabelsRow({
  overseas,
  financing,
}: {
  overseas: { amount?: string; ratioPct?: number } | null;
  financing: { amount?: string; ratioPct?: number } | null;
}) {
  return (
    <div
      className={`grid h-full min-h-0 min-w-0 grid-cols-2 items-stretch gap-x-[var(--og-space-3)] overflow-hidden ${LEFT_BAND_SUB_ROW_PR}`}
    >
      <FundsLabelAmount label="海外" amount={overseas?.amount} align="left" />
      <FundsLabelAmount label="融资" amount={financing?.amount} align="right" />
    </div>
  );
}

/**
 * 资金第 5/5 行：左海外柱 | 右融资柱；柱仅占本行高（固定 1.4rem，垂直居中），不 stretch。
 */
function FundsSecondaryBarsRow({
  overseas,
  financing,
}: {
  overseas: { amount?: string; ratioPct?: number } | null;
  financing: { amount?: string; ratioPct?: number } | null;
}) {
  return (
    <div
      className={`grid h-full min-h-0 min-w-0 grid-cols-2 items-center gap-x-[var(--og-space-3)] overflow-hidden ${LEFT_BAND_SUB_ROW_PR}`}
    >
      <div className="flex min-h-0 min-w-0 items-center justify-start overflow-hidden">
        <FundsRatioBar ratioPct={overseas?.ratioPct} align="left" />
      </div>
      <div className="flex min-h-0 min-w-0 items-center justify-end overflow-hidden">
        <FundsRatioBar ratioPct={financing?.ratioPct} align="right" />
      </div>
    </div>
  );
}

/* ───────── 流水 / 利润：共用左栏垂直五等分 ───────── */

function LeftBand({ card }: { card: KpiCardItem }) {
  const isProfit = card.key === "profit";
  const { kpi, kpiRate } = buildKpiPair(card);
  const { yoy, yoyRate } = buildYoyPair(card);
  const flowExtras = isProfit ? [] : buildFlowLeftBandExtras(card);
  const lastYearItem =
    isProfit && hasPriorYear(card.lastYear)
      ? ({ key: "lastYear", value: fmtNum(card.lastYear), label: "上年同期" } satisfies MetricItem)
      : undefined;

  return (
    /* @container：副指标仍走 cqw；主数由 FitText fill 按格缩放。整栏禁滚 */
    <div className="@container grid h-full min-h-0 min-w-0 grid-rows-5 overflow-hidden">
      {/* 第 1/5：标题贴该区顶左（字号 class 不变） */}
      <div className="flex min-h-0 min-w-0 items-start justify-start overflow-hidden">
        <KpiTitle title={card.title} />
      </div>
      {/* 第 2/5～3/5（row-span-2）：主数；流水有上年/同比等则叠在 extras */}
      <div className="row-span-2 flex min-h-0 min-w-0 flex-col items-stretch justify-center overflow-hidden">
        <LeftBandHero value={card.value} />
        {flowExtras.length > 0 ? (
          <div className="mt-[var(--og-space-1)] min-h-0 min-w-0 shrink overflow-hidden">
            <LeftBandExtrasStack items={flowExtras} />
          </div>
        ) : null}
      </div>
      {/* 第 4/5～5/5（row-span-2）：副数据在下半区垂直居中（勿 justify-end 贴底） */}
      <div className="row-span-2 flex min-h-0 min-w-0 flex-col justify-center overflow-hidden">
        {isProfit ? (
          <LeftBandProfitSubRow lastYear={lastYearItem} yoy={yoy} yoyRate={yoyRate} />
        ) : (
          <LeftBandKpiPairRow kpi={kpi} kpiRate={kpiRate} kpiRatePct={card.kpiRate} />
        )}
      </div>
    </div>
  );
}

/* ───────── 资金：与流水同五等分；4–5 合并为左右两组副区 ───────── */

function FundsLeftBand({ card }: { card: KpiCardItem }) {
  const overseas = buildFundsOverseasRow(card);
  const financing = buildFundsFinancingRow(card);

  return (
    <div className="@container grid h-full min-h-0 min-w-0 grid-rows-5 overflow-hidden">
      {/* 第 1/5：标题贴该区顶左（字号同流水） */}
      <div className="flex min-h-0 min-w-0 items-start justify-start overflow-hidden">
        <KpiTitle title={card.title} />
      </div>
      {/* 第 2/5～3/5：主数（LeftBandHero）；禁 overflow-y-visible→auto */}
      <div className="row-span-2 flex min-h-0 min-w-0 flex-col items-stretch justify-center overflow-hidden">
        <LeftBandHero value={card.value} />
      </div>
      {/* 第 4/5：海外|融资 标签+金额（基线对齐） */}
      <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
        <FundsSecondaryLabelsRow overseas={overseas} financing={financing} />
      </div>
      {/* 第 5/5：横向刻度柱（仅本行高，固定 1.4rem） */}
      <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
        <FundsSecondaryBarsRow overseas={overseas} financing={financing} />
      </div>
    </div>
  );
}

/**
 * 经营总览块内左栏。
 * - 流水 / 利润：共用 LeftBand（grid-rows-5：标题 1 / 主数 2–3 / 副数据 4–5 合并）
 *   - 流水副数据：KPI目标 | 达成率环（无 % 字）| 达成率
 *   - 利润副数据：上年同期 | 同比增减 | 同比增减率（三等分左/中/右；右缘对齐流水达成率）
 * - 资金：FundsLeftBand（同五等分；第 4/5 标签+金额，第 5/5 固定 1.4rem 刻度柱；左右海外|融资；% 按列左/右对齐）
 * 左栏内不加竖/横分隔线。
 */
export function KpiCard({ card }: { card: KpiCardItem }) {
  if (card.key === "funds") return <FundsLeftBand card={card} />;
  return <LeftBand card={card} />;
}
