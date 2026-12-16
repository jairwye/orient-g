import { FLOW_YOY_START_YEAR, resolveYoyBasis, yoyBasisLabel } from "../business_yoy_basis";

describe("resolveYoyBasis", () => {
  it("切换年份常量为 2027", () => {
    expect(FLOW_YOY_START_YEAR).toBe(2027);
  });

  it("2026 及之前 → 收入口径", () => {
    expect(resolveYoyBasis("2026")).toBe("income");
    expect(resolveYoyBasis(2025)).toBe("income");
  });

  it("2027 及之后且上年流水有数据 → 流水口径", () => {
    expect(resolveYoyBasis("2027", true)).toBe("flow");
    expect(resolveYoyBasis("2028")).toBe("flow");
  });

  it("2027 但上年流水无数据 → 仍用收入口径（补充守卫）", () => {
    expect(resolveYoyBasis("2027", false)).toBe("income");
  });

  it("年份缺失 / 非法 → 保持旧流水口径", () => {
    expect(resolveYoyBasis(undefined)).toBe("flow");
    expect(resolveYoyBasis("")).toBe("flow");
    expect(resolveYoyBasis("abc")).toBe("flow");
  });

  it("文案", () => {
    expect(yoyBasisLabel("flow")).toBe("流水");
    expect(yoyBasisLabel("income")).toBe("收入");
  });
});
