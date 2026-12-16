import { averageOfValidMonths } from "../business_avg";

describe("averageOfValidMonths", () => {
  it("只对有效月份求算术平均，null/undefined 不计入分母", () => {
    expect(averageOfValidMonths([10, 20, 30, null, null, undefined])).toBe(20);
  });

  it("报告月内的 0 是真实数值，计入分母", () => {
    expect(averageOfValidMonths([30, 0, 30, null])).toBe(20);
  });

  it("NaN / Infinity 视为无效", () => {
    expect(averageOfValidMonths([10, Number.NaN, Number.POSITIVE_INFINITY, 20])).toBe(15);
  });

  it("支持负数（亏损月）", () => {
    expect(averageOfValidMonths([-10, 30])).toBe(10);
  });

  it("无任何有效月份 → null（不画平均线）", () => {
    expect(averageOfValidMonths([])).toBeNull();
    expect(averageOfValidMonths([null, null])).toBeNull();
    expect(averageOfValidMonths(undefined)).toBeNull();
  });
});
