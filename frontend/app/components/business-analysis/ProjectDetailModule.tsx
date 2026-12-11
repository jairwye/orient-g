"use client";

import { Fragment, useEffect, useState } from "react";
import { Pause, Play, TrendingDown, TrendingUp } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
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
import { formatDecimal1 } from "../../competitor/lib/format";
import { ChartPanel } from "../../competitor/components/ChartPanel";
import { BUSINESS_CHART_COLORS } from "../../lib/business_chart_colors";
import { useProjectAccounting, useProjectDetail } from "./useBusinessAnalysis";
import type { ComparisonRow, MonthRow, ProjectDetailPayload } from "./types";

const FLOW_STROKE = BUSINESS_CHART_COLORS.current; // #2563eb 与 1.2 折线一致
const PROFIT_POS = "#2563eb"; // 利润正：蓝
const PROFIT_NEG = "#ef4444"; // 利润负：红
function formatTooltip(v: unknown, name: string): [string, string] {
  const n = typeof v === "number" ? v : v == null ? null : Number(v);
  if (n == null || Number.isNaN(n)) return ["—", name];
  return name === "人数" ? [`${Math.round(n)}人`, name] : [formatDecimal1(n), name];
}

// ── 4.1 趋势 + 对比分析（原 4.1 + 4.2 合并，参考 OG Over Time 风格） ──────────
function TrendComparisonPanel({ data }: { data: ProjectDetailPayload }) {
  const labels = data.accounting.labels;
  const rowMap = new Map(data.accounting.rows.map((r) => [r.name, r.data]));

  // 折线：主营收入；堆叠柱：主营成本、人工成本、直接费用、公摊费用、项目承担
  const income = rowMap.get("主营收入") ?? [];
  const mainCost = rowMap.get("营业成本") ?? [];
  const laborCost = rowMap.get("人工成本") ?? [];
  const directFee = rowMap.get("直接费用") ?? [];
  const sharedFee = rowMap.get("公摊费用") ?? [];
  const projectBorne = rowMap.get("项目承担") ?? [];

  const chartData = labels.map((label, i) => ({
    name: label,
    收入: income[i] ?? null,
    主营成本: mainCost[i] ?? null,
    人工成本: laborCost[i] ?? null,
    直接费用: directFee[i] ?? null,
    公摊费用: sharedFee[i] ?? null,
    项目承担: projectBorne[i] ?? null,
  }));

  // 堆叠柱：同成本色 #ea580c 的 HSL 同色渐变（非透明度，深色底更干净）
  const STACK_COLORS = [
    "#c2410c", // orange-700 深
    "#ea580c", // orange-600
    "#f97316", // orange-500
    "#fb923c", // orange-400
    "#fdba74", // orange-300 浅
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
  // 初始全部折叠
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const onToggle = (key: string) => setExpanded((e) => ({ ...e, [key]: !e[key] }));

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c]">
      {/* 上方：标题行（趋势标题与费用占比标题同一水平线） */}
      <div className="flex shrink-0 items-center gap-2 px-2 pb-2 pt-5">
        <div className="min-w-0 flex-1 px-3">
          <h3 className="text-sm font-bold" style={{ color: "#67e8f9" }}>
            趋势 · 对比分析
          </h3>
        </div>
        <div className="w-[250px] shrink-0">
          <p className="text-sm font-bold" style={{ color: "#67e8f9" }}>
            费用占比
          </p>
        </div>
      </div>
      <div className="flex h-[200px] shrink-0 gap-2 px-2">
        <div className="min-w-0 flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={{ top: 6, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1e3a5f" vertical={false} />
            <XAxis dataKey="name" tick={{ fill: "#94a3b8", fontSize: 11 }} />
            <YAxis
              tick={{ fill: "#94a3b8", fontSize: 11 }}
              tickFormatter={(v: number) => formatDecimal1(v)}
            />
            <Tooltip
              formatter={(v, name) => formatTooltip(v, String(name))}
              contentStyle={{
                background: "#18181b",
                border: "1px solid #52525b",
                borderRadius: 4,
                padding: "4px 8px",
                fontSize: 10,
                lineHeight: 1.625,
                color: "#e4e4e7",
                boxShadow: "0 10px 15px -3px rgb(0 0 0 / 0.3)",
              }}
              labelStyle={{ color: "#e4e4e7", fontSize: 10 }}
              itemStyle={{ color: "#e4e4e7", fontSize: 10 }}
            />
            <Legend
              verticalAlign="top"
              align="right"
              content={() => (
                <div className="flex flex-wrap items-center justify-end gap-3 pr-2 pt-1 text-[10px] text-zinc-400">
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
                </div>
              )}
            />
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
                  contentStyle={{
                    background: "#18181b",
                    border: "1px solid #52525b",
                    borderRadius: 4,
                    padding: "4px 8px",
                    fontSize: 10,
                    lineHeight: 1.625,
                    color: "#e4e4e7",
                    boxShadow: "0 10px 15px -3px rgb(0 0 0 / 0.3)",
                  }}
                  itemStyle={{ color: "#e4e4e7", fontSize: 10 }}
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
                        fill="#a1a1aa"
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

      {/* 下方：对比分析表（右侧滚动条，样式与 4.3 一致） */}
      <div className="proj-list-scroll proj-scroll-thin mt-3 min-h-0 flex-1 overflow-auto border-t border-sky-900/40 px-4">
        <ComparisonTableRows rows={rows} expanded={expanded} onToggle={onToggle} />
      </div>
    </div>
  );
}

