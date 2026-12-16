"use client";

import { useState } from "react";
import { KpiCard } from "./business-analysis/KpiCard";
import { MonthlyYoyChart } from "./business-analysis/MonthlyYoyChart";
import { useOverview, useProfitDrivers } from "./business-analysis/useBusinessAnalysis";
import { SubjectSankeyChart } from "./business-analysis/SubjectSankeyChart";
import { ProfitTreemap } from "./business-analysis/ProfitTreemap";
import { ProfitDriversReveal } from "./business-analysis/ProfitDriversReveal";
import { ProjectAccountingModule } from "./business-analysis/ProjectAccountingModule";
import { ProjectDetailModule } from "./business-analysis/ProjectDetailModule";
import type { KpiCardItem, MonthlySeries, OverviewPayload } from "./business-analysis/types";
import { BUSINESS_PANEL } from "../lib/business_chart_colors";
import { OG_FLUID_LAYOUT, OG_FLUID_SPACE, OG_FLUID_TEXT } from "../lib/fluid_type";
import { BusinessTabHeader } from "./BusinessTabHeader";

const MODULES = [
  { key: "overview", label: "经营总览" },
  { key: "profit-drivers", label: "利润驱动因素" },
  { key: "project-accounting", label: "项目总览" },
  { key: "project-detail", label: "项目核算" },
] as const;

type ModuleKey = (typeof MODULES)[number]["key"];

type OverviewBlockDef = {
  cardKey: string;
  /** 月度序列字段；资金块用经营现金流（API 无资金余额月度） */
  seriesKey: keyof Pick<
    OverviewPayload,
    "monthlyFlow" | "monthlyProfit" | "monthlyOperatingCashflow"
  >;
  /** 实现注释用：趋势图数据源说明 */
  seriesNote?: string;
  /** 覆盖右侧图例 / tooltip 系列名（缺省沿用 MonthlyYoyChart 的「本年」「上年」） */
  currentLabel?: string;
  previousLabel?: string;
  /** 右图画本年平均虚线（仅流水块） */
  showAverage?: boolean;
};

/**
 * 经营总览三块：流水 / 利润 / 资金。
 * 资金卡主指标来自 funds；趋势图用 monthlyOperatingCashflow（经营现金流月度，非资金余额序列）。
 */
const OVERVIEW_BLOCKS: OverviewBlockDef[] = [
  { cardKey: "flow", seriesKey: "monthlyFlow", showAverage: true },
  { cardKey: "profit", seriesKey: "monthlyProfit" },
  {
    cardKey: "funds",
    seriesKey: "monthlyOperatingCashflow",
    seriesNote: "趋势图数据源=monthlyOperatingCashflow（经营现金流）；主指标=资金卡余额",
    currentLabel: "本年现金流",
    previousLabel: "上年现金流",
  },
];

function OverviewBlock({
  card,
  series,
  seriesNote,
  currentLabel,
  previousLabel,
  showAverage,
}: {
  card: KpiCardItem;
  series: MonthlySeries;
  seriesNote?: string;
  currentLabel?: string;
  previousLabel?: string;
  showAverage?: boolean;
}) {
  return (
    <section
      className={`${BUSINESS_PANEL.cardPad} ${OG_FLUID_LAYOUT.overviewBlock}`}
      aria-label={card.title}
      data-series-note={seriesNote || undefined}
    >
      {/* 左栏：h-full 跟行高拉伸；min-w-0 防主数挤出；与右图底对齐 */}
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        <KpiCard card={card} />
      </div>
      {/* 右图：h-full 跟左栏同高；顶齐标题，禁止垂直居中；竖隔线近全高、上下渐消 */}
      <div className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden pl-[var(--og-space-4)]">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 w-px bg-gradient-to-b from-transparent via-zinc-800 to-transparent"
        />
        {/* 资金块：图为经营现金流月度，非资金余额时间序列 */}
        <MonthlyYoyChart
          data={series}
          alignTop
          currentLabel={currentLabel}
          previousLabel={previousLabel}
          showAverage={showAverage}
        />
      </div>
    </section>
  );
}

function OverviewModule({ data, loading }: { data: OverviewPayload | null; loading: boolean }) {
  if (loading) {
    return <p className={`${OG_FLUID_TEXT.body} text-zinc-500`}>加载中…</p>;
  }
  if (!data) {
    return (
      <p className={`${OG_FLUID_TEXT.body} text-zinc-500`}>
        暂无数据，请确认数据源文件已就绪。
      </p>
    );
  }

  const cardByKey = new Map(data.cards.map((c) => [c.key, c]));

  return (
    /* 结构冻结：上→下三块（流水/利润/资金）；块内左指标右趋势融合；高度由外层 pageShell 锁 */
    <div className={OG_FLUID_LAYOUT.overviewStack}>
      {OVERVIEW_BLOCKS.map((block) => {
        const card = cardByKey.get(block.cardKey);
        if (!card) return null;
        return (
          <OverviewBlock
            key={block.cardKey}
            card={card}
            series={data[block.seriesKey]}
            seriesNote={block.seriesNote}
            currentLabel={block.currentLabel}
            previousLabel={block.previousLabel}
            showAverage={block.showAverage}
          />
        );
      })}
    </div>
  );
}

function ProfitDriversModule() {
  const { data, loading } = useProfitDrivers();

  if (loading) {
    return <p className={`${OG_FLUID_TEXT.body} text-zinc-500`}>加载中…</p>;
  }
  if (!data) {
    return <p className={`${OG_FLUID_TEXT.body} text-zinc-500`}>暂无数据。</p>;
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 w-full flex-col">
      <ProfitDriversReveal
        top={<ProfitTreemap data={data.treemap} embedded />}
        bottom={<SubjectSankeyChart items={data.waterfall.items} embedded />}
      />
    </div>
  );
}

export default function BusinessDashboard() {
  const [active, setActive] = useState<ModuleKey>("overview");
  // 3.7 散点点击项目后，切换到「项目核算表」并选中该项目
  const [detailProject, setDetailProject] = useState<string | null>(null);
  const { data: overviewData, loading: overviewLoading } = useOverview();

  return (
    <div className={`min-w-0 ${OG_FLUID_SPACE.mainPad}`}>
      <BusinessTabHeader
        title="经营数据"
        tabs={MODULES}
        active={active}
        onChange={setActive}
        ariaLabel="经营数据模块"
      />

      <div className={OG_FLUID_LAYOUT.pageShell} data-og-page-shell>
        {active === "overview" && <OverviewModule data={overviewData} loading={overviewLoading} />}
        {active === "profit-drivers" && <ProfitDriversModule />}
        {active === "project-accounting" && (
          <ProjectAccountingModule
            onSelectProject={(name) => {
              setDetailProject(name);
              setActive("project-detail");
            }}
          />
        )}
        {active === "project-detail" && (
          <ProjectDetailModule selectedProject={detailProject} onSelectProject={setDetailProject} />
        )}
      </div>
    </div>
  );
}