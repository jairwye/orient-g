"use client";

import { useState, type KeyboardEvent, type MouseEvent } from "react";
import { AlertTriangle, ExternalLink, Eye, FileText, RefreshCw, X } from "lucide-react";
import { BUSINESS_CHART_COLORS, CHART_POSITIVE_CLASS } from "../lib/business_chart_colors";
import {
  workReportKindLabel,
  workReportKnowledgeHref,
  workReportStatusLabel,
  type WorkReportPublicCard,
} from "./workReportPublicCard";

function statusToneClass(status?: string | null): string {
  const s = (status || "").trim();
  if (s === "submitted" || s === "finalized") {
    return `${CHART_POSITIVE_CLASS.chipActive} border`;
  }
  if (s === "draft") {
    return "border border-zinc-700/70 bg-zinc-900/50 text-zinc-300";
  }
  return "border border-zinc-700/60 bg-zinc-900/40 text-zinc-400";
}

/** 助手气泡内汇报结果卡（1.2.4.a + 1.2.4.b 飞书回链 / 失败重试）。 */
export default function WorkReportResultCard({
  card,
  onDismiss,
  onRetryFeishu,
  onPreview,
}: {
  card: WorkReportPublicCard;
  /** 会话底部 sticky 条可关闭；气泡内嵌卡一般不传 */
  onDismiss?: () => void;
  /** 飞书同步失败时触发重试 API */
  onRetryFeishu?: (reportId: string) => Promise<WorkReportPublicCard | void> | void;
  /** 与「我的汇报」一致：点击卡片主体打开只读预览 */
  onPreview?: () => void;
}) {
  const title = (card.title || "").trim() || "汇报";
  const kind = workReportKindLabel(card.report_kind);
  const period = (card.period || "").trim();
  const status = workReportStatusLabel(card.status);
  const href = workReportKnowledgeHref(card);
  const hasDoc = Boolean(String(card.doc_id || "").trim());
  const feishuUrl = String(card.feishu_url || "").trim();
  const feishuStatus = String(card.feishu_sync_status || "").trim();
  const reportId = String(card.report_id || "").trim();
  const showFeishuFail = feishuStatus === "failed";
  const showFeishuOk = feishuStatus === "ok" && Boolean(feishuUrl);
  const [retrying, setRetrying] = useState(false);
  const [retryErr, setRetryErr] = useState<string | null>(null);
  const previewable = Boolean(onPreview);

  async function handleRetry() {
    if (!onRetryFeishu || !reportId || retrying) return;
    setRetrying(true);
    setRetryErr(null);
    try {
      await onRetryFeishu(reportId);
    } catch (e) {
      setRetryErr(e instanceof Error ? e.message : "重试失败");
    } finally {
      setRetrying(false);
    }
  }

  const stop = (e: MouseEvent) => {
    e.stopPropagation();
  };

  const handleCardActivate = () => {
    onPreview?.();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!onPreview) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onPreview();
    }
  };

  return (
    <div
      className={[
        "mt-2 rounded-xl border border-zinc-800 bg-zinc-900/55 px-3 py-2.5 transition-colors",
        previewable ? "cursor-pointer hover:border-zinc-700 hover:bg-zinc-900/75" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-testid="work-report-result-card"
      role={previewable ? "button" : undefined}
      tabIndex={previewable ? 0 : undefined}
      aria-label={previewable ? `预览汇报：${title}` : undefined}
      onClick={previewable ? handleCardActivate : undefined}
      onKeyDown={previewable ? handleKeyDown : undefined}
    >
      <div className="flex items-start gap-2.5">
        <div
          className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-blue-900/45 bg-blue-950/30"
          style={{ color: BUSINESS_CHART_COLORS.current }}
          aria-hidden
        >
          <FileText className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-100" title={title}>
              {title}
            </div>
            {onDismiss ? (
              <button
                type="button"
                onClick={(e) => {
                  stop(e);
                  onDismiss();
                }}
                className="shrink-0 rounded p-0.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300"
                aria-label="关闭结果卡"
                data-testid="work-report-result-card-dismiss"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] leading-none">
            <span className="rounded border border-zinc-700/70 bg-zinc-950/50 px-1.5 py-0.5 text-zinc-300">
              {kind}
            </span>
            {period ? (
              <span className="rounded border border-zinc-800 bg-zinc-950/40 px-1.5 py-0.5 text-zinc-400">
                {period}
              </span>
            ) : null}
            <span className={`rounded px-1.5 py-0.5 ${statusToneClass(card.status)}`}>{status}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {previewable ? (
              <span
                className="inline-flex items-center gap-1 text-xs font-medium text-zinc-400"
                data-testid="work-report-result-card-preview-hint"
              >
                <Eye className="h-3 w-3 opacity-80" aria-hidden />
                点击预览
              </span>
            ) : null}
            {showFeishuOk ? (
              <a
                href={feishuUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={stop}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-400/95 hover:text-blue-300"
                data-testid="work-report-feishu-link"
              >
                打开飞书文档
                <ExternalLink className="h-3 w-3 opacity-80" aria-hidden />
              </a>
            ) : null}
            <a
              href={href}
              onClick={stop}
              className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-300"
            >
              {hasDoc ? "打开知识库文档" : "前往知识库"}
              <ExternalLink className="h-3 w-3 opacity-80" aria-hidden />
            </a>
          </div>
          {showFeishuFail ? (
            <div
              className="mt-2 rounded-lg border border-amber-900/50 bg-amber-950/25 px-2.5 py-2 text-xs text-amber-200/95"
              data-testid="work-report-feishu-failed"
              onClick={stop}
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p>飞书云文档同步失败；知识库定稿已保存，可稍后重试。</p>
                  {onRetryFeishu && reportId ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        stop(e);
                        void handleRetry();
                      }}
                      disabled={retrying}
                      className="mt-1.5 inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900/80 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                      data-testid="work-report-feishu-retry"
                    >
                      <RefreshCw className={`h-3 w-3 ${retrying ? "animate-spin" : ""}`} aria-hidden />
                      {retrying ? "重试中…" : "重试同步"}
                    </button>
                  ) : null}
                  {retryErr ? <p className="mt-1 text-[11px] text-amber-300/90">{retryErr}</p> : null}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