// 金额列（数据条）与增减额列（箭头）的键
type AmountKey = "cum" | "lastCum" | "cur" | "last" | "prev";
const AMOUNT_KEYS: AmountKey[] = ["cum", "lastCum", "cur", "last", "prev"];
const DELTA_KEYS = new Set(["cumDelta", "curDelta", "momDelta"]);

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
  return (
    <table className="w-full text-sm tabular-nums">
        <thead style={{ color: "#67e8f9" }}>
          <tr className="text-xs font-medium">
            <th rowSpan={2} className="sticky top-0 z-20 border-r border-sky-900/60 bg-[#0a1421] px-2 py-2 text-left">科目</th>
            <th colSpan={4} className="sticky top-0 z-20 h-9 bg-[#0a1421] px-2 py-0 text-center text-sm font-semibold">本年累计</th>
            <th colSpan={4} className="sticky top-0 z-20 h-9 border-l border-sky-900/60 bg-[#0a1421] px-2 py-0 text-center text-sm font-semibold">当月</th>
            <th colSpan={3} className="sticky top-0 z-20 h-9 border-l border-sky-900/60 bg-[#0a1421] px-2 py-0 text-center text-sm font-semibold">上月</th>
          </tr>
          <tr className="text-xs font-medium">
            <th className="sticky top-9 z-20 bg-[#0a1421] px-2 py-1 text-right">本年累计</th>
            <th className="sticky top-9 z-20 bg-[#0a1421] px-2 py-1 text-right">上年同期</th>
            <th className="sticky top-9 z-20 bg-[#0a1421] px-2 py-1 text-right">增减额</th>
            <th className="sticky top-9 z-20 bg-[#0a1421] px-2 py-1 text-right">同比%</th>
            <th className="sticky top-9 z-20 border-l border-sky-900/60 bg-[#0a1421] px-2 py-1 text-right">当月金额</th>
            <th className="sticky top-9 z-20 bg-[#0a1421] px-2 py-1 text-right">上年同月</th>
            <th className="sticky top-9 z-20 bg-[#0a1421] px-2 py-1 text-right">增减额</th>
            <th className="sticky top-9 z-20 bg-[#0a1421] px-2 py-1 text-right">同比%</th>
            <th className="sticky top-9 z-20 border-l border-sky-900/60 bg-[#0a1421] px-2 py-1 text-right">上月金额</th>
            <th className="sticky top-9 z-20 bg-[#0a1421] px-2 py-1 text-right">增减额</th>
            <th className="sticky top-9 z-20 bg-[#0a1421] px-2 py-1 text-right">环比%</th>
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
          />
        </tbody>
      </table>
  );
}

