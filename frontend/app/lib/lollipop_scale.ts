/**
 * 棒棒糖线段长度映射（纯函数）：固定阈值 + 超出软压缩。
 *
 * 数据单位：渠道费比例 / 利润率均为「百分点」（后端 business_source_parser：x / y * 100，35 即 35%），
 * 与阈值 T=100（±100%）同单位，无需再换算。
 *
 * 分段映射（v 取绝对值 a，结果 ∈ [minFrac, 1)，占「最大线长」的比例）：
 *   a ≤ T：  frac = max(minFrac, a / T × K)                      —— 线性，T 处恰为 K
 *   a > T：  frac = K + (1 − K) × (1 − exp(−(a − T) / T))        —— 渐近趋近 1，单调递增
 * 每行独立计算，与同列其它行无关：个别极端值不会压缩其余行。
 * 数字文字仍显示真实值；a > T 的行由调用方在线段近端（圆点内侧）加「已压缩」标记。
 */

/** 线性段阈值（百分点）：|v| ≤ T 按比例显示 */
export const LOLLI_CLIP_T = 100;
/** 阈值处占最大线长的比例（线性段满额 K，剩余 1−K 留给超出部分） */
export const LOLLI_CLIP_K = 0.85;
/** 小值保底占比（避免 0 / 极小值线段不可见） */
export const LOLLI_CLIP_MIN_FRAC = 0.06;

export type SoftClipOpts = { threshold?: number; k?: number; minFrac?: number };

const isNum = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

/** 单值线长占比；缺失值（null / undefined / 非有限数）→ null */
export function softClipFraction(value: number | null | undefined, opts: SoftClipOpts = {}): number | null {
  if (!isNum(value)) return null;
  const { threshold = LOLLI_CLIP_T, k = LOLLI_CLIP_K, minFrac = LOLLI_CLIP_MIN_FRAC } = opts;
  const a = Math.abs(value);
  if (a <= threshold) return Math.max(minFrac, (a / threshold) * k);
  return k + (1 - k) * (1 - Math.exp(-(a - threshold) / threshold));
}

/** 整列映射，与入参同序；缺失值 → null */
export function softClipFractions(values: (number | null | undefined)[], opts: SoftClipOpts = {}): (number | null)[] {
  return values.map((v) => softClipFraction(v, opts));
}

/** |v| 是否超出阈值（需显示「已压缩」标记）；缺失值 → false */
export function isSoftClipped(value: number | null | undefined, opts: SoftClipOpts = {}): boolean {
  if (!isNum(value)) return false;
  return Math.abs(value) > (opts.threshold ?? LOLLI_CLIP_T);
}
