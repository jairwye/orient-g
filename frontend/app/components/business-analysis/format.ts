/** 经营分析金额（万元）：四舍五入保留一位小数、千分位，不补尾零。 */
export function formatDecimal1(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const r = Math.round(n * 10) / 10;
  return r.toLocaleString("zh-CN", { minimumFractionDigits: 0, maximumFractionDigits: 1 });
}
