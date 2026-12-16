"use client";

import { useMemo } from "react";
import {
  buildVerticalScaleEntries,
  buildVerticalScaleEntriesFromCompanies,
  type VerticalCompanyNav,
} from "../lib/vertical_navigation";
import type { VerticalReportSnapshot } from "../lib/vertical_types";
import type { CompetitorReportSnapshot } from "../lib/types";

type Props = {
  report?: VerticalReportSnapshot | null;
  navCompanies?: VerticalCompanyNav[];
  competitorSnapshot?: CompetitorReportSnapshot;
  activeSnapId: string;
  onNavigate: (id: string) => void;
};

/** 纵向对比页顶刻度：圆点 + 公司名（蓝本展示名） */
export function VerticalProgressScale({
  report,
  navCompanies,
  competitorSnapshot,
  activeSnapId,
  onNavigate,
}: Props) {
  const entries = useMemo(() => {
    if (report) return buildVerticalScaleEntries(report, competitorSnapshot);
    if (navCompanies?.length) return buildVerticalScaleEntriesFromCompanies(navCompanies);
    return [];
  }, [report, navCompanies, competitorSnapshot]);

  return (
    <nav
      className="hidden w-[min(72vw,640px)] shrink-0 sm:block"
      aria-label="公司导航"
      data-active-snap={activeSnapId}
    >
      <div className="ml-auto flex items-start justify-end gap-0.5 md:gap-1">
        {entries.map((entry) => {
          const isActive = activeSnapId === entry.snapId;
          return (
            <button
              key={entry.snapId}
              type="button"
              data-testid={`snap-dot-${entry.snapId}`}
              data-active={isActive ? "true" : "false"}
              aria-label={entry.fullLabel}
              aria-current={isActive ? "true" : undefined}
              onClick={() => onNavigate(entry.snapId)}
              className="group/dot flex min-w-0 flex-1 flex-col items-center gap-1.5 px-0.5 py-1"
            >
              <span
                className={
                  "block shrink-0 rounded-full transition-colors duration-200 " +
                  (isActive
                    ? "h-[var(--og-scale-active-size)] w-[var(--og-scale-active-size)] bg-blue-600 shadow-[0_0_10px_rgba(37,99,235,0.5)]"
                    : "h-2 w-2 border border-[color:var(--og-scale-dot-border)] bg-[color:var(--og-scale-dot-bg)] group-hover/dot:border-[color:var(--og-scale-dot-border-hover)] group-hover/dot:bg-[color:var(--og-scale-dot-bg-hover)]")
                }
              />
              <span
                className={
                  "w-full text-center text-[10px] leading-tight sm:text-[11px] " +
                  (isActive
                    ? "font-medium text-[color:var(--og-scale-label-active)]"
                    : "text-[color:var(--og-scale-label-idle)] group-hover/dot:text-[color:var(--og-scale-label-hover)]")
                }
              >
                {entry.fullLabel}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
