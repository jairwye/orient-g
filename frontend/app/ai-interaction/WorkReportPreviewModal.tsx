"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Pencil,
  Save,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { OgScrollArea } from "../components/OgCustomScrollbar";
import { CHART_POSITIVE_CLASS } from "../lib/business_chart_colors";
import { MarkdownBubble } from "./MarkdownBubble";
import {
  shouldShowWorkReportSubmit,
  workReportKindLabel,
  workReportPreviewBodyEditable,
  workReportPreviewCanFinalize,
  workReportPreviewFinalizeDisabledHint,
  workReportPreviewKnowledgeHref,
  workReportStatusLabel,
  type WorkReportPublicCard,
} from "./workReportPublicCard";
import type { WorkReportRow } from "./workReportsApi";
import {
  blockingFinalizeReasons,
  formatPeriodZh,
  normalizeWorkReportAssistantMarkdown,
  polishWorkReportBody,
} from "./workReportStructure";

type FoldersHint = { daily_folder_id?: string; period_folder_id?: string } | null;

/** 与 AI 互动 / 知识库 modal 一致的锌灰次级 + 蓝主按钮。 */
const btnBase =
  "inline-flex items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-xs transition-colors disabled:opacity-50";
const btnSecondary =
  `${btnBase} border border-zinc-700 bg-zinc-900/50 text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800/80`;
const btnPrimary =
  `${btnBase} border border-blue-700/40 bg-blue-600 font-medium text-zinc-50 hover:bg-blue-500`;
const btnDangerGhost =
  `${btnBase} border border-transparent text-zinc-500 hover:border-red-900/40 hover:bg-red-950/20 hover:text-red-300`;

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

