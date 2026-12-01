/** MarkdownBubble 节标题 vs 软主题视觉层级（可单测，勿从 .tsx 再导出）。 */

/** 整行仅 `**主题**`：汇报软主题分组，视觉上低于 `##` 节标题。 */
export function isSoftThemeBoldPara(text: string): boolean {
  const t = (text || "").trim();
  return /^\*\*[^*]+\*\*$/.test(t);
}

/** 软主题样式（加粗行 / ###+）：小于四节 `text-base font-semibold`。 */
export const SOFT_THEME_CLASS =
  "text-xs font-medium tracking-wide text-zinc-300";

export const SECTION_HEADING_CLASS = "text-base font-semibold text-zinc-100";
