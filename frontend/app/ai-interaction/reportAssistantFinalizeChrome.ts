import { isReportHistoryIntent } from "./reportAssistantHermes";

/** 定稿 chip：就绪且非已定稿/提交；历史查阅轮次不粘滞展示。
 * 软质量门（如周报「本周内」口吻）不隐藏按钮——点击后再拦并提示改写。
 */
export function shouldShowReportFinalizeChip(opts: {
  draftReady: boolean;
  bodyMd: string;
  reportId: string | null;
  cardStatus?: string | null;
  /** @deprecated 保留兼容；不再用于隐藏 chip（改由点击拦截）。 */
  localSoftBlocked?: boolean;
  lastUserText?: string | null;
}): boolean {
  const status = (opts.cardStatus || "").trim();
  if (status === "finalized" || status === "submitted") return false;
  if (!opts.draftReady) return false;
  if (!(opts.bodyMd.trim() || opts.reportId || status)) return false;
  if (isReportHistoryIntent(opts.lastUserText || "")) return false;
  return true;
}

/** 会话底部结果卡：可关闭；synthesize 种子润色中不出成品卡。 */
export function shouldShowStickyResultCard(opts: {
  hasCard: boolean;
  dismissed: boolean;
  /** Hermes 确认稿尚未落库：隐藏 sticky 成品卡（避免种子卡与确认稿打架）。 */
  awaitingHermesConfirm?: boolean;
}): boolean {
  if (opts.awaitingHermesConfirm) return false;
  return Boolean(opts.hasCard) && !opts.dismissed;
}

export type WorkReportProductCardPhase =
  | "synthesize_seed"
  | "hermes_confirm_persisted"
  | "finalize"
  | "history";

/** 成品卡挂载时机：种子阶段禁止；确认稿落库 / 定稿 / 历史查阅才挂。 */
export function shouldAttachWorkReportProductCard(opts: {
  phase: WorkReportProductCardPhase;
  hasCard: boolean;
}): boolean {
  if (!opts.hasCard) return false;
  if (opts.phase === "synthesize_seed") return false;
  return true;
}

/** 跨期提醒 Hermes 等待中的对话区临时提示文案（与正式 system 消息区分）。 */
export const CROSS_NAG_LOADING_HINT = "正在分析上期未结事项…";

/** 跨期提醒请求进行中：展示小机器人加载态；完成后（含 abort/失败）应关掉。 */
export function shouldShowCrossNagLoadingTip(opts: {
  crossNagLoading: boolean;
}): boolean {
  return Boolean(opts.crossNagLoading);
}

/** 开场欢迎语：短文案；目录就绪时追加一句（无 Hermes/月报/可见性/预检索长说明）。 */
export function buildReportAssistantWelcomeText(opts: {
  folderReady: boolean;
}): string {
  const base =
    "你好，我是汇报助理。用对话写报即可。点「写今日日报」或「生成本周周报初稿」开始，或直接说本期要点；我会一次性问齐缺项，齐备后再定稿。";
  return opts.folderReady ? `${base}个人汇报目录已就绪。` : base;
}

/**
 * 对话区视觉：system（欢迎/跨期正式提醒等）与 assistant 同壳（左侧 AiAvatar + 气泡），
 * 避免灰条无头像、loading 有头像而结果无头像的割裂。
 */
export function reportAssistantMessageUsesAssistantChrome(
  role: "system" | "user" | "assistant",
): boolean {
  return role === "system" || role === "assistant";
}
