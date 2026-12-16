"use client";

import { useEffect } from "react";
import { X } from "lucide-react";
import { OgScrollArea } from "../../components/OgCustomScrollbar";
import { MarkdownBubble } from "../../ai-interaction/MarkdownBubble";

/** 知识库文档只读 Markdown 预览。关闭：右上角 X / 点遮罩 / Esc。 */
export function DocTextPreviewModal({
  title,
  text,
  loading,
  error,
  onClose,
}: {
  title: string;
  text: string;
  loading?: boolean;
  error?: string | null;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kb-doc-preview-title"
      data-testid="kb-doc-text-preview-modal"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-[0_30px_90px_rgba(0,0,0,0.6)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800/80 px-4 py-3">
          <h2
            id="kb-doc-preview-title"
            className="min-w-0 truncate text-sm font-medium text-zinc-100"
            title={title}
          >
            {title}
          </h2>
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
          {loading ? (
            <p className="text-sm text-zinc-500">加载中…</p>
          ) : error ? (
            <p className="text-sm text-red-300" role="alert">
              {error}
            </p>
          ) : text.trim() ? (
            <MarkdownBubble text={text} />
          ) : (
            <p className="text-sm text-zinc-500">暂无可预览正文（非 Markdown/文本或尚未解析）</p>
          )}
        </OgScrollArea>
      </div>
    </div>
  );
}