function MonthlyTrend({ data }: { data: ProjectDetailPayload }) {
  // 月度流水/利润由后端的 project-detail 直接取自「项目核算」sheet（与 3.3/3.4 同源）
  const chartData = data.monthlyTrend.labels.map((label, i) => {
    const profit = data.monthlyTrend.profit[i];
    return {
      name: label,
      流水: data.monthlyTrend.flow[i] ?? null,
      利润正: profit != null && profit >= 0 ? profit : null,
      利润负: profit != null && profit < 0 ? profit : null,
    };
  });
  return (
    <ChartPanel title="项目月度趋势（4.1）" height="h-[360px]">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" vertical={false} />
          <XAxis dataKey="name" tick={{ fill: "#a1a1aa", fontSize: 11 }} />
          <YAxis
            yAxisId="flow"
            orientation="left"
            tick={{ fill: "#a1a1aa", fontSize: 11 }}
            tickFormatter={(v: number) => formatDecimal1(v)}
          />
          <YAxis
            yAxisId="profit"
            orientation="right"
            tick={{ fill: "#a1a1aa", fontSize: 11 }}
            tickFormatter={(v: number) => formatDecimal1(v)}
          />
          <Tooltip formatter={(v, name) => formatTooltip(v, String(name))} />
          <Legend />
          <ReferenceLine yAxisId="profit" y={0} stroke="#52525b" strokeDasharray="4 4" />
          {/* 流水：折线 */}
          <Line
            yAxisId="flow"
            type="monotone"
            dataKey="流水"
            stroke={FLOW_STROKE}
            strokeWidth={2}
            dot={{ fill: FLOW_STROKE, r: 3 }}
            connectNulls={false}
          />
          {/* 利润：正蓝负红柱形 */}
          <Bar yAxisId="profit" dataKey="利润正" fill={PROFIT_POS} barSize={22} radius={[3, 3, 0, 0]} />
          <Bar yAxisId="profit" dataKey="利润负" fill={PROFIT_NEG} barSize={22} radius={[0, 0, 3, 3]} />
        </ComposedChart>
      </ResponsiveContainer>
    </ChartPanel>
  );
}

