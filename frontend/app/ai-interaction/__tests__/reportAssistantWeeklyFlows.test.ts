import {
  DEPT_FILTER_BASIC_CHIP,
  DEPT_WEEKLY_CONFIRM_HANDOFF_HINT,
  DEPT_WEEKLY_SYNTH_CHIP,
  PERSONAL_MONTHLY_SYNTH_CHIP,
  PERSONAL_WEEKLY_SYNTH_CHIP,
  buildDeptFilterHermesPolishPrompt,
  buildDeptWeeklyHermesPolishPrompt,
  buildPersonalMonthlyHermesPolishPrompt,
  buildPersonalWeeklyHermesPolishPrompt,
  formatDeptFilterCompareBubbles,
  formatOpenCrossSourceMaterialsBlock,
} from "../reportAssistantWeeklyFlows";

describe("reportAssistantWeeklyFlows", () => {
  it("exposes chip labels for personal synth and dept filter", () => {
    expect(PERSONAL_WEEKLY_SYNTH_CHIP).toBe("生成本周周报初稿");
    expect(PERSONAL_MONTHLY_SYNTH_CHIP).toBe("生成本月月报初稿");
    expect(DEPT_WEEKLY_SYNTH_CHIP).toBe("生成本周部门周报初稿");
    expect(DEPT_FILTER_BASIC_CHIP).toContain("过滤");
    expect(PERSONAL_WEEKLY_SYNTH_CHIP).not.toContain("写本周周报");
    expect(PERSONAL_MONTHLY_SYNTH_CHIP).not.toContain("写本月月报");
    expect(DEPT_WEEKLY_SYNTH_CHIP).not.toContain("草案");
  });

  it("asks Hermes to polish personal weekly seed (not raw concat)", () => {
    const p = buildPersonalWeeklyHermesPolishPrompt({
      period: "2026-W44",
      sourceCount: 3,
      seedBodyMd: "## 本期进展\n- 完成对账\n",
    });
    expect(p).toContain("梳理润色");
    expect(p).toContain("2026-W44");
    // 种子不贴进 user 文（防历史查阅误判）；正文走 body_md 上下文
    expect(p).not.toContain("完成对账");
    expect(p).toMatch(/确认|body_md/);
    expect(p).toMatch(/硬禁|禁止/);
    expect(p).toMatch(/素材标题|来源|###|个人日报|日期行/);
  });

  it("asks Hermes to polish personal monthly seed from weeklies", () => {
    const p = buildPersonalMonthlyHermesPolishPrompt({
      period: "2026-10",
      sourceCount: 4,
      seedBodyMd: "## 本期进展\n- 竞品半年报\n",
    });
    expect(p).toContain("梳理润色");
    expect(p).toContain("2026-10");
    expect(p).toContain("周报");
    expect(p).not.toContain("竞品半年报");
    expect(p).toMatch(/确认|body_md/);
  });

  it("builds before/after compare bubbles for dept filter", () => {
    const out = formatDeptFilterCompareBubbles({
      message: "已过滤 2 条基础事项。",
      removedItems: ["日常凭证录入", "银行收付"],
      beforeBodyMd: "## 本期进展\n- 日常凭证录入\n- 专项",
      afterBodyMd: "## 本期进展\n- 专项",
    });
    expect(out.summary).toContain("日常凭证");
    expect(out.beforeBubble).toContain("过滤前");
    expect(out.afterBubble).toContain("专项");
    expect(out.afterBubble).not.toContain("日常凭证录入");
  });

  it("builds dept filter Hermes polish prompt", () => {
    const p = buildDeptFilterHermesPolishPrompt({
      period: "2026-W46",
      removedCount: 2,
      afterBodyMd: "## 本期进展\n- 团队专项\n",
    });
    expect(p).toContain("管理层");
    expect(p).not.toContain("团队专项");
    expect(p).toContain("body_md");
  });

  it("asks Hermes to polish dept weekly seed (lead mainline, no per-person blocks)", () => {
    const p = buildDeptWeeklyHermesPolishPrompt({
      period: "2026-W46",
      sourceCount: 4,
      seedBodyMd: "## 本期进展\n### example_lead · 2026-W46 · 个人周报\n- 竞品半年报汇析XYZ\n",
    });
    expect(p).toContain("梳理润色");
    expect(p).toContain("2026-W46");
    // 种子正文不贴进 user 文（防历史查阅误判）
    expect(p).not.toContain("竞品半年报汇析XYZ");
    expect(p).toMatch(/负责人|lead|主线/);
    expect(p).toMatch(/按人|分块|username|个人周报/);
    expect(p).toMatch(/基础事项|银行收付|日常凭证/);
    expect(p).toMatch(/确认|body_md/);
    expect(p).toMatch(/中文|周次|W\d{2}/);
    expect(p).toMatch(/软主题|主题行|###/);
    expect(p).toMatch(/本周内|下期/);
  });

  it("injects member open-cross checklist into dept weekly polish prompt", () => {
    const p = buildDeptWeeklyHermesPolishPrompt({
      period: "2026-W46",
      sourceCount: 3,
      openCrossChecklist: ["跟进税务回函", "应付对账差异闭环"],
    });
    expect(p).toContain("税务回函");
    expect(p).toContain("应付对账差异");
    expect(p).toMatch(/跨期|未结|合并/);
    expect(p).toMatch(/禁止.*只留|勿只留|不得只留|负责人.*三条|仅 lead|只留负责人/i);
  });

  it("injects cross materials labeled by 来源提交人 for Hermes to judge owner", () => {
    const p = buildDeptWeeklyHermesPolishPrompt({
      period: "2026-W46",
      sourceCount: 3,
      openCrossChecklist: [
        {
          item: "跟进税务回函",
          username: "fin_pro01_member01",
          display: "fin_pro01_member01",
        },
        {
          item: "应付对账差异闭环",
          username: "example_lead",
          display: "example_lead",
        },
      ],
    });
    expect(p).toContain(DEPT_WEEKLY_CONFIRM_HANDOFF_HINT.slice(0, 12));
    expect(p).toContain("税务回函");
    expect(p).toMatch(/来源提交人：fin_pro01_member01/);
    expect(p).toMatch(/来源提交人：example_lead/);
    expect(p).toMatch(/来源提交人.*即为负责人|来源提交人即为负责人/);
    expect(p).toMatch(/禁止.*整表.*待业务确认|有来源提交人时禁止/);
    expect(p).toMatch(/确认稿交接清单|交接清单/);
    expect(p).toMatch(/补充说明|未提供异常项|保持原表述|过程旁白/);
  });

  it("materials without submitter still tell agent 待业务确认 is last resort", () => {
    const p = buildDeptWeeklyHermesPolishPrompt({
      period: "2026-W46",
      sourceCount: 2,
      openCrossChecklist: ["跟进税务回函", { item: "应付对账差异闭环" }],
    });
    expect(p).toContain("税务回函");
    expect(p).toMatch(/来源提交人/);
    expect(p).toMatch(/待业务确认/);
    expect(p).toMatch(/由你判断|判定/);
  });

  it("formatOpenCrossSourceMaterialsBlock groups by submitter without theme hard-match", () => {
    const block = formatOpenCrossSourceMaterialsBlock([
      {
        item: "跟进税务回函：下周三前",
        username: "fin_pro01_member02",
        display: "fin_pro01_member02",
      },
      {
        item: "应付对账差异闭环",
        username: "fin_pro01_member01",
        display: "fin_pro01_member01",
      },
      "无提交人条目",
    ]);
    expect(block).toMatch(/来源提交人：fin_pro01_member02/);
    expect(block).toContain("跟进税务回函");
    expect(block).toMatch(/来源提交人：fin_pro01_member01/);
    expect(block).toMatch(/来源提交人：（未标注）/);
    expect(block).not.toMatch(/事项\s*(?:→|->)\s*负责人/);
  });
});
