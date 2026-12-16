/**
 * 智能体 / 新对话 / 汇报助理 共用输入区壳层类名（尺寸、贴底、圆角、边框密度对齐）。
 * 智能体完整 composer 在 page.tsx；汇报助理仅复用壳与发送钮视觉。
 */

/** 输入框自动增高封顶（约 10–12 行 @ text-base + py-3） */
export const COMPOSER_TEXTAREA_MAX_PX = 320;
export const COMPOSER_TEXTAREA_MIN_PX = 52;

/**
 * Kimi 式输入卡外壳（居中空态与贴底共用）。
 * 深色：写死的 shadow/ring 保持不变；浅色：由 theme.css `html.light .og-composer-shell` 改走 --og-panel-shadow。
 */
export const COMPOSER_SHELL_CLASS =
  "og-composer-shell w-full rounded-2xl border border-zinc-700/70 bg-zinc-900/50 shadow-[0_12px_40px_rgba(0,0,0,0.42)] ring-1 ring-zinc-800/60 backdrop-blur-sm";

/** 输入框：无独立边框，由外壳承担；随内容增高，封顶后内部滚动（见 adjustComposerTextareaHeight） */
export const COMPOSER_TEXTAREA_CLASS =
  "composer-textarea-scroll w-full min-h-[52px] max-h-[320px] resize-none overflow-y-hidden border-0 bg-transparent px-3 py-3 text-base text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:ring-0";

/** 贴底输入区外层（相对圆角主面板） */
export const COMPOSER_DOCK_CLASS = "shrink-0 pb-3 pt-2";

/** 与对话内容列同宽（max-w-3xl） */
export const COMPOSER_INNER_CLASS = "mx-auto w-full min-w-0 max-w-3xl px-5 md:px-6";

/** 发送钮行 */
export const COMPOSER_TOOLBAR_CLASS = "flex items-center justify-between gap-3 px-3 pb-3 pt-2";

/** 圆形发送按钮 */
export const COMPOSER_SEND_BTN_CLASS =
  "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-zinc-900 hover:bg-white disabled:opacity-50";

/** 纯函数：由 scrollHeight 算出目标高度与是否需内部滚动（便于单测） */
export function composerTextareaLayout(
  scrollHeight: number,
  minPx: number = COMPOSER_TEXTAREA_MIN_PX,
  maxPx: number = COMPOSER_TEXTAREA_MAX_PX,
): { heightPx: number; overflowY: "hidden" | "auto" } {
  const heightPx = Math.min(maxPx, Math.max(minPx, scrollHeight));
  return {
    heightPx,
    overflowY: scrollHeight > maxPx ? "auto" : "hidden",
  };
}

/** textarea 随内容自动增高；超过 max 后内部滚动（不预留 scrollbar gutter） */
export function adjustComposerTextareaHeight(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  const { heightPx, overflowY } = composerTextareaLayout(el.scrollHeight);
  el.style.height = `${heightPx}px`;
  el.style.overflowY = overflowY;
}
