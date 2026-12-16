"use client";

import { X } from "lucide-react";
import { OgScrollArea } from "../components/OgCustomScrollbar";
import { BUSINESS_CHART_COLORS, CHART_POSITIVE_CLASS } from "../lib/business_chart_colors";
import { MarkdownBubble } from "./MarkdownBubble";
import { normalizeWorkReportAssistantMarkdown } from "./workReportStructure";

/** 部门周报过滤前后对照（侧栏并排）。 */
export default function WorkReportBeforeAfterModal({
  title = "过滤前后对照",
  beforeBodyMd,
  afterBodyMd,
  removedItems = [],
  message,
  onClose,
  onAdopt,
  busy = false,
}: {
  title?: string;
  beforeBodyMd: string;
  afterBodyMd: string;
  removedItems?: string[];
  message?: string;
  onClose: () => void;
  onAdopt?: () => void;
  busy?: boolean;
}) {
  const before = normalizeWorkReportAssistantMarkdown(beforeBodyMd || "").trim();
  const after = normalizeWorkReportAssistantMarkdown(afterBodyMd || "").trim();
  const removed = (removedItems || []).filter(Boolean);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="work-report-before-after-title"
      data-testid="work-report-before-after-modal"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-[0_30px_90px_rgba(0,0,0,0.6)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800/80 px-4 py-3">
          <div className="min-w-0">
            <h2
              id="work-report-before-after-title"
              className="truncate text-sm font-medium text-zinc-100"
            >
              {title}
            </h2>
            {message ? (
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">{message}</p>
            ) : null}
            {removed.length ? (
              <p className="mt-1.5 text-[11px] text-zinc-500">
                下沉 {removed.length} 条：
                {removed
                  .slice(0, 4)
                  .map((x) => x.slice(0, 28))
                  .join(" · ")}
                {removed.length > 4 ? "…" : ""}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-zinc-800 p-1.5 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 overflow-hidden md:grid-cols-2">
          <OgScrollArea
            className="min-h-0 border-b border-zinc-800/80 md:border-b-0 md:border-r"
            contentClassName="p-4"
            overflow="y"
            as="section"
          >
            <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-zinc-500">
              过滤前
            </div>
            <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 px-3 py-2 text-sm text-zinc-300">
              <MarkdownBubble text={before || "（空）"} />
            </div>
          </OgScrollArea>
          <OgScrollArea className="min-h-0" contentClassName="p-4" overflow="y" as="section">
            <div
              className="mb-2 text-[11px] font-medium uppercase tracking-wide"
              style={{ color: BUSINESS_CHART_COLORS.actual }}
            >
              过滤后
            </div>
            <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 px-3 py-2 text-sm text-zinc-300">
              <MarkdownBubble text={after || "（空）"} />
            </div>
          </OgScrollArea>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-800/80 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-zinc-800 px-3 py-1.5 text-xs text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
          >
            关闭
          </button>
          {onAdopt ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => onAdopt()}
              className={`rounded-md border px-3 py-1.5 text-xs disabled:opacity-50 ${CHART_POSITIVE_CLASS.chipActive}`}
              data-testid="work-report-before-after-adopt"
            >
              采用过滤稿
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
