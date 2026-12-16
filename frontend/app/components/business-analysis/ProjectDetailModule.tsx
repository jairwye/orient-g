"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatDecimal1 } from "./format";
import {
  BUSINESS_CHART_COLORS,
  BUSINESS_GRID,
  BUSINESS_PANEL,
  BUSINESS_SERIES_EXTRA,
  BUSINESS_TREND_COLORS,
  BUSINESS_X_AXIS,
  BUSINESS_Y_AXIS,
  CHART_CHROME,
  CHART_TOOLTIP_CONTENT_STYLE,
} from "../../lib/business_chart_colors";
import { averageOfValidMonths } from "../../lib/business_avg";
import { metricTrendDomain } from "../../lib/business_chart_math";
import { OG_FLUID_TEXT } from "../../lib/fluid_type";
import { OgScrollArea } from "../OgCustomScrollbar";
import { FIT_TEXT_HERO_MAX_PX, FIT_TEXT_MIN_PX, FitText } from "./FitText";
import { TabCarouselPanel } from "./TabCarouselPanel";
import { useProjectAccounting, useProjectDetail } from "./useBusinessAnalysis";
import type { ComparisonRow, MonthRow, ProjectDetailPayload } from "./types";
import { WF_DECREASE } from "./waterfall";

const FLOW_STROKE = BUSINESS_CHART_COLORS.current; // #2563eb 站点蓝
/** 利润驱动因素瀑布「减少/亏损」橙 = BUSINESS_SERIES_EXTRA.orange (#FB923C) */
const COST_STROKE = WF_DECREASE;

/** 默认选中列表首项：后端 projects[] 已按「端游优先、本年流水降序」排序。项目名属业务数据，不得写进代码 */
function resolveDefaultProjectName(projects: { name: string }[]): string | null {
  return projects[0]?.name ?? null;
}

function formatTooltip(v: unknown, name: string): [string, string] {
  const n = typeof v === "number" ? v : v == null ? null : Number(v);
  if (n == null || Number.isNaN(n)) return ["—", name];
  return name === "人数" ? [`${Math.round(n)}人`, name] : [formatDecimal1(n), name];
}

