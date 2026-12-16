import { computeOgScrollbarMetrics } from "../ogScrollbarMetrics";

describe("computeOgScrollbarMetrics", () => {
  it("hides when content fits", () => {
    const m = computeOgScrollbarMetrics(400, 400, 0, 380);
    expect(m.visible).toBe(false);
    expect(m.maxScroll).toBe(0);
  });

  it("sizes thumb by viewport ratio and maps scrollTop to thumbTop", () => {
    const trackInner = 200;
    const m = computeOgScrollbarMetrics(1000, 400, 0, trackInner);
    expect(m.visible).toBe(true);
    expect(m.maxScroll).toBe(600);
    expect(m.thumbH).toBe(Math.max(28, Math.floor(trackInner * 0.4)));
    expect(m.thumbTop).toBe(0);

    const mid = computeOgScrollbarMetrics(1000, 400, 300, trackInner);
    expect(mid.thumbTop).toBeCloseTo(0.5 * mid.travel, 5);
  });

  it("clamps thumb when track is tiny", () => {
    const m = computeOgScrollbarMetrics(2000, 100, 0, 20);
    expect(m.visible).toBe(true);
    expect(m.thumbH).toBe(28);
    expect(m.travel).toBe(0);
  });
});
