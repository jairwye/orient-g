/**
 * 经营数据页纯计算：KPI 达成率、迷你趋势 Y 域。
 * 与配色 / 布局无关，便于单测，避免在组件里再写一份口径。
 */

/** 达成率（%）：目标缺失、≤0、或结果非有限数 → null（界面显示「—」）。 */
export function calcKpiRate(actual: number, target: number): number | null {
  if (!(target > 0) || !Number.isFinite(actual) || !Number.isFinite(target)) return null;
  const r = (actual / target) * 100;
  return Number.isFinite(r) ? r : null;
}

/**
 * 左侧指标卡迷你面积图的 Y 域：基线锚定真实 0。
 * - 全部 >= 0：[0, max × 1.08]
 * - 全部 <= 0：[min × 1.08, 0]
 * - 有正有负：[min × 1.08, max × 1.08]（包含 0，调用方画零轴线）
 * - 无有效数据 / 全 0：[0, 1]
 */
export function metricTrendDomain(
  values: ReadonlyArray<number | null | undefined> | null | undefined
): { domain: [number, number]; hasNegative: boolean } {
  const pts = (values ?? []).filter((v): v is number => v != null && Number.isFinite(v));
  if (pts.length === 0) return { domain: [0, 1], hasNegative: false };
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  if (min === 0 && max === 0) return { domain: [0, 1], hasNegative: false };
  const lo = min < 0 ? min * 1.08 : 0;
  const hi = max > 0 ? max * 1.08 : 0;
  return { domain: [lo, hi], hasNegative: min < 0 };
}
