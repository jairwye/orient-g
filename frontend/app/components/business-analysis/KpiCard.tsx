import { TrendingDown, TrendingUp } from "lucide-react";
import type { KpiCardItem } from "./types";

function fmtNum(v: number): string {
  return v.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function fmtPct(v: number | null | undefined): string {
  if (v == null) return "—";
  return `${Number(v).toFixed(1)}%`;
}

type SubItem = { value: string; label: string; tone?: "pos" | "neg"; arrow?: boolean };

/** 右侧次要指标：按卡片可用字段组装 */
function buildSubItems(card: KpiCardItem): SubItem[] {
  const items: SubItem[] = [];
  const { lastYear, yoy, yoyRate, kpi, kpiRate, overseas, overseasRatio, financing, financingRatio } = card;

  if (lastYear != null) items.push({ value: fmtNum(lastYear), label: "上年同期" });
  if (yoy != null) {
    items.push({
      value: `${yoy > 0 ? "+" : yoy < 0 ? "−" : ""}${fmtNum(Math.abs(yoy))}`,
      label: "同比增减",
      tone: yoy >= 0 ? "pos" : "neg",
      arrow: true,
    });
  }
  if (yoyRate != null) {
    items.push({
      value: `${yoyRate > 0 ? "+" : yoyRate < 0 ? "−" : ""}${Math.abs(yoyRate).toFixed(1)}%`,
      label: "同比增减率",
      tone: yoyRate >= 0 ? "pos" : "neg",
      arrow: true,
    });
  }
  if (kpi != null) items.push({ value: fmtNum(kpi), label: "KPI 目标" });
  if (kpiRate != null) items.push({ value: fmtPct(kpiRate), label: "KPI 达成率" });
  if (overseas != null) items.push({ value: fmtNum(overseas), label: "海外" });
  if (overseasRatio != null) items.push({ value: fmtPct(overseasRatio), label: "海外占比" });
  if (financing != null) items.push({ value: fmtNum(financing), label: "融资" });
  if (financingRatio != null) items.push({ value: fmtPct(financingRatio), label: "融资占比" });

  // 利润卡最多 3 项；流水卡（含 KPI 目标+达成率）和资金卡允许 4 项
  return items.slice(0, card.key === "profit" ? 3 : 4);
}

function toneClass(tone?: SubItem["tone"]): string {
  if (tone === "pos") return "text-emerald-500";
  if (tone === "neg") return "text-red-500";
  return "text-zinc-100";
}

export function KpiCard({ card }: { card: KpiCardItem }) {
  const subItems = buildSubItems(card);

  return (
    <div className="relative flex h-full min-h-[170px] items-center gap-3 overflow-hidden rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-5">
      {/* 左侧：主数值 + 主标签；与右侧按 3:2 分配宽度 */}
      <div className="flex min-w-0 flex-[3] flex-col items-center justify-center text-center">
        <p className="truncate text-3xl font-bold tabular-nums leading-none tracking-tight text-zinc-100">
          {fmtNum(card.value)}
        </p>
        <p className="mt-2 text-sm font-bold text-cyan-300">{card.title}</p>
      </div>

      {subItems.length > 0 && <div className="h-24 w-px shrink-0 bg-zinc-700/60" />}

      {/* 右侧：次要指标（同比项带涨跌箭头） */}
      {subItems.length > 0 && (
        <div className="flex min-w-0 flex-[2] flex-col justify-center gap-2">
          {subItems.map((it) => (
            <div key={it.label} className="leading-tight">
              <p className={`flex items-center gap-1 text-[13px] font-semibold tabular-nums ${toneClass(it.tone)}`}>
                {it.arrow && it.tone === "pos" && <TrendingUp className="h-3 w-3" />}
                {it.arrow && it.tone === "neg" && <TrendingDown className="h-3 w-3" />}
                {it.value}
              </p>
              <p className="text-[11px] text-zinc-500">{it.label}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