function MonthRows({
  rows,
  depth,
  path,
  expanded,
  onToggle,
  showTotal,
  accentColor = "#ea580c",
}: {
  rows: MonthRow[];
  depth: number;
  path: string;
  expanded: Record<string, boolean>;
  onToggle: (key: string) => void;
  showTotal: boolean;
  // 二级（展开后）文字色：收入类蓝、成本费用类橙，与 4.4 卡片图一致
  accentColor?: string;
}) {
  const isChild = depth > 0;
  // 展开后的下级文字：二级用所属分类色，三级用浅灰
  const depthCls =
    depth === 0
      ? "font-medium text-zinc-100"
      : depth === 1
        ? "bg-white/[0.04] text-[13px]"
        : "bg-white/[0.08] text-xs text-zinc-200";
  return (
    <>
      {rows.map((row) => {
        const key = `${path}/${row.name}`;
        const hasChildren = !!row.children?.length;
        const open = !!expanded[key];
        // 顶层分隔线：主营收入、人数、项目利润上方
        const sepTop =
          !isChild && (row.name === "项目利润" || row.name === "人数" || row.name === "主营收入")
            ? " border-t border-sky-700/70"
            : "";
        // 项目利润行固定在底部（sticky 加在单元格上）
        const cellPin =
          !isChild && row.name === "项目利润" ? " sticky bottom-0 z-10 bg-[#0a1421]" : "";
        return (
          <Fragment key={key}>
            <tr
              className={`${depthCls}${sepTop}`}
              style={depth === 1 ? { color: accentColor } : undefined}
            >
              <td
                className={`relative border-r border-sky-900/60 px-2 py-1.5${cellPin}`}
                style={{ paddingLeft: 8 + depth * 16 }}
              >
                {depth >= 1 && (
                  <span
                    className="absolute inset-y-0 w-px"
                    style={{
                      left: 16 + (depth - 1) * 16,
                      background: depth >= 2 ? "rgba(125,211,252,0.25)" : "rgba(125,211,252,0.4)",
                    }}
                  />
                )}
                {hasChildren ? (
                  <button
                    onClick={() => onToggle(key)}
                    className={
                      depth === 0
                        ? "text-zinc-200 hover:text-white"
                        : depth === 1
                          ? "hover:text-white"
                          : "text-zinc-100 hover:text-white"
                    }
                  >
                    {depth === 0 ? (open ? "▾ " : "▸ ") : open ? "▽ " : "▷ "}{row.name}
                  </button>
                ) : (
                  <span>{row.name}</span>
                )}
              </td>
              {row.data.map((v, i) => (
                <td key={i} className={`px-2 py-1.5 text-right${cellPin}`}>
                  {fmtCell(v, row)}
                </td>
              ))}
              {showTotal && (
                <td className={`border-l border-sky-900/60 px-2 py-1.5 text-right${cellPin}`}>
                  {row.total == null ? "—" : formatDecimal1(row.total)}
                </td>
              )}
              <td className={`px-2 py-1.5${cellPin}`}>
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
                accentColor={row.name.includes("收入") ? FLOW_STROKE : "#ea580c"}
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
}: {
  title: string;
  labels: string[];
  rows: MonthRow[];
  showTotal?: boolean;
  defaultExpandTop?: boolean;
}) {
  // 4.3 默认展开一级分组（固定支出 / 变动支出），二级明细保持折叠
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() =>
    defaultExpandTop ? Object.fromEntries(rows.map((r) => [`/${r.name}`, true])) : {},
  );
  const onToggle = (key: string) => setExpanded((e) => ({ ...e, [key]: !e[key] }));
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c]">
      <div className="shrink-0 px-5 pb-2 pt-4">
        <h3 className="text-sm font-bold" style={{ color: "#67e8f9" }}>{title}</h3>
      </div>
      <div className="proj-list-scroll proj-scroll-thin min-h-0 flex-1 overflow-auto px-4">
        <table className="w-full text-sm tabular-nums">
          <thead style={{ color: "#67e8f9" }}>
            <tr className="text-xs font-medium">
              <th className="sticky top-0 z-20 border-r border-sky-900/60 bg-[#0a1421] px-2 py-2 text-left">科目</th>
              {labels.map((l) => (
                <th key={l} className="sticky top-0 z-20 bg-[#0a1421] px-2 py-2 text-right text-xs font-semibold">{l}</th>
              ))}
              {showTotal && (
                <th className="sticky top-0 z-20 border-l border-sky-900/60 bg-[#0a1421] px-2 py-2 text-right text-xs font-semibold">本年累计</th>
              )}
              <th className="sticky top-0 z-20 bg-[#0a1421] px-2 py-2 text-center text-xs font-semibold">趋势</th>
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
            />
          </tbody>
        </table>
      </div>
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
  const LINE_COLOR = "#a1a1aa"; // 折线用 1.2 的灰色；圆点用 4.1 折线的蓝色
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
}: {
  rows: ComparisonRow[];
  depth: number;
  path: string;
  expanded: Record<string, boolean>;
  onToggle: (key: string) => void;
  maxes: Record<AmountKey, number>;
  deltaMaxes: Record<string, number>;
}) {
  // 11 列：0 cum, 1 lastCum, 2 cumDelta, 3 cumYoy, 4 cur, 5 last, 6 curDelta, 7 curYoy, 8 prev, 9 momDelta, 10 momRate
  const COLUMNS: { key: string; get: (r: ComparisonRow) => number | null; divider: boolean }[] = [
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
  const isAmountCol = (k: string) => (AMOUNT_KEYS as string[]).includes(k);
  const isChild = depth > 0;

  return (
    <>
      {rows.map((row) => {
        const rowKey = `${path}/${row.name}`;
        const hasChildren = !!row.children?.length;
        const open = !!expanded[rowKey];
        // 顶层分隔线：主营收入、人数、项目利润上方
        const sepTop =
          !isChild && (row.name === "项目利润" || row.name === "人数" || row.name === "主营收入")
            ? " border-t border-sky-700/70"
            : "";
        // 项目利润行固定在底部（sticky 加在单元格上，tr 上不生效）
        const cellPin =
          !isChild && row.name === "项目利润" ? " sticky bottom-0 z-10 bg-[#0a1421]" : "";
        return (
          <Fragment key={rowKey}>
            <tr
              className={`${
                isChild ? "bg-[#a1a1aa]/10 text-xs text-white" : "font-medium text-zinc-100"
              }${sepTop}`}
            >
              <td className={`border-r border-sky-900/60 px-2 py-1.5${cellPin}`} style={{ paddingLeft: 8 + depth * 16 }}>
                {hasChildren ? (
                  <button
                    onClick={() => onToggle(rowKey)}
                    className={isChild ? "text-white" : "text-zinc-200 hover:text-white"}
                  >
                    {open ? "▾ " : "▸ "}{row.name}
                  </button>
                ) : (
                  <span className={isChild ? "text-white" : ""}>{row.name}</span>
                )}
              </td>
              {COLUMNS.map(({ key, get, divider }) => {
                const v = get(row);
                let cls = `px-2 py-1.5 text-right${cellPin}`;
                if (divider) cls += " border-l border-sky-900/60";
                if (v == null) return <td key={key} className={cls}>—</td>;

                // 金额列：数据条（长度按全表最大值）
                if (isAmountCol(key)) {
                  const max = maxes[key as AmountKey] || 0;
                  const pct = max > 0 ? Math.min(100, (Math.abs(v) / max) * 100) : 0;
                  return (
                    <td key={key} className={cls}>
                      <div className="relative ml-auto flex h-4 w-full max-w-[84px] items-center justify-end">
                        <div
                          className="absolute left-0 top-1/2 h-[10px] -translate-y-1/2 rounded-sm"
                          style={{ width: `${pct}%`, background: v >= 0 ? "#10b981" : "#f87171", opacity: 0.55 }}
                        />
                        <span className="relative tabular-nums">{fmtCell(v, row)}</span>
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
                      <div className="relative ml-auto flex h-4 w-full max-w-[84px] items-center justify-end">
                        <span className="absolute inset-y-0 left-1/2 w-px bg-white/15" />
                        <div
                          className="absolute top-1/2 h-[10px] -translate-y-1/2 rounded-sm"
                          style={{
                            left: v >= 0 ? "50%" : `${50 - half}%`,
                            width: `${half}%`,
                            background: v >= 0 ? "#10b981" : "#f87171",
                            opacity: 0.55,
                          }}
                        />
                        <span className="relative tabular-nums text-white">{fmtCell(v, row)}</span>
                      </div>
                    </td>
                  );
                }

                // 同比% / 环比%：绿↑ / 红↓ 前缀 + 白色数值
                return (
                  <td key={key} className={cls}>
                    <span className="inline-flex items-center gap-0.5 tabular-nums text-white">
                      {v > 0 && <span className="text-emerald-400">↑</span>}
                      {v < 0 && <span className="text-red-400">↓</span>}
                      {fmtPct(v)}
                    </span>
                  </td>
                );
              })}
            </tr>
            {hasChildren && open && (
              <ComparisonRows
                rows={row.children!}
                depth={depth + 1}
                path={rowKey}
                expanded={expanded}
                onToggle={onToggle}
                maxes={maxes}
                deltaMaxes={deltaMaxes}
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

function RatioCard({ label, value, color }: { label: string; value: number | null; color: string }) {
  return (
    <div className="relative flex min-h-[110px] flex-1 flex-col overflow-hidden rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-2 pr-3 pb-3">
      <p className="relative z-10 text-sm font-bold text-cyan-300">{label}</p>
      <div className="relative z-10 flex flex-1 items-center justify-center">
        <p
          className="text-center text-2xl font-bold tabular-nums leading-none"
          style={{ color }}
        >
          {value == null ? "—" : `${value.toFixed(1)}%`}
        </p>
      </div>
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
    // 收入：2.1 收入色；成本费用：2.1 增加色；项目利润：3.3 琥珀色
    { title: "收入", key: "主营收入", values: rowMap.get("主营收入") ?? [], color: FLOW_STROKE },
    { title: "成本费用", key: "成本费用", values: costValues, color: "#ea580c" },
    { title: "项目利润", key: "项目利润", values: rowMap.get("项目利润") ?? [], color: "#f59e0b" },
  ];

  return (
    <>
      {cards.map(({ title, key, values, color }) => {
        const total = values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
        const cmp = key === "成本费用" ? data.costComparison : cmpMap.get(key);
        const lastCum = cmp?.lastCum ?? null;
        const lastYoy = cmp?.cumYoy ?? null;
        // 增减额 = 本年累计 − 上年同期
        const delta = lastCum == null ? null : total - lastCum;
        const stroke = color;
        const chartData = values.map((v, i) => ({ name: labels[i], v }));
        return (
          <div
            key={title}
            className="relative flex min-h-[110px] flex-1 flex-col overflow-hidden rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-2 pr-3 pb-3"
          >
            <p className="relative z-10 text-sm font-bold text-cyan-300">{title}</p>
            <div className="pointer-events-none absolute inset-0 opacity-[0.4]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 28, right: 0, bottom: 0, left: 0 }}>
                  <Area
                    type="monotone"
                    dataKey="v"
                    stroke={stroke}
                    strokeWidth={1.5}
                    fill={stroke}
                    fillOpacity={0.85}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="relative z-10 flex flex-1 flex-col items-center justify-center">
              <p className="text-3xl font-bold tabular-nums leading-none tracking-tight text-zinc-100">
                {fmtAmount(total)}
              </p>
              <p className="mt-2 text-[12px] text-zinc-100">
                上年同期：
                <span className="tabular-nums">
                  {lastCum == null ? "—" : fmtAmount(lastCum)}
                </span>
              </p>
              {/* 下一行：增减额 + 同比幅度（不显示“比例”文字） */}
              <p className="mt-1 flex items-center gap-1 text-[12px] text-zinc-100">
                <span>增减：</span>
                <span
                  className={`tabular-nums ${
                    delta == null
                      ? "text-zinc-100"
                      : delta >= 0
                        ? "text-emerald-500"
                        : "text-red-500"
                  }`}
                >
                  {delta == null
                    ? "—"
                    : `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${fmtAmount(Math.abs(delta))}`}
                </span>
                <span
                  className={`ml-1 flex items-center gap-0.5 ${
                    lastYoy == null
                      ? "text-zinc-100"
                      : lastYoy >= 0
                        ? "text-emerald-500"
                        : "text-red-500"
                  }`}
                >
                  {lastYoy != null &&
                    (lastYoy >= 0 ? (
                      <TrendingUp className="h-3 w-3" />
                    ) : (
                      <TrendingDown className="h-3 w-3" />
                    ))}
                  <span className="tabular-nums">
                    {lastYoy == null
                      ? "—"
                      : `${lastYoy > 0 ? "+" : lastYoy < 0 ? "−" : ""}${Math.abs(lastYoy).toFixed(1)}%`}
                  </span>
                </span>
              </p>
            </div>
          </div>
        );
      })}
      <div className="grid flex-1 grid-cols-2 gap-3">
        <RatioCard
          label="利润率"
          value={profitMargin}
          color="#f59e0b"
        />
        <RatioCard label="KPI达成率" value={kpiRate} color="#10b981" />
      </div>
    </>
  );
}

const GUISHU_TABS = ["端游老IP", "手游老IP", "手游新项目", "自研项目"];

// 右侧面板切页：4.1 / 4.2 / 4.3（左侧固定不动，底部轮播圆点切换）
const RIGHT_TABS: { key: "trend" | "acc" | "fv"; label: string }[] = [
  { key: "trend", label: "趋势 · 对比分析" },
  { key: "acc", label: "月度核算表1" },
  { key: "fv", label: "固定/变动费用" },
];

export function ProjectDetailModule({
  selectedProject,
  onSelectProject,
}: {
  selectedProject: string | null;
  onSelectProject: (name: string | null) => void;
}) {
  const { data: accData } = useProjectAccounting();
  const projects = accData?.projects ?? [];
  const { data, loading } = useProjectDetail(selectedProject);
  const kpiRate = projects.find((p) => p.name === data?.project)?.kpiRate ?? null;
  const [rightTab, setRightTab] = useState<"trend" | "acc" | "fv">("trend");
  // 自动轮播：默认开启，10s 间隔；悬停控制条暂停，手动点击圆点后停止
  const [autoPlay, setAutoPlay] = useState(true);
  const [hovering, setHovering] = useState(false);

  useEffect(() => {
    if (!autoPlay || hovering) return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      setRightTab((cur) => {
        const i = RIGHT_TABS.findIndex((t) => t.key === cur);
        return RIGHT_TABS[(i + 1) % RIGHT_TABS.length].key;
      });
    }, 10000);
    return () => window.clearInterval(id);
  }, [autoPlay, hovering]);

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4">
        <aside className="sticky top-4 flex h-[calc(100vh-160px)] min-h-[520px] w-[280px] shrink-0 flex-col justify-between">
          <div className="grid grid-cols-2 gap-2">
            {GUISHU_TABS.map((g) => {
              const guishuProjects = projects.filter((p) => p.guishu === g);
              const isSelected = selectedProject != null && guishuProjects.some((p) => p.name === selectedProject);
              return (
                <select
                  key={g}
                  value={isSelected ? selectedProject! : g}
                  onChange={(e) => onSelectProject(e.target.value || null)}
                  style={{ colorScheme: "dark" }}
                  className={
                    "h-11 rounded-md border px-2 text-sm transition-colors " +
                    (isSelected
                      ? "border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] text-zinc-100"
                      : "border-zinc-700 bg-zinc-900 text-zinc-200")
                  }
                >
                  {/* 展开列表的背景与未选中切片器一致（zinc-900 #18181b） */}
                  <option value={g} disabled style={{ background: "#18181b", color: "#a1a1aa" }}>
                    {g}
                  </option>
                  {guishuProjects.map((p) => (
                    <option
                      key={p.name}
                      value={p.name}
                      style={{ background: "#18181b", color: "#e4e4e7" }}
                    >
                      {p.name}
                    </option>
                  ))}
                </select>
              );
            })}
          </div>
          <div className="mt-[90px] flex min-h-0 flex-1 flex-col gap-3">
            {data && <MetricAreaCards data={data} kpiRate={kpiRate} />}
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {loading && <p className="text-sm text-zinc-500">加载中…</p>}
          {!loading && !data && <p className="text-sm text-zinc-500">请选择一个项目查看明细。</p>}

          {data && (
            <>
              {/* 面板高度与左侧 4.4 齐平（轮播圆点在其下方） */}
              <div
                className="flex h-[calc(100vh-160px)] min-h-[520px] flex-col"
                onMouseEnter={() => setHovering(true)}
                onMouseLeave={() => setHovering(false)}
              >
                <div className="min-h-0 flex-1">
                {rightTab === "trend" && <TrendComparisonPanel data={data} />}
                {rightTab === "acc" && (
                  <div className="h-full min-h-0">
                    <MonthTable
                      title={`核算表-${data.project}-${data.currentYear}年`}
                      labels={data.accounting.labels}
                      rows={data.accounting.rows}
                      showTotal
                    />
                  </div>
                )}
                {rightTab === "fv" && (
                  <div className="h-full min-h-0">
                    <MonthTable
                      title={`固定/变动费用-${data.project}-${data.currentYear}年`}
                      labels={data.fixedVariable.labels}
                      rows={data.fixedVariable.rows}
                      showTotal
                      defaultExpandTop
                    />
                  </div>
                )}
                </div>
              </div>
              {/* 4.1 / 4.2 / 4.3 轮播圆点（位于面板下方，4.1 底部与 4.4 对齐） */}
              <div className="flex shrink-0 items-center justify-center gap-2 pb-1">
                {RIGHT_TABS.map((t) => (
                  <button
                    key={t.key}
                    onClick={() => {
                      setRightTab(t.key);
                      setAutoPlay(false);
                    }}
                    title={t.label}
                    aria-label={t.label}
                    className={
                      "h-1.5 rounded-full transition-all " +
                      (rightTab === t.key
                        ? "w-5 bg-sky-400"
                        : "w-1.5 bg-zinc-600 hover:bg-zinc-500")
                    }
                  />
                ))}
                <button
                  onClick={() => setAutoPlay((v) => !v)}
                  title={autoPlay ? "暂停自动轮播" : "开始自动轮播"}
                  aria-label={autoPlay ? "暂停自动轮播" : "开始自动轮播"}
                  className="ml-1 flex h-4 w-4 items-center justify-center rounded-full text-zinc-500 transition-colors hover:text-zinc-300"
                >
                  {autoPlay ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
