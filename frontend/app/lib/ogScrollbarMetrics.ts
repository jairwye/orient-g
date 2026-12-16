const MIN_THUMB_PX = 28;

export type OgScrollbarMetrics = {
  visible: boolean;
  thumbH: number;
  thumbTop: number;
  maxScroll: number;
  travel: number;
};

/** 纯函数：自绘滚动条 thumb 尺寸与位置（trackInner = 轨道可用高度）。 */
export function computeOgScrollbarMetrics(
  scrollHeight: number,
  clientHeight: number,
  scrollTop: number,
  trackInner: number,
): OgScrollbarMetrics {
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  const visible = scrollHeight > clientHeight + 1;
  if (!visible || trackInner <= 0) {
    return { visible: false, thumbH: MIN_THUMB_PX, thumbTop: 0, maxScroll: 0, travel: 0 };
  }
  const ratio = clientHeight / Math.max(scrollHeight, 1);
  const thumbH = Math.max(MIN_THUMB_PX, Math.floor(trackInner * ratio));
  const travel = Math.max(0, trackInner - thumbH);
  const thumbTop = maxScroll > 0 ? (scrollTop / maxScroll) * travel : 0;
  return { visible, thumbH, thumbTop, maxScroll, travel };
}
