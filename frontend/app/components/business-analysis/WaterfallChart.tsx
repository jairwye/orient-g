"use client";

import { useMemo } from "react";
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  buildWaterfall,
  WF_DECREASE,
  WF_INCREASE,
  WF_LAST_YEAR,
  type WaterfallItem,
  type WaterfallBar,
} from "./waterfall";
import { formatDecimal1 } from "./format";
import { ModulePanel } from "./ModulePanel";
import { BUSINESS_PANEL } from "../../lib/business_chart_colors";

/** 按数据源原值显示：负数用「−」，正数不加 + */
function plainValue(v: number): string {
  const s = formatDecimal1(v);
  return s.startsWith("-") ? `−${s.slice(1)}` : s;
}

/** 括号内的占比：不再强制加正负号 */
function plainPct(p: number | null | undefined): string {
  return p == null ? "" : `（${p}%）`;
}

function WaterfallLegend() {
  const items = [
    { color: WF_INCREASE, label: "增加" },
    { color: WF_DECREASE, label: "减少" },
    { color: WF_LAST_YEAR, label: "上年同期" },
  ];
  return (
    <div className="flex items-center gap-3 text-[11px] text-zinc-400">
      {items.map((it) => (
        <span key={it.label} className="flex items-center gap-1">
          <i className="inline-block h-2 w-3 rounded-sm" style={{ background: it.color }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

function WaterfallTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { payload: WaterfallBar }[];
  label?: string;
}) {
  if (!active || !payload?.length || label == null) return null;
  const d = payload[0].payload;
  return (
    <div className="rounded-md border border-zinc-600 bg-zinc-900 px-3 py-2 shadow-lg">
      <p className="mb-1.5 text-xs font-medium text-zinc-400">{label}</p>
      <p className="text-sm tabular-nums text-zinc-100">
        本年: {plainValue(d.displayValue)}{plainPct(d.pct)}
      </p>
      {d.lastYear != null && (
        <p className="text-sm tabular-nums text-zinc-500">
          上年同期: {plainValue(d.displayLastYear)}{plainPct(d.pctLastYear)}
        </p>
      )}
    </div>
  );
}

export function WaterfallChart({
  items,
  embedded = false,
}: {
  items: WaterfallItem[];
  /** 叠层揭示内嵌：无 ModulePanel 外壳，撑满父级 */
  embedded?: boolean;
}) {
  const data = useMemo(() => buildWaterfall(items), [items]);

  const chart = (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <XAxis
          dataKey="name"
          tick={{ fill: "#a1a1aa", fontSize: 12 }}
          axisLine={{ stroke: "#3f3f46" }}
          tickLine={false}
        />
        <YAxis
          width={64}
          domain={["auto", "auto"]}
          tick={{ fill: "#a1a1aa", fontSize: 12 }}
          axisLine={false}
          tickLine={false}
          tickFormatter={(v: number) => formatDecimal1(v)}
        />
        <Tooltip content={<WaterfallTooltip />} cursor={{ fill: "rgba(39,39,42,0.35)" }} />
        <Bar dataKey="base" stackId="cur" fill="#000000" fillOpacity={0} />
        <Bar dataKey="delta" stackId="cur" name="本年" radius={[3, 3, 0, 0]} barSize={18}>
          {data.map((d, i) => (
            <Cell key={`cur-${i}`} fill={d.fill} />
          ))}
        </Bar>
        <Bar dataKey="baseLastYear" stackId="prev" fill="#000000" fillOpacity={0} />
        <Bar dataKey="deltaLastYear" stackId="prev" name="上年同期" radius={[3, 3, 0, 0]} barSize={18}>
          {data.map((d, i) => (
            <Cell key={`prev-${i}`} fill={d.fillLastYear} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );

  if (embedded) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <div className="mb-[var(--og-space-3)] flex min-w-0 shrink-0 items-center justify-between gap-[var(--og-space-2)]">
          <h3 className={`min-w-0 truncate ${BUSINESS_PANEL.title}`}>利润驱动-按科目</h3>
          <WaterfallLegend />
        </div>
        <div className="relative h-full min-h-0 min-w-0 flex-1">
          <div className="absolute inset-0">{chart}</div>
        </div>
      </div>
    );
  }

  return (
    <ModulePanel title="利润驱动-按科目" height="h-[320px]" right={<WaterfallLegend />}>
      {chart}
    </ModulePanel>
  );
}
