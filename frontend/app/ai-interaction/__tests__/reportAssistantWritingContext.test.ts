import {
  CONTINUE_EDIT_POLISH_ALL_CHIP,
  buildContinueEditPolishAllUserPrompt,
  buildContinueInAssistantAnalyzeUserPrompt,
  buildContinueInAssistantFillUserPrompt,
  buildContinueInAssistantLoadedNotice,
  inferTargetReportKindFromText,
  isExplicitFullRegenerateIntent,
  isVagueReviseReportIntent,
  resolveContinueInAssistantLoad,
  resolveFinalizeWritingContext,
  resolveWritingContextForConfirm,
  sanitizePeriodForDisplay,
  vagueReviseClarifyPrompt,
} from "../reportAssistantWritingContext";
import {
  formatOpenCrossItemsAsNumberedAsks,
  normalizeWorkReportAssistantMarkdown,
} from "../workReportStructure";
import { normalizeAssistantMarkdown } from "../markdownNormalize";

describe("vague revise intent", () => {
  it("flags bare 修改周报 / 改一下周报", () => {
    expect(isVagueReviseReportIntent("修改周报")).toBe(true);
    expect(isVagueReviseReportIntent("改一下周报")).toBe(true);
    expect(isVagueReviseReportIntent("请帮我修改周报")).toBe(true);
  });

  it("does not flag when edit points or full regenerate are specified", () => {
    expect(isVagueReviseReportIntent("修改周报进展里分红那条")).toBe(false);
    expect(isVagueReviseReportIntent("把跨期改成推进海南")).toBe(false);
    expect(isVagueReviseReportIntent("按今天日报重生成周报")).toBe(false);
    expect(isExplicitFullRegenerateIntent("按今天日报重生成整份周报")).toBe(true);
  });

  it("infers target kind", () => {
    expect(inferTargetReportKindFromText("修改周报")).toBe("personal_weekly");
    expect(inferTargetReportKindFromText("改一下日报")).toBe("personal_daily");
    expect(inferTargetReportKindFromText("修改月报")).toBe("personal_monthly");
  });

  it("prefers 周报 over 日报 when both appear (confirm footer)", () => {
    const t =
      "已合并两篇日报素材。确认稿无误后请点定稿，保存为 2026-W46 个人周报。";
    expect(inferTargetReportKindFromText(t)).toBe("personal_weekly");
  });

  it("clarify prompt names the kind", () => {
    expect(vagueReviseClarifyPrompt("personal_weekly")).toMatch(/个人周报/);
    expect(vagueReviseClarifyPrompt("personal_weekly")).toMatch(/不会整份重出确认稿/);
  });
});

describe("finalize / confirm writing context", () => {
  it("unbinds daily reportId when confirm kind is weekly", () => {
    const next = resolveWritingContextForConfirm({
      current: {
        kind: "personal_daily",
        period: "2026-11-11",
        reportId: "wr_daily_1",
        title: "个人日报 2026-11-11",
      },
      confirmKind: "personal_weekly",
      boundReportKind: "personal_daily",
    });
    expect(next.kind).toBe("personal_weekly");
    expect(next.reportId).toBeNull();
    expect(next.period).toMatch(/^20\d{2}-W\d{2}$/);
    expect(next.title).toMatch(/周报/);
  });

  it("keeps reportId when kinds match", () => {
    const next = resolveFinalizeWritingContext({
      kind: "personal_weekly",
      period: "2026-W46",
      reportId: "wr_w_1",
      title: "个人周报 2026-W46",
      lastConfirmKind: "personal_weekly",
      boundReportKind: "personal_weekly",
    });
    expect(next.reportId).toBe("wr_w_1");
    expect(next.kind).toBe("personal_weekly");
  });

  it("prefers lastConfirmKind over sticky daily kind for finalize", () => {
    const next = resolveFinalizeWritingContext({
      kind: "personal_daily",
      period: "2026-11-11",
      reportId: "wr_daily_1",
      title: "个人日报 2026-11-11",
      lastConfirmKind: "personal_weekly",
      boundReportKind: "personal_daily",
    });
    expect(next.kind).toBe("personal_weekly");
    expect(next.reportId).toBeNull();
  });
});

describe("open cross numbered asks", () => {
  it("numbers 1–3 open items for batch ask", () => {
    const s = formatOpenCrossItemsAsNumberedAsks([
      "2026-11-10：退伙协议签署",
      "2026-11-09：海南事项",
      "多余",
      "第四",
    ]);
    expect(s).toContain("1. ");
    expect(s).toContain("2. ");
    expect(s).toContain("退伙协议");
    expect(s).not.toContain("第四");
    expect(s).toMatch(/仍阻塞|已解决|有何变化/);
  });
});

