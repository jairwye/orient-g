import type { ReactNode } from "react";
import { BUSINESS_PANEL } from "../../lib/business_chart_colors";
import { OG_FLUID_LAYOUT } from "../../lib/fluid_type";

/**
 * 统一的图表卡片外壳：对齐旧版经营数据页（zinc 边框 + 半透明底 + zinc 标题）。
 * 默认高度接 --og-chart-min-h（可缩有下限）；防字叠：min-w-0 / overflow-hidden / truncate。
 */
export function ModulePanel({
  title,
  height = OG_FLUID_LAYOUT.chartMinH,
  right,
  children,
}: {
  title: string;
  height?: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`flex min-w-0 flex-col overflow-hidden ${BUSINESS_PANEL.cardPad} ${height}`}>
      <div className="mb-[var(--og-space-3)] flex min-w-0 shrink-0 items-center justify-between gap-[var(--og-space-2)]">
        <h3 className={`min-w-0 truncate ${BUSINESS_PANEL.title}`}>{title}</h3>
        {right ? <div className="min-w-0 shrink-0">{right}</div> : null}
      </div>
      <div className="min-h-0 min-w-0 flex-1">{children}</div>
    </div>
  );
}
