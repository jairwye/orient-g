import {
  WORK_REPORT_QUICK_PICKS,
  WORK_REPORT_QUICK_PICKS_DEMOTED,
} from "../workReportQuickPicks";

describe("WORK_REPORT_QUICK_PICKS (demoted)", () => {
  it("marks chips as demoted (A7 primary entry is 汇报助理)", () => {
    expect(WORK_REPORT_QUICK_PICKS_DEMOTED).toBe(true);
  });

  it("keeps legacy picks for optional weak Agent entry", () => {
    expect(WORK_REPORT_QUICK_PICKS.map((p) => p.key)).toEqual([
      "wr.personal_daily",
      "wr.personal_weekly",
      "wr.personal_monthly",
      "wr.dept_weekly",
      "wr.dept_weekly_submit",
    ]);
  });

  it("each pick has a non-empty prompt mentioning the orchestrator intent", () => {
    for (const p of WORK_REPORT_QUICK_PICKS) {
      expect(p.prompt.trim().length).toBeGreaterThan(10);
      expect(p.key.startsWith("wr.")).toBe(true);
      expect(p.prompt).toContain("汇报助理");
    }
  });
});