// ── 4.1 趋势 + 对比分析（原 4.1 + 4.2 合并，参考 OG Over Time 风格） ──────────
function TrendComparisonPanel({
  data,
  embedded = false,
}: {
  data: ProjectDetailPayload;
  /** 嵌在右侧文件夹面板内时去掉外框，避免双边 */
  embedded?: boolean;
}) {
  const labels = data.accounting.labels;
  const rowMap = new Map(data.accounting.rows.map((r) => [r.name, r.data]));

  // 折线：主营收入；堆叠柱：主营成本、人工成本、直接费用、公摊费用、项目承担
  const income = rowMap.get("主营收入") ?? [];
  const mainCost = rowMap.get("营业成本") ?? [];
  const laborCost = rowMap.get("人工成本") ?? [];
  const directFee = rowMap.get("直接费用") ?? [];
  const sharedFee = rowMap.get("公摊费用") ?? [];
  const projectBorne = rowMap.get("项目承担") ?? [];

  // 收入平均：当前项目「主营收入」已有月份（≤ 报告月，null 不计分母）的算术平均；切换项目随 data 重算
  const incomeAvg = averageOfValidMonths(income);

  const chartData = labels.map((label, i) => ({
    name: label,
    收入: income[i] ?? null,
    主营成本: mainCost[i] ?? null,
    人工成本: laborCost[i] ?? null,
    直接费用: directFee[i] ?? null,
    公摊费用: sharedFee[i] ?? null,
    项目承担: projectBorne[i] ?? null,
  }));

  // 堆叠柱：借竞品色板区分费用科目
  const STACK_COLORS = [
    BUSINESS_SERIES_EXTRA.rose,
    BUSINESS_SERIES_EXTRA.orange,
    BUSINESS_SERIES_EXTRA.amber,
    BUSINESS_SERIES_EXTRA.violet,
    BUSINESS_SERIES_EXTRA.indigo,
  ];

  const rows = data.comparison.rows;
  // 右侧扇形：五类费用本年累计占比
  const sum = (arr: (number | null)[]) => arr.reduce<number>((acc, v) => acc + (v ?? 0), 0);
  const costShare = [
    { name: "主营成本", value: sum(mainCost), color: STACK_COLORS[0] },
    { name: "人工成本", value: sum(laborCost), color: STACK_COLORS[1] },
    { name: "直接费用", value: sum(directFee), color: STACK_COLORS[2] },
    { name: "公摊费用", value: sum(sharedFee), color: STACK_COLORS[3] },
    { name: "项目承担", value: sum(projectBorne), color: STACK_COLORS[4] },
  ];
  const costTotal = costShare.reduce((acc, d) => acc + d.value, 0);
  // 初始：仅「营业成本」展开（作为“可点开”的提示），其余折叠
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => initialExpanded(rows, false, OPEN_NAMES_COMPARISON));
  const onToggle = (key: string) => setExpanded((e) => ({ ...e, [key]: !e[key] }));

  return (
    <div
      className={
        "flex h-full min-h-0 flex-col " +
        (embedded ? "min-w-0 overflow-hidden" : BUSINESS_PANEL.card)
      }
    >
      {/* 上方：标题行（趋势标题与费用占比标题同一水平线） */}
      <div className="flex shrink-0 items-center gap-2 px-2 pb-2 pt-4">
        <div className="min-w-0 flex-1 px-3">
          <h3 className={BUSINESS_PANEL.title}>趋势 · 对比分析</h3>
        </div>
        <div className="w-[250px] shrink-0">
          <p className={BUSINESS_PANEL.title}>费用占比</p>
        </div>
      </div>
      <div className="flex h-[200px] shrink-0 gap-2 px-2">
        <div className="min-w-0 flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={{ top: 6, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid {...BUSINESS_GRID} />
            <XAxis dataKey="name" {...BUSINESS_X_AXIS} />
            <YAxis {...BUSINESS_Y_AXIS} tickFormatter={(v: number) => formatDecimal1(v)} />
            <Tooltip
              formatter={(v, name) => formatTooltip(v, String(name))}
              contentStyle={CHART_TOOLTIP_CONTENT_STYLE}
              labelStyle={{ color: CHART_CHROME.tooltipText, fontSize: 10 }}
              itemStyle={{ color: CHART_CHROME.tooltipText, fontSize: 10 }}
            />
            <Legend
              verticalAlign="top"
              align="right"
              content={() => (
                <div className="flex flex-wrap items-center justify-end gap-3 pr-2 pt-1 text-[11px] text-zinc-400">
                  {[
                    { label: "收入", color: FLOW_STROKE },
                    { label: "主营成本", color: STACK_COLORS[0] },
                    { label: "人工成本", color: STACK_COLORS[1] },
                    { label: "直接费用", color: STACK_COLORS[2] },
                    { label: "公摊费用", color: STACK_COLORS[3] },
                    { label: "项目承担", color: STACK_COLORS[4] },
                  ].map((it) => (
                    <span key={it.label} className="flex items-center gap-1">
                      <i className="inline-block h-2 w-4 rounded-sm" style={{ background: it.color }} />
                      {it.label}
                    </span>
                  ))}
                  {incomeAvg != null && (
                    <span className="flex items-center gap-1">
                      <svg width="16" height="2" aria-hidden className="overflow-visible">
                        <line
                          x1="0"
                          y1="1"
                          x2="16"
                          y2="1"
                          stroke={CHART_CHROME.avgLine}
                          strokeWidth={1.5}
                          strokeDasharray="3 2"
                        />
                      </svg>
                      收入平均
                    </span>
                  )}
                </div>
              )}
            />
            {/* 收入平均：贯穿全年（X 轴全宽）的浅蓝虚线 */}
            {incomeAvg != null && (
              <ReferenceLine
                y={incomeAvg}
                stroke={CHART_CHROME.avgLine}
                strokeWidth={1.5}
                strokeDasharray="5 4"
                ifOverflow="extendDomain"
                isFront
              />
            )}
            {/* 堆叠柱：五类成本费用，同色系渐变 */}
            <Bar dataKey="主营成本" stackId="cost" fill={STACK_COLORS[0]} barSize={26} />
            <Bar dataKey="人工成本" stackId="cost" fill={STACK_COLORS[1]} />
            <Bar dataKey="直接费用" stackId="cost" fill={STACK_COLORS[2]} />
            <Bar dataKey="公摊费用" stackId="cost" fill={STACK_COLORS[3]} />
            <Bar dataKey="项目承担" stackId="cost" fill={STACK_COLORS[4]} radius={[3, 3, 0, 0]} />
            {/* 折线：主营收入 */}
            <Line
              type="monotone"
              dataKey="收入"
              stroke={FLOW_STROKE}
              strokeWidth={2}
              dot={{ fill: FLOW_STROKE, r: 3 }}
              connectNulls={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
        </div>

        {/* 右上：五类费用占比扇形 */}
        <div className="relative w-[250px] shrink-0">
          <div className="absolute inset-0">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart margin={{ top: 4, right: 8, bottom: 4, left: 8 }}>
                <Tooltip
                  formatter={(v, name) => [
                    costTotal ? `${((Number(v) / costTotal) * 100).toFixed(1)}%` : "—",
                    String(name),
                  ]}
                  contentStyle={CHART_TOOLTIP_CONTENT_STYLE}
                  itemStyle={{ color: CHART_CHROME.tooltipText, fontSize: 10 }}
                />
                <Pie
                  data={costShare}
                  dataKey="value"
                  nameKey="name"
                  innerRadius="55%"
                  outerRadius="84%"
                  paddingAngle={1}
                  stroke="none"
                  // 12 点钟方向起、逆时针排列（主营成本 → 项目承担）
                  startAngle={90}
                  endAngle={450}
                  isAnimationActive={false}
                  labelLine={false}
                  label={({ cx, cy, midAngle, outerRadius, percent }) => {
                    const RADIAN = Math.PI / 180;
                    const radius = Number(outerRadius) + 10;
                    const x = Number(cx) + radius * Math.cos(-Number(midAngle) * RADIAN);
                    const y = Number(cy) + radius * Math.sin(-Number(midAngle) * RADIAN);
                    return (
                      <text
                        x={x}
                        y={y}
                        fill={CHART_CHROME.axisText}
                        fontSize={10}
                        textAnchor={x > Number(cx) ? "start" : "end"}
                        dominantBaseline="central"
                      >
                        {`${((percent ?? 0) * 100).toFixed(1)}%`}
                      </text>
                    );
                  }}
                >
                  {costShare.map((d) => (
                    <Cell key={d.name} fill={d.color} />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* 下方：对比分析表（与主壳同一套 OgScrollArea 自绘条） */}
      {/* 与「月度数据」同构：外层只负责 mt/border，OgScrollArea 与 MonthTable 一致 min-h-0 flex-1；
          表格包一层 overflow-clip（不建滚动容器，sticky 表头仍相对宿主）→ 折叠行（visibility:collapse）
          的单元格内容溢出不再计入宿主 scrollHeight，滚到最后一行即止；overscroll-contain 禁止滚动链外溢 */}
      <div className="mt-3 flex min-h-0 flex-1 flex-col border-t border-zinc-800">
        <OgScrollArea
          className="min-h-0 flex-1"
          contentClassName="px-4 overscroll-contain"
          overflow="y"
        >
          <div className="overflow-clip">
            <ComparisonTableRows rows={rows} expanded={expanded} onToggle={onToggle} />
          </div>
        </OgScrollArea>
      </div>
    </div>
  );
}

// 金额列（数据条）与增减额列（箭头）的键
type AmountKey = "cum" | "lastCum" | "cur" | "last" | "prev";
const AMOUNT_KEYS: AmountKey[] = ["cum", "lastCum", "cur", "last", "prev"];
const DELTA_KEYS = new Set(["cumDelta", "curDelta", "momDelta"]);

const hasNum = (v: number | null | undefined): boolean => typeof v === "number" && Number.isFinite(v);

/** 空列收窄：只占「列头文字 + 极窄内边距」（w-[1%] + nowrap = 按最小内容宽）。判断按全部行（含折叠子行）→ 展开/收起不跳动 */
const EMPTY_COL_TH = "w-[1%] px-1";
const EMPTY_COL_TD = "w-[1%] px-1";

type NamedRow = { name: string; children?: NamedRow[] };
function flattenNames(rows: NamedRow[], depth = 0, out: { name: string; depth: number }[] = []) {
  for (const r of rows) {
    out.push({ name: r.name, depth });
    if (r.children?.length) flattenNames(r.children, depth + 1, out);
  }
  return out;
}

/**
 * 行头列表头：不显示「科目」字样（sr-only 保留语义）。
 * 内含不可见占位：按「全部行（含折叠子行）」的名称 + 缩进撑开行头列宽 → 展开/收起时行头列宽不跳动。
 */
function RowHeadTh({ rows, rowSpan, childCls }: { rows: NamedRow[]; rowSpan?: number; childCls: [string, string] }) {
  const names = flattenNames(rows);
  return (
    <th
      rowSpan={rowSpan}
      scope="col"
      className="sticky top-0 z-20 w-[1%] whitespace-nowrap border-r border-zinc-800 bg-[var(--og-table-surface)] px-2 py-2 text-left"
    >
      <span className="sr-only">科目</span>
      <span aria-hidden="true" className="pointer-events-none invisible block h-0 overflow-hidden">
        {names.map((n, i) => (
          <span key={i} className={`block whitespace-nowrap ${n.depth === 0 ? "text-sm font-medium" : n.depth === 1 ? childCls[0] : childCls[1]}`} style={{ paddingLeft: n.depth * 16 }}>
            {n.name}
          </span>
        ))}
      </span>
    </th>
  );
}

/** 可展开提示：嵌在缩进槽（行头左内边距 8px / 每级 16px）里的 5px 细 chevron，不占行头宽度 */
function ExpandChevron({ open, depth }: { open: boolean; depth: number }) {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 h-[5px] w-[5px] border-b border-r transition-transform duration-150"
      style={{
        // 深色纯白；浅色白底不可见 → theme.css 里 --og-expand-chevron 取 zinc-500
        borderColor: "var(--og-expand-chevron)",
        left: depth * 16 + 2,
        transform: open ? "translateY(-75%) rotate(45deg)" : "translateY(-50%) rotate(-45deg)",
      }}
    />
  );
}

/** 默认展开集合（key = `/一级科目名`）：names 内的科目展开；allTop=true 时一级分组全部展开 */
const OPEN_NAMES_COMPARISON = ["营业成本"];
const OPEN_NAMES_MONTH = ["营业成本", "直接费用"];
function initialExpanded(
  rows: { name: string; children?: unknown[] }[],
  allTop: boolean,
  names: string[],
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const r of rows) {
    if (!r.children?.length) continue;
    if (allTop || names.includes(r.name)) out[`/${r.name}`] = true;
  }
  return out;
}

/**
 * 展开视觉（三张表统一）：展开不改行底色。层级 = 缩进 + 左侧细竖线 + 字号/字色阶（父 medium 亮 → 子 常规 → 孙 更淡）；
 * 子行之间仅一条细分隔线；hover 用中性灰 alpha 淡高亮（深/浅主题都可见）。
 */
/**
 * 展开视觉开关：
 * - "zebra"（默认）：只在展开的子行内按「子行序号」交替极淡底色（偶数序号着色），父行不着色，无行间分隔线；
 * - "plain"：展开不改底色，子行之间仅一条细分隔线。
 * 底色用中性灰 alpha，深/浅主题都协调；hover 强度高于斑马纹，二者不冲突。
 */
type ExpandStyle = "plain" | "zebra";
const EXPAND_STYLE = "zebra" as ExpandStyle;
// zebra：theme.css 的 .og-row-hover（hover 同样左右渐消）；plain：中性灰纯色
const ROW_HOVER = EXPAND_STYLE === "zebra" ? " og-row-hover" : " hover:bg-[rgb(127_127_127/0.09)]";
const EXPANDABLE_TR = ROW_HOVER + " cursor-pointer";
const CHILD_SEP = " border-t border-zinc-800/50";
const ZEBRA_BG = " og-zebra-row"; // theme.css：站点蓝低透明度 + 整行左右渐消（--og-zebra-fade-*）
/** 子行（depth≥1）附加类：plain=顶部细线；zebra=偶数序号淡底。idx = 该行在同级兄弟中的序号 */
const childRowCls = (isChild: boolean, idx: number): string =>
  !isChild ? "" : EXPAND_STYLE === "zebra" ? (idx % 2 === 0 ? ZEBRA_BG : "") : CHILD_SEP;

