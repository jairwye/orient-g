"use client";

import { Fragment, useState } from "react";
import { KpiCard } from "./business-analysis/KpiCard";
import { MonthlyYoyChart } from "./business-analysis/MonthlyYoyChart";
import { useOverview, useProfitDrivers } from "./business-analysis/useBusinessAnalysis";
import { WaterfallChart } from "./business-analysis/WaterfallChart";
import { ProfitTreemap } from "./business-analysis/ProfitTreemap";
import { ProjectAccountingModule } from "./business-analysis/ProjectAccountingModule";
import { ProjectDetailModule } from "./business-analysis/ProjectDetailModule";

const MODULES = [
  { key: "overview", label: "经营总览" },
  { key: "profit-drivers", label: "利润驱动因素" },
  { key: "project-accounting", label: "项目核算" },
  { key: "project-detail", label: "项目核算表" },
] as const;

type ModuleKey = (typeof MODULES)[number]["key"];

function OverviewModule() {
  const { data, loading } = useOverview();

  if (loading) {
    return <p className="text-sm text-zinc-500">加载中…</p>;
  }
  if (!data) {
    return <p className="text-sm text-zinc-500">暂无数据，请确认数据源文件已就绪。</p>;
  }

  return (
    /* 6 张图作为整体，在可视区域内水平+垂直居中；真正的三行网格 */
    <div className="flex min-h-[calc(100vh-200px)] w-full items-center justify-center">
      <div className="mx-auto grid w-full max-w-[1560px] gap-x-[60px] gap-y-12 xl:grid-cols-[360px_1fr]">
        {data.cards.map((card, i) => (
          <Fragment key={card.key}>
            <KpiCard card={card} />
            {i === 0 && <MonthlyYoyChart title="流水（本年趋势与上年）" data={data.monthlyFlow} />}
            {i === 1 && <MonthlyYoyChart title="利润（本年趋势与上年）" data={data.monthlyProfit} />}
            {i === 2 && <MonthlyYoyChart title="经营现金流（本年趋势与上年）" data={data.monthlyOperatingCashflow} />}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function ProfitDriversModule() {
  const { data, loading } = useProfitDrivers();

  if (loading) {
    return <p className="text-sm text-zinc-500">加载中…</p>;
  }
  if (!data) {
    return <p className="text-sm text-zinc-500">暂无数据。</p>;
  }

  return (
    <div className="space-y-4">
      <ProfitTreemap data={data.treemap} />
      <WaterfallChart items={data.waterfall.items} />
    </div>
  );
}

function PlaceholderModule({ label }: { label: string }) {
  return (
    <div className="flex min-h-[320px] items-center justify-center rounded-lg border border-dashed border-zinc-800 bg-zinc-900/30 text-sm text-zinc-500">
      「{label}」开发中，后续版本上线
    </div>
  );
}

export default function BusinessDashboard() {
  const [active, setActive] = useState<ModuleKey>("overview");
  // 3.7 散点点击项目后，切换到「项目核算表」并选中该项目
  const [detailProject, setDetailProject] = useState<string | null>(null);
  const { data: overviewData } = useOverview();
  const reportDate = overviewData?.period?.reportDate;

  return (
    <div className="p-6 md:p-8">
      {/* 标题 + 报告日期 + 页签 同一行 */}
      <div className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-3">
        <h1 className="flex flex-wrap items-baseline gap-x-3 text-2xl font-semibold tracking-tight text-zinc-100">
          经营数据
          {reportDate && (
            <span className="text-sm font-normal text-zinc-500">报告日期 {reportDate}（单位：万元）</span>
          )}
        </h1>

        <div className="flex flex-wrap gap-2">
          {MODULES.map((m) => (
            <button
              key={m.key}
              onClick={() => setActive(m.key)}
              className={
                "rounded-md border px-4 py-2 text-sm font-medium transition-colors " +
                (active === m.key
                  ? "border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] text-zinc-100"
                  : "border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:text-zinc-200")
              }
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {active === "overview" && <OverviewModule />}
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
  );
}
