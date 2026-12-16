/**
 * 经营数据页「全年平均线」的平均数口径（流水卡 / 项目核算收入）。
 *
 * 后端月度序列已把报告月之后置 null、报告月内为真实值（含 0），
 * 因此「本年平均」= 已有月份（≤ 报告月）的简单算术平均：
 * null / undefined / 非有限数不计入分母；报告月内的 0 计入。
 * 无任何有效月份时返回 null（调用方不画平均线）。
 */
export function averageOfValidMonths(
  values: ReadonlyArray<number | null | undefined> | null | undefined
): number | null {
  if (!values) return null;
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v)) {
      sum += v;
      n += 1;
    }
  }
  return n > 0 ? sum / n : null;
}
