import { calcKpiRate, metricTrendDomain } from "../business_chart_math";

describe("calcKpiRate", () => {
  it("本年实际 ÷ 正 KPI，结果为百分数", () => {
    expect(calcKpiRate(80, 100)).toBe(80);
    expect(calcKpiRate(125, 100)).toBe(125);
  });

  it("实际为 0 仍是有效达成率", () => {
    expect(calcKpiRate(0, 50)).toBe(0);
  });

  it("实际为负时保留负向达成率", () => {
    expect(calcKpiRate(-20, 100)).toBe(-20);
  });

  it("目标缺失、为 0 或为负 → null", () => {
    expect(calcKpiRate(10, 0)).toBeNull();
    expect(calcKpiRate(10, -5)).toBeNull();
  });

  it("非有限数 → null", () => {
    expect(calcKpiRate(Number.NaN, 10)).toBeNull();
    expect(calcKpiRate(10, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("metricTrendDomain", () => {
  it("全非负：下沿锚定 0，上沿留 8%", () => {
    expect(metricTrendDomain([10, 0, 20])).toEqual({ domain: [0, 21.6], hasNegative: false });
  });

  it("全非正：上沿锚定 0，下沿留 8%", () => {
    expect(metricTrendDomain([-10, -5])).toEqual({ domain: [-10.8, 0], hasNegative: true });
  });

  it("有正有负：两端留白且区间包含 0", () => {
    const { domain, hasNegative } = metricTrendDomain([-10, 20]);
    expect(hasNegative).toBe(true);
    expect(domain[0]).toBeCloseTo(-10.8);
    expect(domain[1]).toBeCloseTo(21.6);
    expect(domain[0]).toBeLessThan(0);
    expect(domain[1]).toBeGreaterThan(0);
  });

  it("无有效点或全 0：给一个可绘制的 [0, 1]", () => {
    expect(metricTrendDomain([])).toEqual({ domain: [0, 1], hasNegative: false });
    expect(metricTrendDomain([null, undefined])).toEqual({ domain: [0, 1], hasNegative: false });
    expect(metricTrendDomain([0, 0])).toEqual({ domain: [0, 1], hasNegative: false });
    expect(metricTrendDomain(null)).toEqual({ domain: [0, 1], hasNegative: false });
  });

  it("忽略 null / 非有限数", () => {
    expect(metricTrendDomain([null, 10, Number.NaN])).toEqual({ domain: [0, 10.8], hasNegative: false });
  });
});