// 层级只靠缩进（td paddingLeft = 8 + depth*16，槽宽不变）+ 字号/字色阶 + 斑马纹区分，不再画左侧竖线。
const EXPAND_BTN =
  "cursor-pointer rounded-sm underline decoration-dotted decoration-zinc-500/70 underline-offset-[3px] " +
  "focus-visible:outline focus-visible:outline-1 focus-visible:outline-blue-500";

// 11 列：0 cum, 1 lastCum, 2 cumDelta, 3 cumYoy, 4 cur, 5 last, 6 curDelta, 7 curYoy, 8 prev, 9 momDelta, 10 momRate
const COMPARISON_COLUMNS: { key: string; get: (r: ComparisonRow) => number | null; divider: boolean }[] = [
  { key: "cum", get: (r) => r.cum, divider: false },
  { key: "lastCum", get: (r) => r.lastCum, divider: false },
  { key: "cumDelta", get: (r) => r.cumDelta, divider: false },
  { key: "cumYoy", get: (r) => r.cumYoy, divider: false },
  { key: "cur", get: (r) => r.cur, divider: true },        // 当月 组起始
  { key: "last", get: (r) => r.last, divider: false },
  { key: "curDelta", get: (r) => r.curDelta, divider: false },
  { key: "curYoy", get: (r) => r.curYoy, divider: false },
  { key: "prev", get: (r) => r.prev, divider: true },      // 上月环比 组起始
  { key: "momDelta", get: (r) => r.momDelta, divider: false },
  { key: "momRate", get: (r) => r.momRate, divider: false },
];

