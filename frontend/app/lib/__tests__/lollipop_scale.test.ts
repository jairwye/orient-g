import {
  LOLLI_CLIP_K,
  LOLLI_CLIP_MIN_FRAC,
  LOLLI_CLIP_T,
  isSoftClipped,
  softClipFraction,
  softClipFractions,
} from "../lollipop_scale";

describe("softClipFraction 默认参数", () => {
  it("默认 T=100（百分点）、K≈0.85、最小占比≈0.06", () => {
    expect(LOLLI_CLIP_T).toBe(100);
    expect(LOLLI_CLIP_K).toBeCloseTo(0.85);
    expect(LOLLI_CLIP_MIN_FRAC).toBeCloseTo(0.06);
  });

  it("阈值内线性：|v|/T × K", () => {
    expect(softClipFraction(50)).toBeCloseTo(0.5 * LOLLI_CLIP_K);
    expect(softClipFraction(25)).toBeCloseTo(0.25 * LOLLI_CLIP_K);
    expect(softClipFraction(100)).toBeCloseTo(LOLLI_CLIP_K);
  });

  it("小值保留最小占比（0 也可见）", () => {
    expect(softClipFraction(0)).toBeCloseTo(LOLLI_CLIP_MIN_FRAC);
    expect(softClipFraction(1)).toBeCloseTo(LOLLI_CLIP_MIN_FRAC);
    expect(softClipFraction(20)).toBeGreaterThan(LOLLI_CLIP_MIN_FRAC);
  });

  it("边界 T 处连续（左右极限一致）", () => {
    const left = softClipFraction(100 - 1e-6);
    const at = softClipFraction(100);
    const right = softClipFraction(100 + 1e-6);
    expect(Math.abs(left - at)).toBeLessThan(1e-6);
    expect(Math.abs(right - at)).toBeLessThan(1e-6);
  });

  it("超出部分单调递增且始终 < 1（1000% 仍 < 1）", () => {
    let prev = softClipFraction(100);
    for (const v of [101, 120, 150, 200, 300, 500, 800, 1000]) {
      const f = softClipFraction(v);
      expect(f).toBeGreaterThan(prev);
      expect(f).toBeLessThan(1);
      prev = f;
    }
  });

  it("超出越往外增长越慢（边际递减）", () => {
    const d1 = softClipFraction(200) - softClipFraction(100);
    const d2 = softClipFraction(300) - softClipFraction(200);
    const d3 = softClipFraction(400) - softClipFraction(300);
    expect(d1).toBeGreaterThan(d2);
    expect(d2).toBeGreaterThan(d3);
  });

  it("超出部分公式 K + (1-K)(1-exp(-(|v|-T)/T))", () => {
    const f = softClipFraction(250);
    expect(f).toBeCloseTo(LOLLI_CLIP_K + (1 - LOLLI_CLIP_K) * (1 - Math.exp(-1.5)));
  });

  it("按绝对值：正负同幅等长", () => {
    expect(softClipFraction(-35)).toBeCloseTo(softClipFraction(35));
    expect(softClipFraction(-500)).toBeCloseTo(softClipFraction(500));
  });

  it("NaN / null / undefined / Infinity → null", () => {
    expect(softClipFraction(NaN)).toBeNull();
    expect(softClipFraction(null)).toBeNull();
    expect(softClipFraction(undefined)).toBeNull();
    expect(softClipFraction(Infinity)).toBeNull();
  });

  it("可配置 T / K / minFrac", () => {
    expect(softClipFraction(50, { threshold: 50, k: 0.8 })).toBeCloseTo(0.8);
    expect(softClipFraction(0, { minFrac: 0.1 })).toBeCloseTo(0.1);
    // T=200 时 150 仍在线性段
    expect(softClipFraction(150, { threshold: 200 })).toBeCloseTo((150 / 200) * LOLLI_CLIP_K);
  });
});

describe("softClipFractions（整列）", () => {
  it("长度一致，缺失值 → null", () => {
    const r = softClipFractions([10, null, NaN, -30]);
    expect(r).toHaveLength(4);
    expect(r[1]).toBeNull();
    expect(r[2]).toBeNull();
    expect(r[0]).not.toBeNull();
  });

  it("极端值（1000%）不压缩其他行：其余行线长与无极端值时完全一致（逐行独立）", () => {
    const base = [5, 20, 40, 60, 80, 100];
    const without = softClipFractions(base) as number[];
    const withExtreme = softClipFractions([...base, 1000]) as number[];
    base.forEach((_, i) => expect(withExtreme[i]).toBeCloseTo(without[i]));
    expect(withExtreme[6]).toBeLessThan(1);
    expect(withExtreme[6]).toBeGreaterThan(withExtreme[5]);
    // 阈值内最大行仍占满 K，足够长
    expect(withExtreme[5]).toBeCloseTo(LOLLI_CLIP_K);
  });

  it("全相同值 / 全空 / 单值不报错", () => {
    const same = softClipFractions([30, 30, 30]) as number[];
    expect(same[0]).toBeCloseTo(same[2]);
    expect(softClipFractions([null, null])).toEqual([null, null]);
    expect(softClipFractions([])).toEqual([]);
  });
});

describe("isSoftClipped", () => {
  it("|v| > T 为已压缩，边界与阈值内不是", () => {
    expect(isSoftClipped(100)).toBe(false);
    expect(isSoftClipped(-100)).toBe(false);
    expect(isSoftClipped(100.01)).toBe(true);
    expect(isSoftClipped(-250)).toBe(true);
    expect(isSoftClipped(35)).toBe(false);
  });

  it("缺失值 → false；支持自定义阈值", () => {
    expect(isSoftClipped(null)).toBe(false);
    expect(isSoftClipped(NaN)).toBe(false);
    expect(isSoftClipped(60, { threshold: 50 })).toBe(true);
  });
});
