"use client";

import { useId, useMemo } from "react";
import {
  Area,
  Bar,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { BUSINESS_CHART_COLORS } from "../../lib/business_chart_colors";
import { formatDecimal1 } from "../../competitor/lib/format";
import { ModulePanel } from "./ModulePanel";
import type { MonthlySeries } from "./types";

function YoyTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { name: string; value?: number | null; dataKey: string }[];
  label?: string;
}) {
  if (!active || !payload?.length || label == null) return null;
  const items = payload
    .filter(
      (entry): entry is { name: string; value: number; dataKey: string } =>
        entry.dataKey !== "本年_面积" && entry.value != null
    )
    .map((entry) => ({
      ...entry,
      displayName: entry.dataKey === "本年_线" ? "本年" : entry.name,
    }));
  return (
    <div className="rounded-md border border-zinc-600 bg-zinc-900 px-3 py-2 shadow-lg">
      <p className="mb-1.5 text-xs font-medium text-zinc-400">{label}</p>
      <ul className="space-y-0.5 text-sm tabular-nums text-zinc-100">
        {items.map((entry) => (
          <li key={entry.dataKey}>
            {entry.displayName}: {formatDecimal1(entry.value)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MonthlyYoyChart({ title, data }: { title: string; data: MonthlySeries }) {
  const gradientId = useId().replace(/:/g, "");
  const chartData = useMemo(
    () =>
      data.labels.map((name, i) => ({
        name,
        上年: data.previousYear[i] ?? 0,
        本年_线: data.currentYear[i] ?? null,
        本年_面积: data.currentYear[i] ?? null,
      })),
    [data]
  );

  return (
    <ModulePanel title={title} height="h-[220px]">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="1" x2="0" y2="0">
              <stop offset="0%" stopColor="#a1a1aa" stopOpacity="0.25" />
              <stop offset="100%" stopColor="#d4d4d8" stopOpacity="0.95" />
            </linearGradient>
          </defs>
          <XAxis
            dataKey="name"
            tick={{ fill: "#a1a1aa", fontSize: 12 }}
            axisLine={{ stroke: "#3f3f46" }}
            tickLine={false}
          />
          <YAxis
            width={64}
            tick={{ fill: "#a1a1aa", fontSize: 12 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v: number) => formatDecimal1(v)}
            tickMargin={0}
          />
          <Tooltip content={<YoyTooltip />} cursor={{ fill: "rgba(39,39,42,0.35)" }} />
          <Legend verticalAlign="top" align="right" wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="上年" fill={`url(#${gradientId})`} radius={[4, 4, 0, 0]} barSize={34} />
          <Area
            type="monotone"
            dataKey="本年_面积"
            fill={BUSINESS_CHART_COLORS.current}
            fillOpacity={0.18}
            stroke="transparent"
            legendType="none"
          />
          <Line
            type="monotone"
            dataKey="本年_线"
            name="本年"
            connectNulls={false}
            stroke={BUSINESS_CHART_COLORS.current}
            strokeWidth={2.5}
            dot={{ fill: BUSINESS_CHART_COLORS.current, r: 3 }}
            activeDot={{ r: 5 }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </ModulePanel>
  );
}
