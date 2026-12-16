"use client";

import type { ReactNode } from "react";
import { AGENT_CHART_ACCENT_CLASS } from "../lib/business_chart_colors";

/**
 * Shared top chrome for Agent / 汇报助理 views.
 * Full-bleed within the rounded main panel (not max-w-3xl); matches AGENT_CHART_ACCENT_CLASS.
 * Single-row, fixed title-block metrics so both views share the same bar height.
 */
export default function AiPanelHeaderBar({
  icon,
  title,
  description,
  trailing,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  /** Right-side controls (mode switcher, refresh, …); place ml-auto on the node itself if needed. */
  trailing?: ReactNode;
}) {
  const accent = AGENT_CHART_ACCENT_CLASS;
  return (
    <div className={`shrink-0 py-3 pl-4 pr-[var(--og-settings-fab-reserve)] md:pl-5 ${accent.headerBar}`}>
      <div className="flex min-h-8 items-center gap-2 text-sm leading-5 text-zinc-300">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center [&>svg]:h-4 [&>svg]:w-4">
            {icon}
          </span>
          <span className={`shrink-0 leading-5 ${accent.headerTitle}`}>{title}</span>
          {description ? (
            <span className={`min-w-0 truncate leading-5 ${accent.headerDesc}`}>{description}</span>
          ) : null}
        </div>
        {trailing ? (
          <div className="flex shrink-0 items-center self-center">{trailing}</div>
        ) : null}
      </div>
    </div>
  );
}