// 4.1 下方对比表（参考 OG 风格：无横线、青色表头、仅组间竖线）
function ComparisonTableRows({
  rows,
  expanded,
  onToggle,
}: {
  rows: ComparisonRow[];
  expanded: Record<string, boolean>;
  onToggle: (key: string) => void;
}) {
  // 金额列全表绝对值最大 → 数据条 100% 基准
  const maxes: Record<AmountKey, number> = { cum: 0, lastCum: 0, cur: 0, last: 0, prev: 0 };
  // 增减额列全表绝对值最大 → 双向数据条（0 在中线）基准
  const deltaMaxes: Record<string, number> = { cumDelta: 0, curDelta: 0, momDelta: 0 };
  const walk = (list: ComparisonRow[]) => {
    for (const r of list) {
      for (const k of AMOUNT_KEYS) {
        const v = r[k];
        if (v != null) maxes[k] = Math.max(maxes[k], Math.abs(v));
      }
      const ds: [string, number | null][] = [
        ["cumDelta", r.cumDelta],
        ["curDelta", r.curDelta],
        ["momDelta", r.momDelta],
      ];
      for (const [k, v] of ds) {
        if (v != null) deltaMaxes[k] = Math.max(deltaMaxes[k] ?? 0, Math.abs(v));
      }
      if (r.children?.length) walk(r.children);
    }
  };
  walk(rows);
  // 空列：整列（含折叠子行）都没有数字 → 收窄；按全部行判断，展开/收起不跳动
  const emptyKeys = new Set<string>();
  const nonEmpty = new Set<string>();
  const scan = (list: ComparisonRow[]) => {
    for (const r of list) {
      for (const c of COMPARISON_COLUMNS) if (hasNum(c.get(r))) nonEmpty.add(c.key);
      if (r.children?.length) scan(r.children);
    }
  };
  scan(rows);
  for (const c of COMPARISON_COLUMNS) if (!nonEmpty.has(c.key)) emptyKeys.add(c.key);
  const HEADS: { key: string; label: string }[] = [
    { key: "cum", label: "本年累计" },
    { key: "lastCum", label: "上年同期" },
    { key: "cumDelta", label: "增减额" },
    { key: "cumYoy", label: "同比%" },
    { key: "cur", label: "当月金额" },
    { key: "last", label: "上年同月" },
    { key: "curDelta", label: "增减额" },
    { key: "curYoy", label: "同比%" },
    { key: "prev", label: "上月金额" },
    { key: "momDelta", label: "增减额" },
    { key: "momRate", label: "环比%" },
  ];
  const dividerKeys = new Set(COMPARISON_COLUMNS.filter((c) => c.divider).map((c) => c.key));
  return (
    <table className="w-full text-sm tabular-nums">
        <thead className="text-zinc-300">
          <tr className="text-xs font-medium">
            <RowHeadTh rows={rows} rowSpan={2} childCls={["text-xs", "text-xs"]} />
            <th colSpan={4} className="whitespace-nowrap sticky top-0 z-20 h-9 bg-[var(--og-table-surface)] px-2 py-0 text-center text-sm font-semibold">本年累计</th>
            <th colSpan={4} className="whitespace-nowrap sticky top-0 z-20 h-9 border-l border-zinc-800 bg-[var(--og-table-surface)] px-2 py-0 text-center text-sm font-semibold">当月</th>
            <th colSpan={3} className="whitespace-nowrap sticky top-0 z-20 h-9 border-l border-zinc-800 bg-[var(--og-table-surface)] px-2 py-0 text-center text-sm font-semibold">上月</th>
          </tr>
          <tr className="text-xs font-medium">
            {HEADS.map((h) => (
              <th
                key={h.key}
                className={
                  "whitespace-nowrap sticky top-9 z-20 bg-[var(--og-table-surface)] py-1 text-right " +
                  (emptyKeys.has(h.key) ? EMPTY_COL_TH : "px-1.5") +
                  (dividerKeys.has(h.key) ? " border-l border-zinc-800" : "")
                }
              >
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <ComparisonRows
            rows={rows}
            depth={0}
            path=""
            expanded={expanded}
            onToggle={onToggle}
            maxes={maxes}
            deltaMaxes={deltaMaxes}
            emptyKeys={emptyKeys}
          />
        </tbody>
      </table>
  );
}
function MonthRows({
  rows,
  depth,
  path,
  expanded,
  onToggle,
  showTotal,
  emptyCols,
  emptyTotal,
}: {
  rows: MonthRow[];
  depth: number;
  path: string;
  expanded: Record<string, boolean>;
  onToggle: (key: string) => void;
  showTotal: boolean;
  /** 整列无数字的月份列（按全部行判断） */
  emptyCols: boolean[];
  emptyTotal: boolean;
}) {
  const isChild = depth > 0;
  // 展开后的下级文字：统一中性正文色（无强调色）
  const depthCls =
    depth === 0
      ? "font-medium text-zinc-100"
      : depth === 1
        ? "text-[13px] text-zinc-200"
        : "text-xs text-zinc-300";
  return (
    <>
      {rows.map((row, rowIdx) => {
        const key = `${path}/${row.name}`;
        const hasChildren = !!row.children?.length;
        const open = !!expanded[key];
        // 顶层分隔线：主营收入、人数、项目利润上方
        const sepTop =
          !isChild && (row.name === "项目利润" || row.name === "人数" || row.name === "主营收入")
            ? " border-t border-zinc-700"
            : "";
        // 项目利润行固定在底部（sticky 加在单元格上）
        const cellPin =
          !isChild && row.name === "项目利润" ? " sticky bottom-0 z-10 bg-[var(--og-table-surface)]" : "";
        return (
          <Fragment key={key}>
            <tr
              className={`${depthCls}${sepTop}${childRowCls(isChild, rowIdx)}${hasChildren ? EXPANDABLE_TR : ROW_HOVER}`}
              onClick={hasChildren ? () => onToggle(key) : undefined}
            >
              <td
                className={`relative w-[1%] whitespace-nowrap border-r border-zinc-800 px-2 py-1.5${cellPin}`}
                style={{ paddingLeft: 8 + depth * 16 }}
              >
                {hasChildren ? (
                  <>
                    <ExpandChevron open={open} depth={depth} />
                    {/* 整行 onClick（鼠标/触屏）；按钮负责键盘（Enter/Space 的 click 会冒泡到 tr）与 aria-expanded */}
                    <button
                      type="button"
                      aria-expanded={open}
                      className={EXPAND_BTN + (depth === 0 ? " text-zinc-200 hover:text-white" : " hover:text-white")}
                    >
                      {row.name}
                    </button>
                  </>
                ) : (
                  <span>{row.name}</span>
                )}
              </td>
              {row.data.map((v, i) =>
                emptyCols[i] ? (
                  <td key={i} className={`${EMPTY_COL_TD} py-1.5 text-right${cellPin}`}>—</td>
                ) : (
                  <td key={i} className={`px-1.5 py-1.5 text-right${cellPin}`}>
                    <FitText watch={fmtCell(v, row)} className="text-right">
                      {fmtCell(v, row)}
                    </FitText>
                  </td>
                ),
              )}
              {showTotal &&
                (emptyTotal ? (
                  <td className={`border-l border-zinc-800 ${EMPTY_COL_TD} py-1.5 text-right${cellPin}`}>—</td>
                ) : (
                  <td className={`border-l border-zinc-800 px-1.5 py-1.5 text-right${cellPin}`}>
                    <FitText watch={row.total == null ? "—" : formatDecimal1(row.total)} className="text-right">
                      {row.total == null ? "—" : formatDecimal1(row.total)}
                    </FitText>
                  </td>
                ))}
              <td className={`px-1 py-1.5${cellPin}`}>
                <div className="flex justify-center">
                  <Sparkline values={row.data} />
                </div>
              </td>
            </tr>
            {hasChildren && open && (
              <MonthRows
                rows={row.children!}
                depth={depth + 1}
                path={key}
                expanded={expanded}
                onToggle={onToggle}
                showTotal={showTotal}
                emptyCols={emptyCols}
                emptyTotal={emptyTotal}
              />
            )}
          </Fragment>
        );
      })}
    </>
  );
}

function MonthTable({
  title,
  labels,
  rows,
  showTotal = false,
  defaultExpandTop = false,
  embedded = false,
}: {
  title: string;
  labels: string[];
  rows: MonthRow[];
  showTotal?: boolean;
  defaultExpandTop?: boolean;
  /** 嵌在右侧文件夹面板内时去掉外框，避免双边 */
  embedded?: boolean;
}) {
  // 默认展开：「营业成本」（可点开提示）；固定/变动费用表额外展开全部一级分组（固定支出 / 变动支出）
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => initialExpanded(rows, defaultExpandTop, OPEN_NAMES_MONTH));
  const onToggle = (key: string) => setExpanded((e) => ({ ...e, [key]: !e[key] }));
  // 空列：整列（含折叠子行）都没有数字 → 收窄；按全部行判断，展开/收起不跳动
  const colHasNum = labels.map(() => false);
  let totalHasNum = false;
  const scanMonth = (list: MonthRow[]) => {
    for (const r of list) {
      r.data.forEach((v, i) => {
        if (hasNum(v)) colHasNum[i] = true;
      });
      if (hasNum(r.total)) totalHasNum = true;
      if (r.children?.length) scanMonth(r.children);
    }
  };
  scanMonth(rows);
  const emptyCols = colHasNum.map((h) => !h);
  const emptyTotal = !totalHasNum;
  return (
    <div
      className={
        "flex h-full min-h-0 flex-col " +
        (embedded ? "min-w-0 overflow-hidden" : BUSINESS_PANEL.card)
      }
    >
      <div className="shrink-0 px-5 pb-2 pt-4">
        <h3 className={BUSINESS_PANEL.title}>{title}</h3>
      </div>
      <OgScrollArea className="min-h-0 flex-1" contentClassName="px-4" overflow="y">
        <table className="w-full text-sm tabular-nums">
          <thead className="text-zinc-300">
            <tr className="text-xs font-medium">
              <RowHeadTh rows={rows} childCls={["text-[13px]", "text-xs"]} />
              {labels.map((l, i) => (
                <th
                  key={l}
                  className={`whitespace-nowrap sticky top-0 z-20 bg-[var(--og-table-surface)] py-2 text-right text-xs font-semibold ${emptyCols[i] ? EMPTY_COL_TH : "px-1.5"}`}
                >
                  {l}
                </th>
              ))}
              {showTotal && (
                <th
                  className={`whitespace-nowrap sticky top-0 z-20 border-l border-zinc-800 bg-[var(--og-table-surface)] py-2 text-right text-xs font-semibold ${emptyTotal ? EMPTY_COL_TH : "px-1.5"}`}
                >
                  本年累计
                </th>
              )}
              <th className="whitespace-nowrap sticky top-0 z-20 bg-[var(--og-table-surface)] px-1 py-2 text-center text-xs font-semibold">趋势</th>
            </tr>
          </thead>
          <tbody>
            <MonthRows
              rows={rows}
              depth={0}
              path=""
              expanded={expanded}
              onToggle={onToggle}
              showTotal={showTotal}
              emptyCols={emptyCols}
              emptyTotal={emptyTotal}
            />
          </tbody>
        </table>
      </OgScrollArea>
    </div>
  );
}

function fmtCell(v: number | null, row: { decimals?: number; unit?: string }) {
  if (v == null) return "—";
  if (row.unit === "%") return `${v.toFixed(1)}%`;
  if (row.decimals != null) return v.toFixed(row.decimals);
  return `${formatDecimal1(v)}${row.unit ?? ""}`;
}

// 趋势列：迷你折线 + 涨跌箭头（箭头方向由折线自身的首末走势决定）
function Sparkline({ values }: { values: (number | null)[] }) {
  const pts = values.filter((v): v is number => v != null);
  if (pts.length < 2) return <span className="text-zinc-500">—</span>;
  const w = 56;
  const h = 16;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const step = w / (pts.length - 1);
  const d = pts
    .map((v, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(1)},${(h - ((v - min) / span) * h).toFixed(1)}`)
    .join(" ");
  const LINE_COLOR = CHART_CHROME.sparkLine; // 折线用 1.2 的灰色；圆点用 4.1 折线的蓝色
  const maxIdx = pts.indexOf(max);
  const minIdx = pts.indexOf(min);
  const pointY = (v: number) => h - ((v - min) / span) * h;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="overflow-visible">
      <path
        d={d}
        fill="none"
        stroke={LINE_COLOR}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* 最高 / 最低点圆点（4.1 折线的蓝色） */}
      <circle cx={maxIdx * step} cy={pointY(max)} r={2} fill={FLOW_STROKE} />
      <circle cx={minIdx * step} cy={pointY(min)} r={2} fill={FLOW_STROKE} />
    </svg>
  );
}

function fmtPct(v: number | null) {
  return v == null ? "—" : `${v.toFixed(1)}%`;
}

function ComparisonRows({
  rows,
  depth,
  path,
  expanded,
  onToggle,
  maxes,
  deltaMaxes,
  emptyKeys,
  hidden = false,
}: {
  rows: ComparisonRow[];
  depth: number;
  path: string;
  expanded: Record<string, boolean>;
  onToggle: (key: string) => void;
  maxes: Record<AmountKey, number>;
  deltaMaxes: Record<string, number>;
  /** 整列无数字的列（按全部行判断） */
  emptyKeys: Set<string>;
  /** 折叠子行：visibility:collapse —— 行不占高但仍参与列宽计算，展开/收起列宽不跳动 */
  hidden?: boolean;
}) {
  const isAmountCol = (k: string) => (AMOUNT_KEYS as string[]).includes(k);
  const isChild = depth > 0;

  return (
    <>
      {rows.map((row, rowIdx) => {
        const rowKey = `${path}/${row.name}`;
        const hasChildren = !!row.children?.length;
        const open = !!expanded[rowKey];
        // 顶层分隔线：主营收入、人数、项目利润上方
        const sepTop =
          !isChild && (row.name === "项目利润" || row.name === "人数" || row.name === "主营收入")
            ? " border-t border-zinc-700"
            : "";
        // 项目利润行固定在底部（sticky 加在单元格上，tr 上不生效）
        const cellPin =
          !isChild && row.name === "项目利润" ? " sticky bottom-0 z-10 bg-[var(--og-table-surface)]" : "";
        return (
          <Fragment key={rowKey}>
            <tr
              className={`${
                isChild ? (depth === 1 ? "text-xs text-zinc-200" : "text-xs text-zinc-300") : "font-medium text-zinc-100"
              }${sepTop}${childRowCls(isChild, rowIdx)}${hasChildren ? EXPANDABLE_TR : ROW_HOVER}`}
              onClick={hasChildren ? () => onToggle(rowKey) : undefined}
              style={hidden ? { visibility: "collapse" } : undefined}
              aria-hidden={hidden || undefined}
            >
              <td className={`relative w-[1%] whitespace-nowrap border-r border-zinc-800 px-2 py-1.5${cellPin}`} style={{ paddingLeft: 8 + depth * 16 }}>
                {hasChildren ? (
                  <>
                    <ExpandChevron open={open} depth={depth} />
                    {/* 整行 onClick（鼠标/触屏）；按钮负责键盘（Enter/Space 的 click 会冒泡到 tr）与 aria-expanded */}
                    <button
                      type="button"
                      aria-expanded={open}
                      className={EXPAND_BTN + (isChild ? " hover:text-white" : " text-zinc-200 hover:text-white")}
                    >
                      {row.name}
                    </button>
                  </>
                ) : (
                  <span>{row.name}</span>
                )}
              </td>
              {COMPARISON_COLUMNS.map(({ key, get, divider }) => {
                const v = get(row);
                const empty = emptyKeys.has(key);
                let cls = `${empty ? EMPTY_COL_TD : "px-1.5"} py-1.5 text-right${cellPin}`;
                if (divider) cls += " border-l border-zinc-800";
                if (empty) return <td key={key} className={cls}>—</td>;
                if (v == null) return <td key={key} className={cls}>—</td>;

                // 金额列：数据条（长度按全表最大值）
                if (isAmountCol(key)) {
                  const max = maxes[key as AmountKey] || 0;
                  const pct = max > 0 ? Math.min(100, (Math.abs(v) / max) * 100) : 0;
                  return (
                    <td key={key} className={cls}>
                      <div className="relative flex h-4 w-full items-center justify-end">
                        {/* 数据条区：右对齐、最宽 84px（与改前一致）；数字另占整格宽度用于自适应字号 */}
                        <div className="absolute inset-y-0 right-0 w-full max-w-[84px]">
                          <div
                            className="absolute left-0 top-1/2 h-[10px] -translate-y-1/2 rounded-sm"
                            style={{ width: `${pct}%`, background: v >= 0 ? BUSINESS_CHART_COLORS.current : BUSINESS_SERIES_EXTRA.orange, opacity: 0.55 }}
                          />
                        </div>
                        <FitText watch={fmtCell(v, row)} className="relative flex-1 tabular-nums text-right">
                          {fmtCell(v, row)}
                        </FitText>
                      </div>
                    </td>
                  );
                }

                // 增减额：双向数据条（0 在中线，正右负左），白色数字
                if (DELTA_KEYS.has(key)) {
                  const max = deltaMaxes[key] || 0;
                  const half = max > 0 ? Math.min(50, (Math.abs(v) / max) * 50) : 0;
                  return (
                    <td key={key} className={cls}>
                      <div className="relative flex h-4 w-full items-center justify-end">
                        <div className="absolute inset-y-0 right-0 w-full max-w-[84px]">
                          <span className="absolute inset-y-0 left-1/2 w-px bg-[color:var(--og-chart-zero-line)]" />
                          <div
                            className="absolute top-1/2 h-[10px] -translate-y-1/2 rounded-sm"
                            style={{
                              left: v >= 0 ? "50%" : `${50 - half}%`,
                              width: `${half}%`,
                              background: v >= 0 ? BUSINESS_CHART_COLORS.current : BUSINESS_SERIES_EXTRA.orange,
                              opacity: 0.55,
                            }}
                          />
                        </div>
                        <FitText watch={fmtCell(v, row)} className="relative flex-1 tabular-nums text-right">
                          {fmtCell(v, row)}
                        </FitText>
                      </div>
                    </td>
                  );
                }

                // 同比% / 环比%：蓝↑ / 红↓ 前缀 + 白色数值（BUSINESS_TREND_COLORS）
                return (
                  <td key={key} className={cls}>
                    <FitText watch={`${v > 0 ? "↑" : v < 0 ? "↓" : ""}${fmtPct(v)}`} className="tabular-nums text-right">
                      {v > 0 && (
                        <span className="mr-0.5" style={{ color: BUSINESS_TREND_COLORS.up }}>↑</span>
                      )}
                      {v < 0 && (
                        <span className="mr-0.5" style={{ color: BUSINESS_TREND_COLORS.down }}>↓</span>
                      )}
                      {fmtPct(v)}
                    </FitText>
                  </td>
                );
              })}
            </tr>
            {hasChildren && (
              <ComparisonRows
                rows={row.children!}
                depth={depth + 1}
                path={rowKey}
                expanded={expanded}
                onToggle={onToggle}
                maxes={maxes}
                deltaMaxes={deltaMaxes}
                emptyKeys={emptyKeys}
                hidden={hidden || !open}
              />
            )}
          </Fragment>
        );
      })}
    </>
  );
}

function fmtAmount(v: number): string {
  return v.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function signedAmount(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmtAmount(Math.abs(v))}`;
}

function signedPct(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;
}

/** 副数据基准字号：流体 tab token 为上限，随卡片宽度（cqw，父级 @container）按比例下调 */
const METRIC_SUB_FONT = "text-[length:clamp(0.6875rem,min(var(--og-text-tab),5cqw),1.25rem)]";

function MetricYoyArrow({ tone }: { tone: "pos" | "neg" }) {
  const Icon = tone === "pos" ? TrendingUp : TrendingDown;
  const color = tone === "pos" ? BUSINESS_TREND_COLORS.up : BUSINESS_TREND_COLORS.down;
  return <Icon className="h-3 w-3 shrink-0" style={{ color }} />;
}

/**
 * 主数行单位：贴主数区右缘；字号随左侧 FitText（data-fit-px）×0.3。
 * 槽宽固定，避免单位变宽回挤 FitText（对齐经营总览 LeftBandHero）。
 * 4.5rem 盖住上限 80px ×0.3 的「万元」，nowrap 防止换行回挤行高。
 */
function MetricBandUnit({ fitPx }: { fitPx: number | null }) {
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

/** 左栏主数：FitText fill 左齐 | 「万元」固定槽右齐 */
function MetricBandHero({ value }: { value: number }) {
  const text = fmtAmount(value);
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
    <div
      ref={rowRef}
      className="flex min-h-0 min-w-0 w-full max-w-full flex-1 items-end justify-between overflow-hidden"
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
      <MetricBandUnit fitPx={fitPx} />
    </div>
  );
}

/**
 * 左栏单指标：数据在上（LeftBand 层级：hero 主数 + 副指标/涨跌），扁趋势图贴底。
 * 多卡外层合成一块；卡间不画横隔线（趋势图自身起隔断），数据与图之间无隔线。
 */
function MetricBand({
  title,
  total,
  lastCum,
  delta,
  lastYoy,
  chartData,
  stroke,
}: {
  title: string;
  total: number;
  lastCum: number | null;
  delta: number | null;
  lastYoy: number | null;
  chartData: { name: string; v: number | null }[];
  stroke: string;
}) {
  const deltaTone = delta == null ? undefined : delta >= 0 ? "pos" : "neg";
  const yoyTone = lastYoy == null ? undefined : lastYoy >= 0 ? "pos" : "neg";
  const { domain: yDomain, hasNegative } = metricTrendDomain(chartData.map((d) => d.v));

  return (
    <div className="@container flex h-full min-h-0 min-w-0 flex-col overflow-hidden px-[var(--og-space-3)] py-[var(--og-space-2)]">
      {/* 标题：固定卡片顶部，不参与下对齐 */}
      <p className={`shrink-0 truncate ${OG_FLUID_TEXT.body} font-medium tracking-wide text-zinc-400`}>
        {title}
      </p>
      {/* 主数据区：flex-1 吃满标题与趋势之间；hero 行 flex-1 供 FitText fill；副指标 shrink-0 */}
      <div className="mt-[var(--og-space-1)] flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <MetricBandHero value={total} />
        {/* 副指标：上年同期 | 增减 | 同比（字号/色对齐 LeftBandMetricCell）。
         * 数值走 FitText shrink：先按卡宽 cqw 比例取基准字号，仍放不下再按内容宽度等比缩小，不截断 */}
        <div className="mt-[var(--og-space-2)] grid min-w-0 shrink-0 grid-cols-3 gap-x-[var(--og-space-2)]">
          <div className="min-w-0 text-left">
            <p className={`truncate ${OG_FLUID_TEXT.caption} font-medium tracking-wide text-zinc-500`}>
              上年同期
            </p>
            <FitText
              watch={lastCum == null ? "—" : fmtAmount(lastCum)}
              align="left"
              vAlign="middle"
              className={`mt-0.5 tabular-nums ${METRIC_SUB_FONT} font-semibold text-zinc-500`}
              style={{ height: "1.3em" }}
            >
              {lastCum == null ? "—" : fmtAmount(lastCum)}
            </FitText>
          </div>
          <div className="min-w-0 text-center">
            <p className={`truncate ${OG_FLUID_TEXT.caption} font-medium tracking-wide text-zinc-500`}>
              同比增减
            </p>
            <FitText
              watch={`${deltaTone ?? ""}${delta == null ? "—" : signedAmount(delta)}`}
              align="center"
              vAlign="middle"
              className={`mt-0.5 tabular-nums ${METRIC_SUB_FONT} font-semibold ${deltaTone ? "" : "text-zinc-500"}`}
              style={{
                height: "1.3em",
                ...(deltaTone
                  ? { color: deltaTone === "pos" ? BUSINESS_TREND_COLORS.up : BUSINESS_TREND_COLORS.down }
                  : null),
              }}
            >
              <span className="inline-flex items-center gap-0.5">
                {deltaTone ? <MetricYoyArrow tone={deltaTone} /> : null}
                {delta == null ? "—" : signedAmount(delta)}
              </span>
            </FitText>
          </div>
          <div className="min-w-0 text-right">
            <p className={`truncate ${OG_FLUID_TEXT.caption} font-medium tracking-wide text-zinc-500`}>
              同比增减率
            </p>
            <FitText
              watch={`${yoyTone ?? ""}${lastYoy == null ? "—" : signedPct(lastYoy)}`}
              align="right"
              vAlign="middle"
              className={`mt-0.5 tabular-nums ${METRIC_SUB_FONT} font-semibold ${yoyTone ? "" : "text-zinc-500"}`}
              style={{
                height: "1.3em",
                ...(yoyTone
                  ? { color: yoyTone === "pos" ? BUSINESS_TREND_COLORS.up : BUSINESS_TREND_COLORS.down }
                  : null),
              }}
            >
              <span className="inline-flex items-center gap-0.5">
                {yoyTone ? <MetricYoyArrow tone={yoyTone} /> : null}
                {lastYoy == null ? "—" : signedPct(lastYoy)}
              </span>
            </FitText>
          </div>
        </div>
      </div>

      {/* 下：趋势容器恢复自然高度 3.1rem，无内边距；图表 100% 填满；Y 域基线锚定真实 0（全正 [0, max·1.08]；含负值 [min·1.08, max·1.08] 且包含 0 并画零轴线），避免微小波动被放大误导 */}
      <div className="relative h-[3.1rem] min-h-[0.5rem] w-full shrink overflow-hidden">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chartData} margin={{ top: 2, right: 2, bottom: 1, left: 2 }}>
            <YAxis hide width={0} domain={yDomain} />
            <XAxis
              dataKey="name"
              tick={false}
              tickLine={false}
              axisLine={{ stroke: CHART_CHROME.axisLineSoft }}
              height={1}
            />
            {hasNegative ? (
              <ReferenceLine y={0} stroke={CHART_CHROME.axisLine} strokeWidth={1} strokeDasharray="3 3" />
            ) : null}
            <Area
              type="monotone"
              dataKey="v"
              stroke={stroke}
              strokeWidth={1.5}
              fill={stroke}
              fillOpacity={0.22}
              baseValue={0}
              connectNulls={false}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function RatioBandCell({
  label,
  value,
  align = "left",
}: {
  label: string;
  value: number | null;
  align?: "left" | "right";
}) {
  return (
    <div
      className={
        "flex min-h-0 min-w-0 flex-col justify-center overflow-visible px-[var(--og-space-3)] py-[var(--og-space-2)] " +
        (align === "right" ? "text-right" : "text-left")
      }
    >
      <p className={`truncate ${OG_FLUID_TEXT.body} font-medium tracking-wide text-zinc-400`}>
        {label}
      </p>
      <p
        className={
          "mt-[var(--og-space-1)] overflow-visible font-bold leading-tight tracking-tight tabular-nums text-zinc-50 " +
          "text-[length:clamp(1.05rem,min(var(--og-text-hero),12cqw),1.75rem)]"
        }
      >
        {value == null ? "—" : `${value.toFixed(1)}%`}
      </p>
    </div>
  );
}

function MetricAreaCards({ data, kpiRate }: { data: ProjectDetailPayload; kpiRate: number | null }) {
  const labels = data.accounting.labels;
  const rowMap = new Map(data.accounting.rows.map((r) => [r.name, r.data]));
  const cmpMap = new Map(data.comparison.rows.map((r) => [r.name, r]));
  // 成本费用 = 固定支出 + 变动支出（与 4.4 同口径）
  const fixed = data.fixedVariable.rows.find((r) => r.name === "固定支出")?.data ?? [];
  const variable = data.fixedVariable.rows.find((r) => r.name === "变动支出")?.data ?? [];
  const costValues = labels.map((_, i) => {
    const f = fixed[i] ?? null;
    const v = variable[i] ?? null;
    if (f == null && v == null) return null;
    return Math.round(((f ?? 0) + (v ?? 0)) * 100) / 100;
  });

  const totalOf = (name: string) =>
    (rowMap.get(name) ?? []).reduce<number>((acc, v) => acc + (v ?? 0), 0);
  const totalIncome = totalOf("主营收入");
  const profitMargin = totalIncome ? (totalOf("项目利润") / totalIncome) * 100 : null;

  const cards = [
    // 收入 / 项目利润：站点蓝；成本费用：瀑布亏损橙 WF_DECREASE
    { title: "收入", key: "主营收入", values: rowMap.get("主营收入") ?? [], color: FLOW_STROKE },
    { title: "成本费用", key: "成本费用", values: costValues, color: COST_STROKE },
    { title: "项目利润", key: "项目利润", values: rowMap.get("项目利润") ?? [], color: FLOW_STROKE },
  ];

  return (
    /* 多卡视觉合成一块：单边框；卡间无横隔线（趋势图隔断）
     * 行高：上三均分，最下利润率/KPI 适当更矮（内容更少） */
    <div
      className={`grid h-full min-h-0 min-w-0 grid-rows-[1.1fr_1.1fr_1.1fr_0.75fr] ${BUSINESS_PANEL.card}`}
    >
      {cards.map(({ title, key, values, color }) => {
        const total = values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
        const cmp = key === "成本费用" ? data.costComparison : cmpMap.get(key);
        const lastCum = cmp?.lastCum ?? null;
        const lastYoy = cmp?.cumYoy ?? null;
        // 增减额 = 本年累计 − 上年同期
        const delta = lastCum == null ? null : total - lastCum;
        const chartData = values.map((v, i) => ({ name: labels[i], v }));
        return (
          <MetricBand
            key={title}
            title={title}
            total={total}
            lastCum={lastCum}
            delta={delta}
            lastYoy={lastYoy}
            chartData={chartData}
            stroke={color}
          />
        );
      })}
      {/* 最下行更矮；min-h 保比率数字不挤爆 */}
      <div className="@container grid min-h-[4.25rem] min-w-0 grid-cols-2 overflow-hidden">
        <RatioBandCell label="利润率" value={profitMargin} align="left" />
        <RatioBandCell label="KPI达成率" value={kpiRate} align="right" />
      </div>
    </div>
  );
}

/**
 * 左列项目标签：竖写收起 ↔ 同列横写展开（唯一模式）。
 * 展开横签字号 = 顶栏页签 OG_FLUID_TEXT.tab；收起竖签仍 OG_FLUID_TEXT.body。
 * 展开条纵向铺满内容区（签项 flex-1 均分，放不下由 OgScrollArea 内滚）。底轨改到左侧：
 * 竖灰轨 border-l 贯通内容区顶，选中 2px 蓝条 left 叠在轨上（同顶栏 ::after 贴 border-b）。
 * 禁止在滚动内容区加 pl/py 把按钮（及蓝条）从轨缘推开；文案内边距写在按钮上。
 * 展开锚定基 = 当前 selected 竖签（hover 仅触发展开，不对齐 hover 项）；无选中时退回 hover。
 * 横展用一份扁平列表；layout / 双 rAF / width transitionend 再对齐 viewport top。
 * 收起：未改选用进入时「原选中」竖轨锚点；点选用点击瞬间位置。
 */
function ProjectTagColumn({
  projects,
  selectedProject,
  onSelectProject,
}: {
  projects: { name: string; guishu: string }[];
  selectedProject: string | null;
  onSelectProject: (name: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const expandedRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  /** 扁平列表：name → button */
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  /** 展开/收起前记录的目标 viewport top；layout 后调 scroll 对齐 */
  const anchorTopRef = useRef<number | null>(null);
  const anchorNameRef = useRef<string | null>(null);
  /** 进入横轨时记下的「原选中」竖轨锚点；未改选离开时用来恢复 */
  const enterRestoreTopRef = useRef<number | null>(null);
  const enterRestoreNameRef = useRef<string | null>(null);
  /** 本次展开期间是否已 pointerdown/click 改选 */
  const didSelectRef = useRef(false);
  /** 过渡结束后再对齐一次（width / writing-mode / 行高变化后校正） */
  const pendingAlignRef = useRef(false);
  /** 短延迟避免按钮间隙误触 mouseleave 立刻收起 */
  const leaveTimerRef = useRef<number | null>(null);

  const setItemRef = (name: string, el: HTMLButtonElement | null) => {
    if (el) itemRefs.current.set(name, el);
    else itemRefs.current.delete(name);
  };

  const getItemEl = useCallback(
    (name: string): HTMLButtonElement | null => itemRefs.current.get(name) ?? null,
    [],
  );

  const captureAnchor = (name: string | null) => {
    if (!name) {
      anchorTopRef.current = null;
      anchorNameRef.current = null;
      return;
    }
    const el = getItemEl(name);
    if (!el) {
      anchorTopRef.current = null;
      anchorNameRef.current = null;
      return;
    }
    anchorTopRef.current = el.getBoundingClientRect().top;
    anchorNameRef.current = name;
  };

  /** 清除触顶/触底时无法用 scroll 消掉的视觉补偿 */
  const clearAlignCompensate = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    scroller.style.paddingTop = "";
    scroller.style.marginTop = "";
  }, []);

  /**
   * 将同名项 top 拉回锚点；目标误差 <1px。
   * 先 scrollTop；若触顶/触底仍有残差，再用 paddingTop（下推）或 marginTop（上拉）补偿。
   * （扁平单列表无循环段时，顶部附近展开常会触顶。）
   */
  const applyAnchor = useCallback((clearAfter = false) => {
    const targetTop = anchorTopRef.current;
    const name = anchorNameRef.current;
    if (targetTop == null || !name) return false;
    const scroller = scrollRef.current;
    if (!scroller) return false;
    const el = getItemEl(name);
    if (!el) return false;

    clearAlignCompensate();
    // 展开态：签项 flex 拉伸铺满条高，竖签锚点无意义；内容放得下就不对齐（避免 padding/margin 补偿破坏顶/底对齐）
    if (expandedRef.current && scroller.scrollHeight <= scroller.clientHeight + 1) {
      if (clearAfter) {
        anchorTopRef.current = null;
        anchorNameRef.current = null;
        pendingAlignRef.current = false;
      }
      return true;
    }
    const delta = el.getBoundingClientRect().top - targetTop;
    if (Math.abs(delta) >= 0.5) scroller.scrollTop += delta;
    // 展开且需内滚：仅靠 scrollTop 对齐，不再垫高/上拉（保持条顶/底与内容区齐平）
    if (expandedRef.current) {
      if (clearAfter) {
        anchorTopRef.current = null;
        anchorNameRef.current = null;
        pendingAlignRef.current = false;
      }
      return true;
    }

    const residual = el.getBoundingClientRect().top - targetTop;
    if (Math.abs(residual) >= 0.5) {
      if (residual < 0) {
        // 项偏高且已无法再减小 scrollTop → 垫高内容
        scroller.style.paddingTop = `${-residual}px`;
      } else {
        // 项偏低且已无法再增大 scrollTop → 上拉内容
        scroller.style.marginTop = `${-residual}px`;
      }
    }

    if (clearAfter) {
      anchorTopRef.current = null;
      anchorNameRef.current = null;
      pendingAlignRef.current = false;
    }
    return true;
  }, [clearAlignCompensate, getItemEl]);

  const clearLeaveTimer = () => {
    if (leaveTimerRef.current != null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  useLayoutEffect(() => {
    // 每次展开/收起先清补偿，避免竖/横布局切换叠残差
    clearAlignCompensate();
    if (anchorTopRef.current == null || !anchorNameRef.current) return;
    pendingAlignRef.current = true;
    // 同步帧：writing-mode / gap / padding 已切到横展布局
    applyAnchor();
    // 双 rAF：等浏览器完成字体行高与宽度过渡首帧后再校正
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      applyAnchor();
      raf2 = requestAnimationFrame(() => applyAnchor());
    });
    // width transition 200ms；若未触发 transitionend 则超时收尾
    const t = window.setTimeout(() => {
      if (pendingAlignRef.current) applyAnchor(true);
    }, 220);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(t);
    };
  }, [expanded, projects.length, applyAnchor, clearAlignCompensate]);

  useEffect(() => () => clearLeaveTimer(), []);

  /** hover 触发展开；锚定基为 selected 竖签（无选中时退回 hover）；离开未改选靠同源恢复 */
  const openExpanded = (hoverName: string) => {
    clearLeaveTimer();
    if (expandedRef.current) return;
    // 工作锚点：当前选中竖签屏幕 top（非 hover）
    const workName = selectedProject ?? hoverName;
    captureAnchor(workName);
    // 耐久恢复点：与工作锚点同源（选中竖轨）
    if (selectedProject) {
      enterRestoreTopRef.current = anchorTopRef.current;
      enterRestoreNameRef.current = selectedProject;
    } else {
      enterRestoreTopRef.current = null;
      enterRestoreNameRef.current = null;
    }
    didSelectRef.current = false;
    expandedRef.current = true;
    setExpanded(true);
  };

  /** 未改选离开：用进入时锚点收起，避免停在横轨滚动错位 */
  const collapseWithoutSelect = () => {
    clearLeaveTimer();
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      if (!expandedRef.current) return;
      if (didSelectRef.current) {
        expandedRef.current = false;
        setExpanded(false);
        return;
      }
      anchorTopRef.current = enterRestoreTopRef.current;
      anchorNameRef.current = enterRestoreNameRef.current;
      expandedRef.current = false;
      setExpanded(false);
    }, 60);
  };

  const selectFromExpanded = (name: string, el: HTMLButtonElement) => {
    clearLeaveTimer();
    didSelectRef.current = true;
    // 点选锚定：用点击瞬间位置定住再收起（既有行为）
    anchorTopRef.current = el.getBoundingClientRect().top;
    anchorNameRef.current = name;
    enterRestoreTopRef.current = null;
    enterRestoreNameRef.current = null;
    expandedRef.current = false;
    onSelectProject(name);
    setExpanded(false);
  };

  /** 收起竖签：body 量级（紧凑）；字重在 active/idle 分支区分 */
  const tagTypeClass = `${OG_FLUID_TEXT.body} leading-none`;
  /** 展开横签：与顶栏页签（BUSINESS_TAB.itemBase）同源 OG_FLUID_TEXT.tab */
  const tagTypeClassExpanded = `${OG_FLUID_TEXT.tab} leading-none`;

  return (
    <div
      className="relative h-full min-h-0 w-[2.5rem] shrink-0"
      onMouseEnter={clearLeaveTimer}
      onMouseLeave={collapseWithoutSelect}
    >
      {/* 无外层边框/圆角卡片；左灰轨贯通顶；选中蓝条叠在 border-l 上 */}
      <aside
        className={
          "absolute inset-y-0 left-0 z-30 flex h-full min-h-0 flex-col overflow-hidden " +
          "border-l border-[color:var(--biz-tab-rail)] " +
          "transition-[width,background-color] duration-200 ease-out " +
          (expanded
            ? "og-card-elev w-[calc(var(--og-text-tab)*9+1.25rem)] bg-[color:var(--og-tagpop-bg)] backdrop-blur-sm"
            : "w-[2.5rem] bg-transparent")
        }
        onTransitionEnd={(e) => {
          if (e.propertyName !== "width") return;
          if (!pendingAlignRef.current) return;
          applyAnchor(true);
        }}
      >
        <OgScrollArea
          className="min-h-0 flex-1"
          contentRef={scrollRef}
          contentClassName={
            // 内容区禁止 pl/py：否则蓝条随按钮离开轨缘；首项 top 须与轨顶齐平
            expanded
              ? "flex flex-col gap-0 py-0 pl-0 pr-1"
              : "flex flex-col items-stretch gap-0.5 py-0 px-0"
          }
          overflow="y"
          showScrollbar={false}
        >
          {projects.map((p) => {
            const active = selectedProject === p.name;
            return (
              <button
                key={p.name}
                type="button"
                ref={(el) => setItemRef(p.name, el)}
                data-project-tag={p.name}
                onMouseEnter={() => openExpanded(p.name)}
                onClick={(ev) =>
                  expanded
                    ? selectFromExpanded(p.name, ev.currentTarget)
                    : onSelectProject(p.name)
                }
                title={p.name}
                aria-current={active ? "true" : undefined}
                className={
                  (expanded
                    ? // flex-1 均分条高；min-h 为字号倍数下限，放不下时由 OgScrollArea 内滚
                      "relative flex min-h-[calc(var(--og-text-tab)*2.4)] w-full min-w-0 flex-1 items-center py-1 pl-2 text-left "
                    : "relative flex w-full flex-col items-center px-0.5 py-1 ") +
                  `${expanded ? tagTypeClassExpanded : tagTypeClass} transition-colors focus:outline-none ` +
                  `focus-visible:ring-1 focus-visible:ring-[color:var(--biz-tab-accent)]/40 ` +
                  // 选中：字重/字色 + 左轨蓝条；无加亮底
                  (active
                    ? "font-semibold text-zinc-50"
                    : "font-medium text-zinc-600 hover:text-zinc-300")
                }
              >
                {/* 2px 蓝条：left:0 相对按钮左缘，-1px 叠进 aside border-l（同顶栏 bottom-[-1px]） */}
                <span
                  className={
                    "pointer-events-none absolute inset-y-0 left-0 z-[1] w-0.5 -translate-x-px " +
                    (active ? "bg-[color:var(--biz-tab-accent)]" : "bg-transparent")
                  }
                  aria-hidden
                />
                <span
                  className={
                    expanded
                      ? `min-w-0 truncate ${tagTypeClassExpanded}`
                      : `${tagTypeClass} tracking-widest`
                  }
                  style={
                    expanded ? undefined : { writingMode: "vertical-rl", textOrientation: "mixed" }
                  }
                >
                  {p.name}
                </span>
              </button>
            );
          })}
        </OgScrollArea>
      </aside>
    </div>
  );
}

export function ProjectDetailModule({
  selectedProject,
  onSelectProject,
}: {
  selectedProject: string | null;
  onSelectProject: (name: string | null) => void;
}) {
  const { data: accData } = useProjectAccounting();
  // 标签列只列「有归属」项目（「项目列表」sheet 归属列非空：端游老IP/手游老IP/手游新项目/自研项目）；
  // 无归属项目仍可从首页点击进入详情（selectedProject 不在列表内时标签列无高亮，详情照常加载）。
  // 数据源整体缺归属列时退回全量，避免标签列为空、默认选中失效。
  const projects = useMemo(() => {
    const all = accData?.projects ?? [];
    const withGuishu = all.filter((p) => (p.guishu ?? "").trim() !== "");
    return withGuishu.length ? withGuishu : all;
  }, [accData?.projects]);
  const { data, loading } = useProjectDetail(selectedProject);
  // KPI 达成率查全量清单：无归属项目（不在标签列）进详情时也要有值
  const kpiRate = accData?.projects.find((p) => p.name === data?.project)?.kpiRate ?? null;
  // 列表就绪且尚无选中时默认选中首项；已有选中（含用户改选/散点跳转）不覆盖
  useEffect(() => {
    if (selectedProject) return;
    if (!projects.length) return;
    const def = resolveDefaultProjectName(projects);
    if (def) onSelectProject(def);
  }, [projects, selectedProject, onSelectProject]);

  return (
    /* 高度由外层 pageShell 锁；与总览同 inset，列内 min-h-0 滚动 */
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col gap-2">
      {/* 桌面：[标签列 | 五卡 | 图表]；窄屏：标签 → 五卡 → 图表 */}
      <div className="flex min-h-0 flex-1 flex-col items-stretch gap-[var(--og-overview-gap-y)] lg:flex-row">
        <ProjectTagColumn
          projects={projects}
          selectedProject={selectedProject}
          onSelectProject={onSelectProject}
        />

        {/* 仅「首次无数据」时占位；切换项目时保留旧数据原地淡出，禁止插入 flex 兄弟把表格挤右 */}
        {!data && (
          <p className={`min-w-0 flex-1 ${OG_FLUID_TEXT.body} text-zinc-500`}>
            {loading ? "加载中…" : "请选择一个项目查看明细。"}
          </p>
        )}

        {data && (
          <>
            {/* 中栏：左卡融合块；h-full 跟 shell，勿再 100vh−220 / min 520 */}
            {/* 中栏五卡：较原 280px 再收窄一截，把横向空间让给右栏图 */}
            <aside
              aria-busy={loading || undefined}
              className={
                // lg:-ml：抵消标签列↔卡片 flex gap（−1px 补 aside border-l），使「文字右缘→卡片框」= 「左轨→文字左缘」；右栏 flex-1 自动变宽
                "flex h-full min-h-0 w-full shrink-0 flex-col og-clip-shadow transition-opacity duration-150 lg:-ml-[calc(var(--og-overview-gap-y)-1px)] lg:w-[232px] " +
                (loading ? "opacity-60" : "opacity-100")
              }
            >
              <MetricAreaCards data={data} kpiRate={kpiRate} />
            </aside>

            {/* 右栏：文件夹签贴内容框顶；无顶衔接横线；首签左缘 = 面板左缘 */}
            <div
              aria-busy={loading || undefined}
              className={
                "flex min-h-0 min-w-0 flex-1 flex-col transition-opacity duration-150 " +
                (loading ? "opacity-60" : "opacity-100")
              }
            >
              <TabCarouselPanel
                ariaLabel="项目核算图表切换"
                tabs={[
                  {
                    key: "trend",
                    label: "趋势 · 对比分析",
                    content: <TrendComparisonPanel data={data} embedded />,
                  },
                  {
                    key: "acc",
                    label: "月度数据",
                    content: (
                      <div className="h-full min-h-0">
                        <MonthTable
                          key="acc" /* 两张 MonthTable 同位置：必须带 key，否则切 tab 复用实例、展开态串台 */
                          title={`核算表-${data.project}-${data.currentYear}年`}
                          labels={data.accounting.labels}
                          rows={data.accounting.rows}
                          showTotal
                          embedded
                        />
                      </div>
                    ),
                  },
                  {
                    key: "fv",
                    label: "固定/变动费用",
                    content: (
                      <div className="h-full min-h-0">
                        <MonthTable
                          key="fv"
                          title={`固定/变动费用-${data.project}-${data.currentYear}年`}
                          labels={data.fixedVariable.labels}
                          rows={data.fixedVariable.rows}
                          showTotal
                          defaultExpandTop
                          embedded
                        />
                      </div>
                    ),
                  },
                ]}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
