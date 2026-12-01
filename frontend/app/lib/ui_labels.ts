/** 页面展示文案：侧栏与页标题；产品「Agent」能力统一称「智能体」（路由/API 仍为 agent、/ai-interaction）。 */

export const UI_AI_INTRANET = {
  label: "AI内网",
  pageTitle: "AI内网",
  bringToChat: "带到 AI内网",
  goToChat: "去 AI内网",
  returnToChat: "返回 AI内网",
} as const;

export const UI_AGENT = {
  label: "智能体",
  newSessionTitle: "新智能体对话",
  sessionFallbackTitle: "智能体对话",
  modeAriaLabel: "智能体模式",
  stopTaskTitle: "停止智能体任务",
  historyEmptyHint: "暂无历史（对话与智能体均保存在本机浏览器）。",
  skillLabel: "智能体技能",
  redirectMessage: "正在打开 AI内网 · 智能体…",
} as const;

/** 1.2.4.a A7：与智能体、工作空间并列的汇报主入口。 */
export const UI_REPORT_ASSISTANT = {
  label: "汇报助理",
  visibilityHint: "可见性：仅本人、部门负责人与管理层；同事默认互不可见。",
  demotedChipHint: "写报请使用「汇报助理」",
  redirectMessage: "正在打开 AI内网 · 汇报助理…",
} as const;

/** 历史会话标题兼容旧版「Agent」文案。 */
export function normalizeAgentDisplayText(text: string): string {
  return text
    .replace(/新 Agent 对话/g, UI_AGENT.newSessionTitle)
    .replace(/Agent 对话/g, UI_AGENT.sessionFallbackTitle)
    .replace(/\bAgent\b/g, UI_AGENT.label);
}
