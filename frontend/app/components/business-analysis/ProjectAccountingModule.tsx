"use client";

import { useMemo } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import {
  Bar,
  BarChart,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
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
import { BUSINESS_CHART_COLORS } from "../../lib/business_chart_colors";
import { formatDecimal1 } from "../../competitor/lib/format";
import { ChartPanel } from "../../competitor/components/ChartPanel";
import { useProjectAccounting } from "./useBusinessAnalysis";
import type { ProjectAccountingPayload } from "./types";

function categoryColor(category: string): string {
  if (category === "端游") return "#3b82f6";
  if (category === "手游") return "#22c55e";
  return "#a1a1aa";
}

/** 单个指标：数值 + 标签，左侧细竖线（参考图版式，紧凑尺寸） */
function Metric({
  value,
  label,
  tone,
  sub,
  rule = false,
}: {
  value: string;
  label: string;
  tone?: "pos" | "neg";
  sub?: string;
  rule?: boolean;
}) {
  return (
    <div className={rule ? "border-l-2 border-cyan-400/50 pl-2" : ""}>
      <p
        className={
          "flex items-center gap-1 truncate text-[17px] font-bold tabular-nums leading-tight " +
          (tone === "pos" ? "text-emerald-400" : tone === "neg" ? "text-red-400" : "text-white")
        }
      >
        {tone === "pos" && <TrendingUp className="h-3.5 w-3.5 shrink-0" />}
        {tone === "neg" && <TrendingDown className="h-3.5 w-3.5 shrink-0" />}
        {value}
      </p>
      <p className="mt-0.5 truncate text-[11px] text-zinc-400">
        {label}
        {sub ? <span className="text-zinc-500"> · {sub}</span> : null}
      </p>
    </div>
  );
}

function pct(v: number | null | undefined): string {
  return v == null ? "—" : `${Number(v).toFixed(1)}%`;
}

/** 列表滚动条样式见 globals.css 的 .proj-list-scroll；proj-scroll-thin 统一缩窄为 6px
 *  -mr-4 抵消卡片 p-4 的右内边距，让滚动条贴到卡片最右侧 */
const LIST_SCROLL = "proj-list-scroll proj-scroll-thin -mr-4 overflow-y-auto pr-4";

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

/** 全项目（Total Number）：3 列 × 2 行 */
function TotalBlock({ card }: { card: ProjectCardData }) {
  return (
    <div>
      <p className="mb-3 text-sm font-bold text-cyan-300">{card.title}</p>
      <div className="grid grid-cols-3 gap-x-5 gap-y-3.5">
        {/* 第一行：流水 / 流水同比增减额+增减率 / KPI 达成率（仅流水带竖线） */}
        <Metric value={formatDecimal1(card.flow)} label="流水" rule />
        <Metric
          value={signed(card.flowYoy)}
          tone={card.flowYoy >= 0 ? "pos" : "neg"}
          label="同比"
          sub={card.flowYoyRate != null ? `${card.flowYoyRate.toFixed(1)}%` : "—"}
        />
        <Metric value={pct(card.kpiRate)} label="KPI 达成率" />

        {/* 第二行：利润 / 利润同比增减额+增减率 / 利润率（仅利润带竖线） */}
        <Metric value={formatDecimal1(card.profit)} label="利润" rule />
        <Metric
          value={signed(card.profitYoy)}
          tone={card.profitYoy >= 0 ? "pos" : "neg"}
          label="同比"
          sub={card.profitYoyRate != null ? `${card.profitYoyRate.toFixed(1)}%` : "—"}
        />
        <Metric value={pct(card.profitMargin)} label="利润率" />
      </div>
    </div>
  );
}

/** 端游 / 手游：2 列 × 3 行（内嵌小卡） */
function CategoryBlock({ card, total }: { card: ProjectCardData; total: ProjectCardData }) {
  const flowShare = total.flow ? (card.flow / total.flow) * 100 : null;
  const profitShare = total.profit ? (card.profit / total.profit) * 100 : null;

  return (
    <div className="rounded-lg border border-cyan-900/60 bg-[#0a1626]/80 p-4">
      <p className="mb-3 text-sm font-bold text-cyan-300">{card.title}</p>
      <div className="grid grid-cols-2 gap-x-5">
        {/* 左列：流水组（不带竖线） */}
        <div className="flex flex-col gap-3">
          <Metric value={formatDecimal1(card.flow)} label="流水" sub={`占比 ${flowShare != null ? flowShare.toFixed(1) : "—"}%`} />
          <Metric
            value={signed(card.flowYoy)}
            tone={card.flowYoy >= 0 ? "pos" : "neg"}
            label="同比"
            sub={card.flowYoyRate != null ? `${card.flowYoyRate.toFixed(1)}%` : "—"}
          />
          <Metric value={pct(card.kpiRate)} label="KPI 达成率" />
        </div>

        {/* 右列：利润组（整列一根竖线） */}
        <div className="flex flex-col gap-3 border-l-2 border-cyan-400/50 pl-3">
          <Metric value={formatDecimal1(card.profit)} label="利润" sub={`占比 ${profitShare != null ? profitShare.toFixed(1) : "—"}%`} />
          <Metric
            value={signed(card.profitYoy)}
            tone={card.profitYoy >= 0 ? "pos" : "neg"}
            label="同比"
            sub={card.profitYoyRate != null ? `${card.profitYoyRate.toFixed(1)}%` : "—"}
          />
          <Metric value={pct(card.profitMargin)} label="利润率" />
        </div>
      </div>
    </div>
  );
}

/** 3.1：三张卡片合并为一张总卡（全项目在上、端游/手游在下） */
function CardRow({ data }: { data: ProjectAccountingPayload }) {
  const total = data.cards.find((c) => c.title === "全项目") ?? data.cards[data.cards.length - 1];
  const subs = data.cards.filter((c) => c !== total);

  return (
    <div className="mx-auto w-full max-w-[600px] rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-5">
      <TotalBlock card={total} />
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        {subs.map((c) => (
          <CategoryBlock key={c.title} card={c} total={total} />
        ))}
      </div>
    </div>
  );
}

/** 3.2：海外流水占比（改进版环形图：圆心总额 + 图例带数值与占比） */
function OverseasRatioCard({ data }: { data: ProjectAccountingPayload }) {
  const domestic = data.overseasRatio.domestic;
  const overseas = data.overseasRatio.overseas;
  const total = domestic + overseas;
  const pctOf = (v: number) => (total > 0 ? (v / total) * 100 : 0);

  const pieData = [
    { key: "domestic", name: "国内", value: domestic, color: "#1e4a8a" },
    { key: "overseas", name: "海外", value: overseas, color: "#60a5fa" },
  ];

  return (
    <div className="flex h-[310px] w-full max-w-[320px] flex-col rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-4">
      <p className="mb-2 text-sm font-bold text-cyan-300">海外流水占比</p>

      <div className="relative min-h-0 flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={pieData}
              dataKey="value"
              nameKey="name"
              innerRadius="62%"
              outerRadius="86%"
              paddingAngle={2}
              stroke="none"
              startAngle={90}
              endAngle={-270}
            >
              {pieData.map((d) => (
                <Cell key={d.key} fill={d.color} />
              ))}
            </Pie>
            <Tooltip formatter={(v: number) => formatDecimal1(v)} />
          </PieChart>
        </ResponsiveContainer>

        {/* 圆心：海外流水总额 + 占比 */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <p className="text-[10px] text-zinc-500">海外流水</p>
          <p className="text-base font-bold tabular-nums text-zinc-100">{formatDecimal1(overseas)}</p>
          <p className="text-[10px] tabular-nums text-cyan-300">占 {pctOf(overseas).toFixed(1)}%</p>
        </div>
      </div>

      {/* 图例：带数值与占比 */}
      <div className="mt-2 shrink-0 space-y-1">
        {pieData.map((d) => (
          <div key={d.key} className="flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1.5 text-zinc-400">
              <i className="inline-block h-2 w-2 rounded-sm" style={{ background: d.color }} />
              {d.name}
            </span>
            <span className="tabular-nums text-zinc-300">
              {formatDecimal1(d.value)}
              <span className="ml-1 text-zinc-500">{pctOf(d.value).toFixed(1)}%</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function OverseasDonut({ data }: { data: ProjectAccountingPayload }) {
  const pieData = [
    { name: "国内", value: data.overseasRatio.domestic },
    { name: "海外", value: data.overseasRatio.overseas },
  ];
  return (
    <ChartPanel title="海外流水占比" height="h-[300px]">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={pieData} dataKey="value" nameKey="name" innerRadius="60%" outerRadius="85%" paddingAngle={2} stroke="none">
            <Cell fill={BUSINESS_CHART_COLORS.current} />
            <Cell fill={BUSINESS_CHART_COLORS.actual} />
          </Pie>
          <Tooltip formatter={(v: number) => formatDecimal1(v)} />
          <Legend verticalAlign="bottom" />
        </PieChart>
      </ResponsiveContainer>
    </ChartPanel>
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
      <p className="mb-1.5 text-xs font-medium text-zinc-100">{p.name}</p>
      <ul className="space-y-0.5 text-xs tabular-nums text-zinc-300">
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
  const MARGIN_LINE_COLOR = "#fbbf24";

  return (
    <div className="flex h-[410px] flex-col rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-4">
      <div className="mb-1 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-cyan-300">流水-利润分布</h3>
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
          <span className="absolute left-9 top-1 text-[10px] text-zinc-500">低流水 · 盈利</span>
          <span className="absolute right-3 top-1 text-[10px] text-zinc-500">高流水 · 盈利</span>
          <span className="absolute bottom-7 left-9 text-[10px] text-zinc-500">低流水 · 亏损</span>
          <span className="absolute bottom-7 right-3 text-[10px] text-zinc-500">高流水 · 亏损</span>
        </div>

        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 20, right: 20, bottom: 18, left: 4 }}>
            <XAxis
              type="number"
              dataKey="flow"
              name="流水"
              domain={xNice.domain}
              ticks={xNice.ticks}
              allowDecimals={false}
              tick={{ fill: "#a1a1aa", fontSize: 10 }}
              tickFormatter={(v: number) => Math.round(v).toLocaleString("zh-CN")}
            />
            <YAxis
              type="number"
              dataKey="profit"
              name="利润"
              domain={yNice.domain}
              ticks={yNice.ticks}
              allowDecimals={false}
              tick={{ fill: "#a1a1aa", fontSize: 10 }}
              tickFormatter={(v: number) => Math.round(v).toLocaleString("zh-CN")}
            />
            <ZAxis type="number" dataKey="z" range={[60, 420]} />
            {/* 四象限底色：横轴平均流水分界，纵轴 0 分界（盈利/亏损） */}
            <ReferenceArea x1={avgFlow} x2={xNice.domain[1]} y1={0} y2={yNice.domain[1]} fill="#22c55e" fillOpacity={0.05} stroke="none" />
            <ReferenceArea x1={xNice.domain[0]} x2={avgFlow} y1={0} y2={yNice.domain[1]} fill="#38bdf8" fillOpacity={0.05} stroke="none" />
            <ReferenceArea x1={avgFlow} x2={xNice.domain[1]} y1={yNice.domain[0]} y2={0} fill="#f59e0b" fillOpacity={0.05} stroke="none" />
            <ReferenceArea x1={xNice.domain[0]} x2={avgFlow} y1={yNice.domain[0]} y2={0} fill="#ef4444" fillOpacity={0.05} stroke="none" />
            <ReferenceLine x={avgFlow} stroke="#52525b" strokeDasharray="4 4" />
            <ReferenceLine y={0} stroke="#52525b" strokeDasharray="4 4" />
            {marginSegment && (
              <ReferenceLine
                segment={marginSegment}
                stroke={MARGIN_LINE_COLOR}
                strokeDasharray="6 4"
                strokeWidth={1.5}
              />
            )}
            <Tooltip cursor={{ strokeDasharray: "3 3" }} content={<FlowProfitScatterTooltip />} />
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

function FlowAchievementBar({ data }: { data: ProjectAccountingPayload }) {
  const chartData = useMemo(
    () => data.flowAchievement.labels.map((name, i) => ({ name, 实际: data.flowAchievement.actual[i], 目标: data.flowAchievement.target[i] })),
    [data]
  );
  return (
    <ChartPanel title="项目流水达成率（实际 vs 目标）" height="h-[480px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={chartData} layout="vertical" margin={{ top: 8, right: 8, left: 8, bottom: 8 }}>
          <XAxis type="number" tick={{ fill: "#a1a1aa", fontSize: 11 }} />
          <YAxis type="category" dataKey="name" width={110} tick={{ fill: "#a1a1aa", fontSize: 11 }} />
          <Tooltip formatter={(v: number) => formatDecimal1(v)} />
          <Legend />
          <Bar dataKey="实际" fill={BUSINESS_CHART_COLORS.actual} barSize={14} />
          <Bar dataKey="目标" fill={BUSINESS_CHART_COLORS.target} barSize={14} />
        </BarChart>
      </ResponsiveContainer>
    </ChartPanel>
  );
}

/**
 * 3.3 + 3.5 合并：项目流水达成（实际 vs 目标，含上年参考）
 * 版式参考「Target Achievement」：左侧名称、右侧分段进度条、超出滚动。
 */
const TARGET_COLOR = "#f59e0b"; // 本年实际（琥珀，顶层）
const LASTYEAR_COLOR = "#589fe7"; // 上年同期（RGB 88,159,231，中层）
const KPI_COLOR = "#2a6f79"; // KPI-B（墨青，底层基准）

const NAME_W = 112; // 项目名列宽
const META_W = 84; // 本年实际 + 同比列宽
const RATE_W = 56; // 达成率列宽

function ProjectTargetChart({ data }: { data: ProjectAccountingPayload }) {
  const rows = data.flowAchievement.labels.map((name, i) => {
    const actual = data.flowAchievement.actual[i] ?? 0;
    const target = data.flowAchievement.target[i] ?? 0;
    const lastYear = data.flowByProject.previousYear[i] ?? 0;
    // 同比：有上年同期数据才计算，分母取绝对值以保留真实方向
    const yoyRate = lastYear !== 0 ? ((actual - lastYear) / Math.abs(lastYear)) * 100 : null;
    return { name, actual, target, lastYear, yoyRate };
  }).sort((a, b) => b.actual - a.actual); // 按本年实际流水从高到低

  const posMax = Math.max(...rows.flatMap((r) => [r.actual, r.target, r.lastYear, 0]));
  const negMax = Math.max(...rows.flatMap((r) => [-r.actual, -r.target, -r.lastYear, 0]));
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
    <div className="flex h-[410px] flex-col rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-4">
      <div className="mb-1 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-cyan-300">项目流水</h3>
        <div className="flex items-center gap-3 text-[10px] text-zinc-400">
          <span className="flex items-center gap-1">
            <i className="inline-block h-2 w-4 rounded-sm" style={{ background: KPI_COLOR }} />KPI-B
          </span>
          <span className="flex items-center gap-1">
            <i className="inline-block h-2 w-4 rounded-sm" style={{ background: LASTYEAR_COLOR }} />上年同期
          </span>
          <span className="flex items-center gap-1">
            <i className="inline-block h-2 w-4 rounded-sm" style={{ background: TARGET_COLOR }} />本年实际
          </span>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-zinc-500">暂无数据</p>
      ) : (
        <>
          {/* 顶部刻度（唯一显示数字的位置） */}
          <div className="mb-1 flex shrink-0 items-center gap-2">
            <div style={{ width: NAME_W + META_W + 8 }} className="shrink-0" />
            <div className="relative h-4 flex-1">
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
            <div style={{ width: RATE_W }} className="shrink-0" />
          </div>

          {/* 项目列表：约 10 行可见，其余滚动 */}
          <div className={`min-h-0 flex-1 ${LIST_SCROLL}`}>
            {rows.map((r) => {
              const actualPct = toPct(r.actual);
              const rate = r.target > 0 ? (r.actual / r.target) * 100 : null;
              return (
                <div
                  key={r.name}
                  className="group relative flex items-center gap-2 py-[3px]"
                >
                  {/* 左侧一行：项目名 + 本年实际 + 同比（右对齐，紧贴数据条左侧） */}
                  <div className="flex shrink-0 items-baseline" style={{ width: NAME_W + META_W }}>
                    {/* 项目名保持原位（左） */}
                    <span className="min-w-0 truncate text-[12px] text-zinc-200">{r.name}</span>
                    {/* 数值右对齐、紧贴数据条 */}
                    <span className="ml-auto flex shrink-0 items-baseline gap-1.5 text-right">
                      <span className="text-[11px] tabular-nums text-zinc-100">{fmtNeg(r.actual)}</span>
                      <span className={`text-[10px] tabular-nums ${r.yoyRate == null ? "text-zinc-500" : r.yoyRate >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                        {r.yoyRate == null ? "—" : signedPct(r.yoyRate)}
                      </span>
                    </span>
                  </div>
                  {/* 三层数据条 + 条下刻度线（不显示数字） */}
                  <div className="relative flex-1">
                    <div className="relative h-[20px]">
                      <span className="absolute top-0 h-[20px] w-px bg-zinc-600/70" style={{ left: `${zeroPct}%` }} />
                      <div className="absolute top-0 h-[20px] rounded-sm" style={{ ...barStyle(r.target), background: KPI_COLOR }} />
                      <div className="absolute top-[4px] h-[12px] rounded-sm" style={{ ...barStyle(r.lastYear), background: LASTYEAR_COLOR }} />
                      <div className="absolute top-[7px] h-[6px] rounded-sm" style={{ ...barStyle(r.actual), background: TARGET_COLOR }} />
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
                  {/* KPI-B 右侧达成率 */}
                  <div className="shrink-0 text-right text-[10px] tabular-nums" style={{ width: RATE_W }}>
                    {rate == null ? (
                      <span className="text-zinc-600">—</span>
                    ) : (
                      <span className={rate >= 100 ? "text-emerald-400" : "text-amber-400"}>{fmtNeg(rate)}%</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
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

const RATIO_W = 150;
const AXIS_X = 44;

const RATIO_COL_W = 100;
const LOLLI_AXIS = 16;
const LOLLI_MAX = 42;

/** 单列棒棒糖：轴线 + 短横（长度=比率大小）+ 圆点 + 百分比 */
function Lollipop({ ratio, maxRatio }: { ratio: number | null; maxRatio: number }) {
  const GREEN = "#22c55e";
  const RED = "#ef4444";
  const AX = LOLLI_AXIS;
  if (ratio == null) {
    return <div className="relative h-[22px]"><span className="absolute top-1/2 -translate-y-1/2 text-[10px] text-zinc-600" style={{ left: AX + 4 }}>—</span></div>;
  }
  const len = maxRatio > 0 ? Math.max(2, Math.min(LOLLI_MAX, (Math.abs(ratio) / maxRatio) * LOLLI_MAX)) : 2;
  const pos = ratio >= 0;
  const color = pos ? GREEN : RED;
  return (
    <div className="relative h-[22px]">
      {pos ? (
        <>
          <span className="absolute top-1/2 h-px -translate-y-1/2" style={{ left: AX, width: len, background: color }} />
          <span className="absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full" style={{ left: AX + len - 4, background: color }} />
          <span className="absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-[10px] tabular-nums text-zinc-200" style={{ left: AX + len + 6 }}>
            {fmtNeg(ratio)}%
          </span>
        </>
      ) : (
        <>
          <span className="absolute top-1/2 h-px -translate-y-1/2" style={{ left: AX - len, width: len, background: color }} />
          <span className="absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full" style={{ left: AX - len - 4, background: color }} />
          <span className="absolute top-1/2 right-0 -translate-y-1/2 whitespace-nowrap text-[10px] tabular-nums text-red-400">
            {fmtNeg(ratio)}%
          </span>
        </>
      )}
    </div>
  );
}

/** 3.6 项目同比增减额：双向条 + 零轴，每行两条（流水 / 利润） */
function DeltaBar({ data }: { data: ProjectAccountingPayload }) {
  const ratioMap = new Map(data.projectRatios.labels.map((n, i) => [n, i]));

  const rows = data.flowDeltaByProject.labels
    .map((name, i) => {
      const ri = ratioMap.get(name);
      return {
        name,
        flowDelta: data.flowDeltaByProject.delta[i] ?? 0,
        profitDelta: data.profitDeltaByProject.delta[i] ?? 0,
        profitMargin: ri != null ? data.projectRatios.profitMargin[ri] : null,
        channelFeeRatio: ri != null ? data.projectRatios.channelFeeRatio[ri] : null,
      };
    })
    .sort((a, b) => Math.max(Math.abs(b.flowDelta), Math.abs(b.profitDelta)) - Math.max(Math.abs(a.flowDelta), Math.abs(a.profitDelta)));

  const max = Math.max(...rows.flatMap((r) => [Math.abs(r.flowDelta), Math.abs(r.profitDelta)]), 1);
  // 两列棒棒糖各自的最大比率（决定横线长度归一化）
  const maxChannel = Math.max(...rows.map((r) => Math.abs(r.channelFeeRatio ?? 0)), 1);
  const maxMargin = Math.max(...rows.map((r) => Math.abs(r.profitMargin ?? 0)), 1);
  const toPct = (v: number) => (Math.abs(v) / max) * 50; // 半幅为 50%

  // 颜色区分指标（流水=蓝、利润=琥珀）；左右区分正负
  const FLOW_COLOR = "#589fe7";
  const PROFIT_COLOR = "#f59e0b";

  const Bar2 = ({ v, top, color }: { v: number; top: number; color: string }) => {
    const w = toPct(v);
    const isPos = v >= 0;
    return (
      <div
        className="absolute h-[7px] rounded-sm"
        style={{
          top,
          width: `${w}%`,
          background: color,
          left: isPos ? "50%" : `${50 - w}%`,
        }}
      />
    );
  };

  return (
    <div className="flex h-[410px] flex-col rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-4">
      <div className="mb-1 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-cyan-300">项目同比增减额</h3>
        <div className="flex items-center gap-3 text-[10px] text-zinc-400">
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded-sm" style={{ background: FLOW_COLOR }} />流水增减</span>
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded-sm" style={{ background: PROFIT_COLOR }} />利润增减</span>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-zinc-500">暂无数据</p>
      ) : (
        <>
          {/* 表头：三列 */}
          <div className="mb-1 flex shrink-0 items-center gap-2 text-[10px] text-zinc-500">
            <div style={{ width: NAME_W }} className="shrink-0" />
            <div className="shrink-0 text-center" style={{ width: RATIO_COL_W }}>渠道费比例</div>
            <div className="shrink-0 text-center" style={{ width: RATIO_COL_W }}>利润率</div>
            <div className="flex-1 text-center">流水 / 利润增减额</div>
            <div style={{ width: 64 }} className="shrink-0" />
          </div>

          <div className={`min-h-0 flex-1 ${LIST_SCROLL}`}>
            {rows.map((r) => (
              <div key={r.name} className="flex items-center gap-2 py-[3px]">
                <div className="shrink-0 truncate text-[12px] text-zinc-200" style={{ width: NAME_W }}>
                  {r.name}
                </div>

                {/* 第 1 列：渠道费比例 */}
                <div className="relative shrink-0" style={{ width: RATIO_COL_W }}>
                  <div className="absolute inset-y-0 w-px bg-zinc-600/70" style={{ left: LOLLI_AXIS }} />
                  <Lollipop ratio={r.channelFeeRatio} maxRatio={maxChannel} />
                </div>

                {/* 第 2 列：利润率 */}
                <div className="relative shrink-0" style={{ width: RATIO_COL_W }}>
                  <div className="absolute inset-y-0 w-px bg-zinc-600/70" style={{ left: LOLLI_AXIS }} />
                  <Lollipop ratio={r.profitMargin} maxRatio={maxMargin} />
                </div>

                {/* 第 3 列：增减额双向条 */}
                <div className="relative h-[22px] flex-1">
                  <div className="absolute inset-y-0 left-1/2 w-px bg-zinc-600/80" />
                  <Bar2 v={r.flowDelta} top={2} color={FLOW_COLOR} />
                  <Bar2 v={r.profitDelta} top={12} color={PROFIT_COLOR} />
                </div>

                <div className="shrink-0 text-right text-[10px] leading-tight tabular-nums" style={{ width: 64 }}>
                  <p className={r.flowDelta >= 0 ? "text-emerald-400" : "text-red-400"}>
                    {signed(r.flowDelta)}
                  </p>
                  <p className={r.profitDelta >= 0 ? "text-emerald-400" : "text-red-400"}>
                    {signed(r.profitDelta)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function MonthlyTrendChart({ data }: { data: ProjectAccountingPayload }) {
  const series = data.monthlyTrend.series.slice(0, 8);
  const chartData = data.monthlyTrend.labels.map((label, i) => {
    const row: Record<string, number | string> = { name: label };
    series.forEach((s) => {
      row[s.name] = s.data[i] ?? 0;
    });
    return row;
  });
  return (
    <ChartPanel title="项目月度流水趋势" height="h-[380px]">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <XAxis dataKey="name" tick={{ fill: "#a1a1aa", fontSize: 11 }} />
          <YAxis tick={{ fill: "#a1a1aa", fontSize: 11 }} tickFormatter={(v: number) => formatDecimal1(v)} />
          <Tooltip formatter={(v: number) => formatDecimal1(v)} />
          <Legend />
          {series.map((s, i) => (
            <Line key={s.name} type="monotone" dataKey={s.name} stroke={categoryColor(i % 2 === 0 ? "端游" : "手游")} dot={false} strokeWidth={1.5} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </ChartPanel>
  );
}

/** 3.4 项目利润：与 3.3 同版式，三层条（底→顶：上年全年 / 上年同期 / 本年实际） */
function ProfitTargetChart({ data }: { data: ProjectAccountingPayload }) {
  const rows = data.profitAchievement.labels
    .map((name, i) => {
      const actual = data.profitAchievement.actual[i] ?? 0;
      const lastPeriod = data.profitAchievement.lastYearPeriod[i] ?? 0;
      const lastFull = data.profitAchievement.lastYearFull[i] ?? 0;
      const yoyRate = lastPeriod !== 0 ? ((actual - lastPeriod) / Math.abs(lastPeriod)) * 100 : null;
      return { name, actual, lastPeriod, lastFull, yoyRate };
    })
    .sort((a, b) => b.actual - a.actual);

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
    <div className="flex h-[410px] flex-col rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-4">
      <div className="mb-1 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-cyan-300">项目利润</h3>
        <div className="flex items-center gap-3 text-[10px] text-zinc-400">
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded-sm" style={{ background: KPI_COLOR }} />上年全年</span>
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded-sm" style={{ background: LASTYEAR_COLOR }} />上年同期</span>
          <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded-sm" style={{ background: TARGET_COLOR }} />本年实际</span>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-zinc-500">暂无数据</p>
      ) : (
        <>
          {/* 顶部刻度（唯一显示数字处） */}
          <div className="mb-1 flex shrink-0 items-center gap-2">
            <div style={{ width: NAME_W + META_W + 8 }} className="shrink-0" />
            <div className="relative h-4 flex-1">
              {axisValues.map((t) => (
                <span key={t} className="absolute -translate-x-1/2 text-[10px] text-zinc-500" style={{ left: `${toPct(t)}%` }}>
                  {fmtAxis(t)}
                </span>
              ))}
            </div>
            <div style={{ width: RATE_W }} className="shrink-0" />
          </div>

          <div className={`min-h-0 flex-1 ${LIST_SCROLL}`}>
            {rows.map((r) => {
              const actualPct = toPct(r.actual);
              return (
                <div key={r.name} className="group relative flex items-center gap-2 py-[3px]">
                  {/* 左侧一行：项目名 + 本年利润 + 同比（右对齐，紧贴数据条左侧） */}
                  <div className="flex shrink-0 items-baseline" style={{ width: NAME_W + META_W }}>
                    {/* 项目名保持原位（左） */}
                    <span className="min-w-0 truncate text-[12px] text-zinc-200">{r.name}</span>
                    {/* 数值右对齐、紧贴数据条 */}
                    <span className="ml-auto flex shrink-0 items-baseline gap-1.5 text-right">
                      <span className="text-[11px] tabular-nums text-zinc-100">{fmtNeg(r.actual)}</span>
                      <span className={`text-[10px] tabular-nums ${r.yoyRate == null ? "text-zinc-500" : r.yoyRate >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                        {r.yoyRate == null ? "—" : signedPct(r.yoyRate)}
                      </span>
                    </span>
                  </div>
                  <div className="relative flex-1">
                    <div className="relative h-[20px]">
                      <span className="absolute top-0 h-[20px] w-px bg-zinc-600/70" style={{ left: `${zeroPct}%` }} />
                      <div className="absolute top-0 h-[20px] rounded-sm" style={{ ...barStyle(r.lastFull), background: KPI_COLOR }} />
                      <div className="absolute top-[4px] h-[12px] rounded-sm" style={{ ...barStyle(r.lastPeriod), background: LASTYEAR_COLOR }} />
                      <div className="absolute top-[7px] h-[6px] rounded-sm" style={{ ...barStyle(r.actual), background: TARGET_COLOR }} />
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
                  <div className="shrink-0 text-right text-[10px] tabular-nums" style={{ width: RATE_W }}>
                    <span className="text-zinc-400">{fmtNeg(r.lastPeriod)}</span>
                  </div>
                </div>
              );
            })}
          </div>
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
    <div className="flex min-h-[calc(100vh-200px)] w-full items-center">
      <div className="w-full space-y-6">
        {/* 三列布局：
            左列 3.3 / 3.4 ｜ 中列 3.1 / 3.2 ｜ 右列 3.6 / 3.7 */}
        <div className="mt-6 grid gap-4 lg:grid-cols-3">
          <div className="space-y-4">
            <ProjectTargetChart data={data} />
            <ProfitTargetChart data={data} />
          </div>
          <div className="flex h-full flex-col items-center justify-center gap-4">
            <div className="mx-auto w-full max-w-[320px]">
              <OverseasRatioCard data={data} />
            </div>
            <CardRow data={data} />
          </div>
          <div className="space-y-4">
            <DeltaBar data={data} />
            <FlowProfitScatter data={data} onSelectProject={onSelectProject} />
          </div>
        </div>
      </div>
    </div>
  );
}