/** 「我的汇报」预览：Markdown 正文 + 草稿可直接编辑保存 / 定稿 / 提交管理层 / 删除 / 在助理中继续改 / 知识库。 */
export default function WorkReportPreviewModal({
  row,
  folders,
  card,
  busy,
  onClose,
  onDelete,
  onContinueInAssistant,
  onSaveBody,
  onFinalize,
  onSubmit,
}: {
  row: WorkReportRow;
  folders?: FoldersHint;
  card?: WorkReportPublicCard | null;
  busy?: boolean;
  onClose: () => void;
  onDelete?: (row: WorkReportRow) => void | Promise<void>;
  onContinueInAssistant?: (row: WorkReportRow) => void;
  /** 预览内改正文并落库（至少 draft）；返回更新后的行。 */
  onSaveBody?: (row: WorkReportRow, body_md: string) => void | Promise<WorkReportRow | void>;
  /** 与会话「定稿」同 HTTP finalize；返回更新后的行（通常 status=finalized）。 */
  onFinalize?: (row: WorkReportRow) => void | Promise<WorkReportRow | void>;
  /** 部门周/月报已定稿后显式提交管理层（同会话 chip / submit API）；须返回服务端行。 */
  onSubmit?: (row: WorkReportRow) => Promise<WorkReportRow>;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftBody, setDraftBody] = useState(row.body_md || "");
  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [localRow, setLocalRow] = useState(row);

  useEffect(() => {
    setLocalRow(row);
    setDraftBody(row.body_md || "");
    setEditing(false);
    setSaveError(null);
    setFinalizeError(null);
    setSubmitError(null);
  }, [row]);

  const title = (localRow.title || "").trim() || localRow.report_id;
  const periodLabel = localRow.period
    ? formatPeriodZh(localRow.period) || localRow.period
    : "";
  const body = normalizeWorkReportAssistantMarkdown(localRow.body_md || "").trim();
  const href = workReportPreviewKnowledgeHref(localRow, folders, card);
  const hasKbTarget = href !== "/knowledge" && (Boolean(localRow.doc_id) || href.includes("folder_id="));
  const canEdit = Boolean(onSaveBody) && workReportPreviewBodyEditable(localRow.status);
  const canFinalize =
    Boolean(onFinalize) &&
    !editing &&
    workReportPreviewCanFinalize(localRow.status) &&
    Boolean(localRow.report_id) &&
    localRow.report_id !== "session-draft";
  const canSubmit =
    Boolean(onSubmit) &&
    !editing &&
    shouldShowWorkReportSubmit({
      reportId: localRow.report_id,
      reportKind: localRow.report_kind,
      status: localRow.status,
    });
  const finalizeHint = workReportPreviewFinalizeDisabledHint(localRow.status);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      if (confirmDelete) {
        setConfirmDelete(false);
        return;
      }
      if (editing) {
        setEditing(false);
        setDraftBody(localRow.body_md || "");
        setSaveError(null);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [confirmDelete, editing, localRow.body_md, onClose]);

  const handleDelete = async () => {
    if (!onDelete) return;
    setDeleting(true);
    try {
      await onDelete(localRow);
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const handleSave = async () => {
    if (!onSaveBody) return;
    setSaving(true);
    setSaveError(null);
    try {
      const polished = polishWorkReportBody(draftBody);
      const updated = await onSaveBody(localRow, polished);
      if (updated) {
        setLocalRow(updated);
        setDraftBody(updated.body_md || polished);
      } else {
        setLocalRow({ ...localRow, body_md: polished, status: "draft" });
        setDraftBody(polished);
      }
      setEditing(false);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleFinalize = async () => {
    if (!onFinalize || !canFinalize) return;
    setFinalizing(true);
    setFinalizeError(null);
    try {
      const polished = polishWorkReportBody(localRow.body_md || "");
      const reasons = blockingFinalizeReasons({
        period: (localRow.period || "").trim(),
        body_md: polished,
        report_kind: localRow.report_kind,
      });
      if (reasons.length) {
        setFinalizeError(`定稿被拦截（软质量门）：\n${reasons.map((r) => `· ${r}`).join("\n")}`);
        return;
      }
      const payload =
        polished && polished !== (localRow.body_md || "")
          ? { ...localRow, body_md: polished }
          : localRow;
      const updated = await onFinalize(payload);
      if (updated) {
        setLocalRow(updated);
        setDraftBody(updated.body_md || polished || localRow.body_md || "");
      } else {
        setLocalRow({ ...payload, status: "finalized" });
      }
    } catch (e) {
      setFinalizeError(e instanceof Error ? e.message : "定稿失败");
    } finally {
      setFinalizing(false);
    }
  };

  const handleSubmit = async () => {
    if (!onSubmit || !canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const updated = await onSubmit(localRow);
      if (!updated) {
        throw new Error("提交未返回服务端结果，请重试");
      }
      setLocalRow(updated);
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="work-report-preview-title"
      data-testid="work-report-preview-modal"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-[0_30px_90px_rgba(0,0,0,0.6)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800/80 px-4 py-3">
          <div className="min-w-0">
            <h2
              id="work-report-preview-title"
              className="truncate text-sm font-medium text-zinc-100"
              title={title}
            >
              {title}
            </h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] leading-none">
              <span className="rounded border border-zinc-700/70 bg-zinc-950/50 px-1.5 py-0.5 text-zinc-300">
                {workReportKindLabel(localRow.report_kind)}
              </span>
              {periodLabel ? (
                <span className="rounded border border-zinc-800 bg-zinc-950/40 px-1.5 py-0.5 text-zinc-400">
                  {periodLabel}
                </span>
              ) : null}
              <span className={`rounded px-1.5 py-0.5 ${statusToneClass(localRow.status)}`}>
                {workReportStatusLabel(localRow.status)}
              </span>
              {editing ? (
                <span className="rounded border border-blue-800/50 bg-blue-950/40 px-1.5 py-0.5 text-blue-300">
                  编辑中
                </span>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-950/40 p-1.5 text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <OgScrollArea className="min-h-0 flex-1" contentClassName="px-4 py-4" overflow="y">
          {editing ? (
            <div className="space-y-2">
              <label className="block text-[11px] text-zinc-500" htmlFor="work-report-preview-editor">
                正文 Markdown（保存时会自动剥离过程旁白）
              </label>
              <textarea
                id="work-report-preview-editor"
                data-testid="work-report-preview-editor"
                value={draftBody}
                onChange={(e) => setDraftBody(e.target.value)}
                disabled={saving || busy}
                className="min-h-[320px] w-full resize-y rounded-lg border border-zinc-700 bg-zinc-900/80 px-3 py-2.5 font-mono text-[13px] leading-relaxed text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-blue-600/60 focus:ring-1 focus:ring-blue-600/40"
                spellCheck={false}
              />
              {saveError ? (
                <p className="text-xs text-red-300" role="alert" data-testid="work-report-preview-save-error">
                  {saveError}
                </p>
              ) : null}
            </div>
          ) : body ? (
            <MarkdownBubble text={body} />
          ) : (
            <p className="text-sm text-zinc-500">暂无正文</p>
          )}
        </OgScrollArea>

        {confirmDelete ? (
          <div
            className="border-t border-red-900/40 bg-red-950/25 px-4 py-3"
            data-testid="work-report-delete-confirm"
          >
            <p className="text-xs text-red-200/95">
              确认删除「{title}」？将同步删除知识库中的对应文档，且不可恢复。
            </p>
            <div className="mt-2.5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={deleting || busy}
                onClick={() => setConfirmDelete(false)}
                className={btnSecondary}
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleting || busy}
                onClick={() => void handleDelete()}
                className={`${btnBase} border border-red-800/80 bg-red-950/50 text-red-200 hover:bg-red-900/40`}
                data-testid="work-report-delete-confirm-yes"
              >
                {deleting ? "删除中…" : "确认删除"}
              </button>
            </div>
          </div>
        ) : (
          <div className="border-t border-zinc-800/80 px-4 py-3">
            {finalizeError ? (
              <p
                className="mb-2 whitespace-pre-wrap text-xs text-red-300"
                role="alert"
                data-testid="work-report-preview-finalize-error"
              >
                {finalizeError}
              </p>
            ) : null}
            {submitError ? (
              <p
                className="mb-2 whitespace-pre-wrap text-xs text-red-300"
                role="alert"
                data-testid="work-report-preview-submit-error"
              >
                {submitError}
              </p>
            ) : null}
            {finalizeHint ? (
              <p
                className="mb-2 text-[11px] text-zinc-500"
                data-testid="work-report-preview-finalize-hint"
              >
                {finalizeHint}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-h-[30px] flex-wrap items-center gap-2">
                {onDelete && !editing ? (
                  <button
                    type="button"
                    disabled={busy || finalizing || submitting}
                    onClick={() => setConfirmDelete(true)}
                    className={btnDangerGhost}
                    data-testid="work-report-delete"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden />
                    删除
                  </button>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {editing ? (
                  <>
                    <button
                      type="button"
                      disabled={saving || busy}
                      onClick={() => {
                        setEditing(false);
                        setDraftBody(localRow.body_md || "");
                        setSaveError(null);
                      }}
                      className={btnSecondary}
                      data-testid="work-report-preview-cancel-edit"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={saving || busy}
                      onClick={() => void handleSave()}
                      className={btnPrimary}
                      data-testid="work-report-preview-save"
                    >
                      <Save className="h-3 w-3" aria-hidden />
                      {saving ? "保存中…" : "保存草稿"}
                    </button>
                  </>
                ) : (
                  <>
                    {hasKbTarget ? (
                      <a href={href} className={btnSecondary}>
                        在知识库打开
                        <ExternalLink className="h-3 w-3 opacity-80" aria-hidden />
                      </a>
                    ) : null}
                    {canEdit ? (
                      <button
                        type="button"
                        disabled={busy || finalizing || submitting}
                        onClick={() => {
                          setDraftBody(localRow.body_md || "");
                          setEditing(true);
                          setSaveError(null);
                          setFinalizeError(null);
                          setSubmitError(null);
                        }}
                        className={btnSecondary}
                        data-testid="work-report-preview-edit"
                      >
                        <Pencil className="h-3 w-3" aria-hidden />
                        编辑正文
                      </button>
                    ) : null}
                    {onContinueInAssistant ? (
                      <button
                        type="button"
                        disabled={busy || finalizing || submitting}
                        onClick={() => onContinueInAssistant(localRow)}
                        className={btnSecondary}
                        data-testid="work-report-continue-edit"
                      >
                        <Pencil className="h-3 w-3" aria-hidden />
                        在助理中继续改
                      </button>
                    ) : null}
                    {canFinalize ? (
                      <button
                        type="button"
                        disabled={busy || finalizing || submitting}
                        onClick={() => void handleFinalize()}
                        className={btnPrimary}
                        title="确认正文无误后定稿落库（含 polish / 质量门）"
                        data-testid="work-report-preview-finalize"
                      >
                        <CheckCircle2 className="h-3 w-3" aria-hidden />
                        {finalizing ? "定稿中…" : "定稿"}
                      </button>
                    ) : null}
                    {canSubmit ? (
                      <button
                        type="button"
                        disabled={busy || finalizing || submitting}
                        onClick={() => void handleSubmit()}
                        className={btnPrimary}
                        title="定稿后显式提交管理层（打开 allow_management；不重跑格式适配）"
                        data-testid="work-report-preview-submit"
                      >
                        <Send className="h-3 w-3" aria-hidden />
                        {submitting ? "提交中…" : "提交管理层"}
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
