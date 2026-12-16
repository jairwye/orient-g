/**
 * 项目「同比增减额」口径开关（全站唯一定义处）。
 *
 * 背景：流水数据从 2026 年才开始构建，2026 年没有「上年（2025）同期流水」，流水同比无意义；
 * 此期间改看「收入 / 利润增减额」（收入取数据源「项目核算」sheet 的收入变动额）。
 * 进入 2027 年后有两年流水，切回「流水 / 利润增减额」。
 *
 * 判定依据：数据所属的报表年份（后端 `period.currentYear`），不是浏览器当前时钟，
 * 因此查看历史年份数据口径不会错。
 */
export const FLOW_YOY_START_YEAR = 2027;

export type YoyBasis = "flow" | "income";

/**
 * 同比增减额第一列口径。
 * - reportYear：数据所属报表年份（如 "2026"）；解析失败（缺失 / 非数字）→ 保持旧口径 "flow"
 * - hasPrevYearFlow：补充守卫，上年同期流水是否真有数据；显式为 false 时即使到了切换年份也不切到流水
 */
export function resolveYoyBasis(
  reportYear: string | number | null | undefined,
  hasPrevYearFlow: boolean = true,
): YoyBasis {
  const y = typeof reportYear === "number" ? reportYear : parseInt(String(reportYear ?? ""), 10);
  if (!Number.isFinite(y)) return "flow";
  return y >= FLOW_YOY_START_YEAR && hasPrevYearFlow ? "flow" : "income";
}

/** 展示用文案：第一列指标名 */
export function yoyBasisLabel(basis: YoyBasis): string {
  return basis === "flow" ? "流水" : "收入";
}