describe("continue in assistant load", () => {
  it("sanitizes period: collapse newlines, Chinese display, no ISO hyphen crumbs", () => {
    expect(sanitizePeriodForDisplay("2026-11-13")).toBe("2026年11月13日");
    expect(sanitizePeriodForDisplay("2026\n\n11-13")).toBe("2026年11月13日");
    expect(sanitizePeriodForDisplay("2026-W46")).toMatch(/年.*周/);
    expect(sanitizePeriodForDisplay("")).toBe("未定周期");
  });

  it("loaded notice is single-line Chinese title+period; no raw ISO date that Markdown splits", () => {
    const notice = buildContinueInAssistantLoadedNotice({
      title: "飞书写报 2026-11-13",
      reportId: "wr_fs_1",
      kind: "personal_daily",
      period: "2026-11-13",
      hasBody: true,
    });
    expect(notice).toMatch(/已载入/);
    expect(notice).toMatch(/飞书写报|个人日报/);
    expect(notice).toContain("2026年11月13日");
    expect(notice).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(notice).not.toMatch(/\n/);
    const shown = normalizeAssistantMarkdown(
      normalizeWorkReportAssistantMarkdown(notice),
    );
    expect(shown).toContain("2026年11月13日");
    expect(shown).not.toMatch(/2026\s*\n/);
    expect(shown).not.toMatch(/^\s*-\s*11/m);
  });

  it("with body → analyze prompt (quality/cross/polish); not empty fill template", () => {
    const body = "## 本期进展\n- 完成竞品核对\n\n## 问题与风险\n无\n\n## 跨期/待办\n- 明日重点：签署\n";
    const p = buildContinueInAssistantAnalyzeUserPrompt({
      kind: "personal_daily",
      period: "2026-11-13",
      title: "飞书写报 2026-11-13",
      body_md: body,
    });
    expect(p).toMatch(/质量|质量门|对照/);
    expect(p).toMatch(/跨期|润色|可改为/);
    expect(p).toMatch(/已载入|现有正文|当前正文/);
    expect(p).toMatch(/禁止.*空白四节|禁止.*重新填写/);
    expect(p).not.toMatch(/先说本期做成了什么/);
    expect(p).not.toMatch(/一次性问齐必问/);
    expect(p).toMatch(/操作指引/);
    expect(p).toContain("按建议润色整份");
    expect(p).toMatch(/采纳第|只改第/);
    expect(p).toMatch(/禁止.*N\/X\/M|禁止.*占位|勿用\s*N\/X\/M/);
    expect(p).toMatch(/请补充/);
    expect(p).toMatch(/待补|自检/);
  });

  it("exports continue-edit polish-all chip phrase", () => {
    expect(CONTINUE_EDIT_POLISH_ALL_CHIP).toBe("按建议润色整份");
  });

  it("analyze prompt forbids empty 可改为 shell with only 操作指引", () => {
    const p = buildContinueInAssistantAnalyzeUserPrompt({
      kind: "dept_weekly",
      period: "2026-W46",
      title: "财务部周报",
      body_md:
        "## 本期进展\n- 参加了对账会\n\n## 问题与风险\n无\n\n## 跨期/待办\n- 税务回函跟进\n",
    });
    expect(p).toMatch(/禁止.*空壳|禁止.*仅操作指引|须贴原句|质量门判定/);
    expect(p).toMatch(/可改为/);
    expect(p).toMatch(/操作指引/);
  });

  it("polish-all user prompt hands off confirm checklist and 来源提交人 for agent judgment", () => {
    const p = buildContinueEditPolishAllUserPrompt({
      kind: "dept_weekly",
      period: "2026-W46",
      openCrossChecklist: [
        {
          item: "跟进税务回函",
          username: "example_lead",
          display: "example_lead",
        },
        { item: "应付对账差异闭环" },
      ],
    });
    expect(p).toContain("按建议润色整份");
    expect(p).toMatch(/只改业务|业务表述|禁止.*过程|禁止.*旁白|这是周报确认稿/);
    expect(p).toMatch(/确认稿交接清单|交接清单/);
    expect(p).toMatch(/来源提交人：example_lead/);
    expect(p).toMatch(/来源提交人.*即为负责人|来源提交人即为负责人/);
    expect(p).toMatch(/禁止.*整表.*待业务确认|有来源提交人时禁止/);
    expect(p).toMatch(/补充说明|未提供异常项|保持原表述/);
  });

  it("empty body → fill prompt asking to补齐", () => {
    const p = buildContinueInAssistantFillUserPrompt({
      kind: "personal_daily",
      period: "2026-11-13",
      title: "飞书写报",
    });
    expect(p).toMatch(/正文为空|暂无正文|补齐|补充/);
    expect(p).toMatch(/本期进展|进展/);
  });

  it("resolveContinueInAssistantLoad maps row + prefers fetched body", () => {
    const withListBody = resolveContinueInAssistantLoad({
      report_id: "wr1",
      report_kind: "personal_daily",
      period: "2026-11-13",
      title: "飞书写报 2026-11-13",
      body_md: "## 本期进展\nlist body\n",
      status: "draft",
    });
    expect(withListBody.kind).toBe("personal_daily");
    expect(withListBody.period).toBe("2026-11-13");
    expect(withListBody.bodyMd).toContain("list body");
    expect(withListBody.hasBody).toBe(true);
    expect(withListBody.mode).toBe("analyze");

    const fetchedWins = resolveContinueInAssistantLoad(
      {
        report_id: "wr1",
        report_kind: "personal_daily",
        period: "2026-11-13",
        title: "飞书写报",
        body_md: "",
        status: "draft",
      },
      {
        report_id: "wr1",
        report_kind: "personal_daily",
        period: "2026-11-13",
        title: "飞书写报",
        body_md: "## 本期进展\n- 飞书原文进展\n\n## 问题与风险\n待补录\n",
        status: "draft",
      },
    );
    expect(fetchedWins.bodyMd).toContain("飞书原文进展");
    expect(fetchedWins.mode).toBe("analyze");

    const empty = resolveContinueInAssistantLoad({
      report_id: "wr2",
      report_kind: "personal_daily",
      period: "2026-11-13",
      title: "空稿",
      body_md: "  ",
      status: "draft",
    });
    expect(empty.hasBody).toBe(false);
    expect(empty.mode).toBe("fill");
  });
});
