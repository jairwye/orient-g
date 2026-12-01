/** Agent / 对话助手消息行布局（与 chatContentInnerClass 同列宽对齐）。 */

/** 助手消息行：Agent 占满内容列宽；汇报/普通对话固定 85%（短确认稿与长文同宽，不 shrink-to-fit）。 */
export function assistantMessageRowClass(isAgentView: boolean): string {
  return isAgentView
    ? "flex w-full min-w-0 gap-3"
    : "flex w-[85%] max-w-[85%] min-w-0 gap-3";
}

/** 头像右侧气泡区：铺满行内剩余宽度（当前 Agent/汇报/对话同壳；保留参数以对齐 rowClass API）。 */
export function assistantMessageBubbleWrapClass(_isAgentView: boolean): string {
  void _isAgentView;
  return "min-w-0 flex-1";
}
