import {
  CANONICAL_REPORT_SCHEMA,
  accumulateWorkReportDraft,
  applyCrossPeriodDisposition,
  applyGapReply,
  blockingFinalizeReasons,
  buildFinalizeChecklist,
  composeCanonicalBodyMd,
  defaultWorkReportTitle,
  detectCrossPeriodDisposition,
  detectWorkReportGaps,
  extractOpenCrossPeriodHints,
  extractSection,
  collectRawOpenCrossPeriodHintStrings,
  formatCrossPeriodNagMessage,
  formatOpenCrossItemsAsNumberedAsks,
  mergeCrossPeriodOpenItems,
  formatPeriodZh,
  inferAskedSectionFromAssistant,
  isTrivialNoneReply,
  mapNumberedAnswersToSections,
  mergeWorkReportBodyPreserve,
  nextCanonicalAskHints,
  nextGapQuestions,
  normalizeHermesConfirmNoise,
  normalizeWorkReportAssistantMarkdown,
  parseHermesConfirmMarkdown,
  isFinalizeCtaLine,
  isMetaDiscourseLine,
  polishWorkReportBody,
  resolveWorkReportDraftFromHermes,
  sanitizeHermesWorkReportReply,
  sanitizeWorkReportTitle,
  scrubCarryoverFromProgressBody,
  splitProgressAndCarryover,
  structureWorkReportNl,
} from "../workReportStructure";

describe("formatPeriodZh / defaultWorkReportTitle", () => {
  it("maps ISO week to Chinese month-week display (not W46)", () => {
    expect(formatPeriodZh("2026-W46")).toBe("2026年11月第2周");
    expect(formatPeriodZh("2026-W45")).toBe("2026年11月第1周");
    expect(formatPeriodZh("2026-W44")).toBe("2026年10月第4周");
    expect(formatPeriodZh("2026-11-11")).toBe("2026年11月11日");
    expect(formatPeriodZh("2026-11")).toBe("2026年11月");
    expect(defaultWorkReportTitle("personal_weekly", "2026-W46")).toBe(
      "个人周报 · 2026年11月第2周",
    );
    expect(defaultWorkReportTitle("dept_weekly", "2026-W46", "财务部")).toBe(
      "财务部周报 · 2026年11月第2周",
    );
    expect(defaultWorkReportTitle("personal_daily", "2026-11-11")).toBe(
      "个人日报 · 2026年11月11日",
    );
  });
});

describe("canonical schema", () => {
  it("lists required sections with ask order", () => {
    expect(CANONICAL_REPORT_SCHEMA.some((s) => s.id === "progress" && s.required)).toBe(true);
    expect(CANONICAL_REPORT_SCHEMA.find((s) => s.id === "notes")?.required).toBe(false);
    const body = composeCanonicalBodyMd({
      progress: "完成对账",
      risk: "无",
      cross: "跟进税务",
    });
    expect(body).toContain("## 本期进展");
    expect(body).toContain("跟进税务");
    expect(nextCanonicalAskHints(["「问题与风险」尚未填写（可写「无」）"], 1)).toHaveLength(1);
  });
});

describe("structureWorkReportNl", () => {
  it("builds standard sections and reports gaps for empty NL", () => {
    const out = structureWorkReportNl({
      report_kind: "personal_daily",
      period: "2026-10-29",
      nl: "",
    });
    expect(out.body_md).toContain("## 本期进展");
    expect(out.body_md).toContain("## 跨期/待办");
    expect(out.gaps.length).toBeGreaterThan(0);
    expect(out.gaps.some((g) => g.includes("本期进展") || g.includes("补录"))).toBe(true);
  });

  it("puts NL into 本期进展 without inventing other sections", () => {
    const out = structureWorkReportNl({
      report_kind: "personal_weekly",
      period: "2026-W44",
      nl: "完成了凭证核对与资金周报",
    });
    expect(out.body_md).toContain("完成了凭证核对与资金周报");
    expect(out.body_md).toMatch(/## 问题与风险\n（待补录）/);
  });
});

describe("detectWorkReportGaps", () => {
  it("asks for period when missing", () => {
    const gaps = detectWorkReportGaps({
      report_kind: "personal_monthly",
      period: "",
      body_md: "## 本期进展\nok\n\n## 问题与风险\n无\n\n## 跨期/待办\n无\n\n## 备注\n无\n",
      nl: "ok",
    });
    expect(gaps.some((g) => g.includes("周期"))).toBe(true);
  });
});

describe("mergeCrossPeriodOpenItems", () => {
  it("merges same matter across days and keeps latest progress (+ optional 较上期)", () => {
    const merged = mergeCrossPeriodOpenItems([
      {
        period: "2026-11-10",
        text: "退伙协议本周内邀约在职合伙人签署",
      },
      {
        period: "2026-11-11",
        text: "退伙协议待两位合伙人签署，已发文催办",
      },
      {
        period: "2026-11-10",
        text: "汇报助理继续跟进周报/飞书能力",
      },
      {
        period: "2026-11-11",
        text: "汇报助理：周报确认稿联调中",
      },
      {
        period: "2026-11-09",
        text: "资金计划表待财务确认",
      },
    ]);
    expect(merged).toHaveLength(3);
    const topics = merged.map((m) => m.topic);
    expect(topics.filter((t) => /退伙协议/.test(t))).toHaveLength(1);
    expect(topics.filter((t) => /汇报助理/.test(t))).toHaveLength(1);
    expect(topics.filter((t) => /资金计划/.test(t))).toHaveLength(1);

    const exit = merged.find((m) => /退伙协议/.test(m.topic))!;
    expect(exit.latestPeriod).toBe("2026-11-11");
    expect(exit.latestText).toContain("已发文催办");
    expect(exit.latestText).not.toContain("本周内");
    expect(exit.previousText).toMatch(/本周内邀约|在职合伙人/);
    expect(exit.displayLine).toMatch(/最新|2026-11-11/);
    expect(exit.displayLine).toMatch(/较上期/);
    expect(exit.displayLine).toContain("已发文催办");
  });

  it("splits multi-bullet sections then merges by matter", () => {
    const merged = mergeCrossPeriodOpenItems([
      {
        period: "2026-11-10",
        text: "- 退伙协议本周内邀约签署\n- 汇报助理继续跟进周报",
      },
      {
        period: "2026-11-11",
        text: "- 退伙协议待签署完成\n- 汇报助理联调飞书推送",
      },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged.every((m) => m.latestPeriod === "2026-11-11")).toBe(true);
  });

  it("merges 签署邀约 variants from same-day duplicate drafts", () => {
    const merged = mergeCrossPeriodOpenItems([
      {
        period: "2026-11-12",
        text: "签署邀约跟进未结，下期重点：继续跟进在职合伙人签署邀约",
      },
      {
        period: "2026-11-12",
        text: "在职合伙人签署邀约仍在跟进（上期第2项），下期重点：下周一前完成在职合伙人签署邀约",
      },
      {
        period: "2026-11-12",
        text: "明日重点：跟进签署邀约名单",
      },
    ]);
    expect(merged.length).toBe(1);
    expect(merged[0].topic).toMatch(/签署邀约|在职合伙人/);
  });
});

describe("extractOpenCrossPeriodHints", () => {
  it("surfaces open 跨期/待办 from drafts", () => {
    const hints = extractOpenCrossPeriodHints(
      [
        {
          title: "上周日报",
          status: "draft",
          report_kind: "personal_daily",
          period: "2026-10-22",
          body_md: "## 本期进展\nx\n\n## 跨期/待办\n跟进税务咨询回复\n\n## 备注\n",
        },
        {
          title: "已交",
          status: "submitted",
          report_kind: "personal_daily",
          body_md: "## 跨期/待办\n不应出现\n",
        },
      ],
      { now: new Date(2026, 10, 12, 12, 0, 0) },
    );
    expect(hints.length).toBe(1);
    expect(hints[0]).toContain("税务咨询");
  });

  it("dedupes same matter across daily periods and prefers latest wording", () => {
    const hints = extractOpenCrossPeriodHints(
      [
        {
          title: "个人日报",
          status: "finalized",
          report_kind: "personal_daily",
          period: "2026-11-10",
          body_md:
            "## 本期进展\nx\n\n## 跨期/待办\n- 退伙协议本周内邀约在职合伙人签署\n- 汇报助理继续跟进周报/飞书\n\n## 备注\n",
        },
        {
          title: "个人日报",
          status: "finalized",
          report_kind: "personal_daily",
          period: "2026-11-11",
          body_md:
            "## 本期进展\nx\n\n## 跨期/待办\n- 退伙协议待两位合伙人签署，已发文催办\n- 汇报助理：周报确认稿联调中\n\n## 备注\n",
        },
      ],
      { now: new Date(2026, 10, 12, 12, 0, 0) },
    );
    expect(hints.length).toBe(2);
    expect(hints.filter((h) => /退伙协议/.test(h))).toHaveLength(1);
    expect(hints.filter((h) => /汇报助理/.test(h))).toHaveLength(1);
    expect(hints.some((h) => h.includes("已发文催办"))).toBe(true);
    const exitLine = hints.find((h) => /退伙协议/.test(h)) || "";
    expect(exitLine).toMatch(/最新（2026-11-11）：[^\n]*已发文催办/);
    expect(exitLine).not.toMatch(/最新（[^）]+）：[^\n]*本周内邀约/);
  });

  it("skips weekly hints while still inside that ISO week; includes after week ends", () => {
    const reports = [
      {
        title: "个人周报 · W46",
        status: "finalized",
        report_kind: "personal_weekly" as const,
        period: "2026-W46",
        body_md: "## 本期进展\nx\n\n## 跨期/待办\n跟进竞品财报拆解\n\n## 备注\n",
      },
      {
        title: "部门周报 · W46",
        status: "finalized",
        report_kind: "dept_weekly" as const,
        period: "2026-W46",
        body_md: "## 本期进展\nx\n\n## 跨期/待办\n部门预算复核\n\n## 备注\n",
      },
      {
        title: "个人日报",
        status: "finalized",
        report_kind: "personal_daily" as const,
        period: "2026-11-11",
        body_md: "## 本期进展\nx\n\n## 跨期/待办\n昨日未结事项\n\n## 备注\n",
      },
      {
        title: "今日日报",
        status: "draft",
        report_kind: "personal_daily" as const,
        period: "2026-11-12",
        body_md: "## 本期进展\nx\n\n## 跨期/待办\n今日同日不应提醒\n\n## 备注\n",
      },
    ];
    const stillInW46 = extractOpenCrossPeriodHints(reports, {
      now: new Date(2026, 10, 12, 15, 0, 0), // Thu Nov 12 2026 = W46
    });
    expect(stillInW46.some((h) => h.includes("竞品财报"))).toBe(false);
    expect(stillInW46.some((h) => h.includes("部门预算"))).toBe(false);
    expect(stillInW46.some((h) => h.includes("昨日未结"))).toBe(true);
    expect(stillInW46.some((h) => h.includes("今日同日"))).toBe(false);

    const nextWeek = extractOpenCrossPeriodHints(reports, {
      now: new Date(2026, 10, 16, 9, 0, 0), // Mon Nov 16 2026 = W47
    });
    expect(nextWeek.some((h) => h.includes("竞品财报"))).toBe(true);
    expect(nextWeek.some((h) => h.includes("部门预算"))).toBe(true);
  });
});

describe("collectRawOpenCrossPeriodHintStrings", () => {
  it("keeps multi-day raw hints unmerged and does not hard-truncate items", () => {
    const longItem =
      "退伙协议待两位合伙人签署，已发文催办，并同步法务核对条款细节与签署顺序安排，确保本周闭环";
    const raw = collectRawOpenCrossPeriodHintStrings(
      [
        {
          title: "个人日报",
          status: "finalized",
          report_kind: "personal_daily",
          period: "2026-11-10",
          body_md: `## 本期进展\nx\n\n## 跨期/待办\n- 退伙协议本周内邀约在职合伙人签署\n- 汇报助理继续跟进周报/飞书\n\n## 备注\n`,
        },
        {
          title: "个人日报",
          status: "finalized",
          report_kind: "personal_daily",
          period: "2026-11-11",
          body_md: `## 本期进展\nx\n\n## 跨期/待办\n- ${longItem}\n- 汇报助理：周报确认稿联调中\n\n## 备注\n`,
        },
      ],
      { now: new Date(2026, 10, 12, 12, 0, 0), limit: 12 },
    );
    expect(raw.length).toBeGreaterThanOrEqual(3);
    expect(raw.some((h) => h.includes("2026-11-10") && h.includes("退伙协议"))).toBe(true);
    expect(raw.some((h) => h.includes("2026-11-11") && h.includes(longItem))).toBe(true);
    expect(raw.every((h) => !h.includes("【") || !/最新（/.test(h))).toBe(true);
  });
});

describe("formatCrossPeriodNagMessage", () => {
  it("always names 1–3 open items with snippets (no vague-only short nag)", () => {
    const msg = formatCrossPeriodNagMessage([
      "【退伙协议】最新（2026-11-10）：本周内邀约在职合伙人签署",
      "【汇报助理】最新（2026-11-10）：继续跟进周报/飞书",
      "【海南事项】最新（2026-11-09）：推进中",
      "多余第四条不应出现",
    ]);
    expect(msg).toContain("退伙协议");
    expect(msg).toContain("汇报助理");
    expect(msg).toContain("海南事项");
    expect(msg).not.toContain("多余第四条");
    expect(msg).not.toMatch(/^提醒：仍有未结跨期事项，可在对话里一并说明。$/);
    expect(msg).toMatch(/仍阻塞|已解决|有变化/);
    expect(msg).toContain("编号问项");
    expect(msg).toContain("1. ");
    expect(formatOpenCrossItemsAsNumberedAsks(["A", "B"])).toMatch(/^1\.\s*【?A/);
  });

  it("merges raw per-day hints into matter-level nag + numbered asks", () => {
    const msg = formatCrossPeriodNagMessage(
      [
        "2026-11-10 · 个人日报：退伙协议本周内邀约在职合伙人签署；汇报助理继续跟进周报",
        "2026-11-11 · 个人日报：退伙协议待签署完成，已发文催办；汇报助理联调飞书",
      ],
      { mergeByMatter: true },
    );
    expect(msg).toMatch(/按事项|归并|最新进度/);
    expect(msg).toMatch(/\d\.\s*【?退伙协议/);
    expect(msg).toMatch(/\d\.\s*【?汇报助理/);
    expect(msg).not.toMatch(/1\..*2026-11-10.*\n2\..*2026-11-11/);
    expect(msg).toContain("已发文催办");
    expect(msg).toMatch(/仍阻塞|已解决|有何变化/);
  });
});

describe("finalize quality gate", () => {
  const complete = `## 本期进展
完成对账

## 问题与风险
无

## 跨期/待办
明日重点：跟进税务回函

## 备注
无
`;

  it("blocks when progress or period missing", () => {
    const reasons = blockingFinalizeReasons({
      period: "",
      body_md: complete,
      report_kind: "personal_daily",
    });
    expect(reasons.some((r) => r.includes("周期"))).toBe(true);

    const reasons2 = blockingFinalizeReasons({
      period: "2026-10-29",
      body_md: "## 本期进展\n（待补录）\n\n## 问题与风险\n无\n\n## 跨期/待办\n明日重点：A\n",
      report_kind: "personal_daily",
    });
    expect(reasons2.some((r) => r.includes("进展") || r.includes("硬拦"))).toBe(true);
  });

  it("blocks when risk/cross empty or progress/cross bare 无", () => {
    const body = `## 本期进展
ok

## 问题与风险
（待补录）

## 跨期/待办
（待补录）

## 备注
无
`;
    const list = buildFinalizeChecklist({
      period: "2026-10-29",
      body_md: body,
      report_kind: "personal_daily",
    });
    expect(list.find((c) => c.key === "risk")?.ok).toBe(false);
    expect(list.find((c) => c.key === "cross")?.ok).toBe(false);
    expect(
      blockingFinalizeReasons({
        period: "2026-10-29",
        body_md: body,
        report_kind: "personal_daily",
      }).length,
    ).toBeGreaterThan(0);

    const bareNone = blockingFinalizeReasons({
      period: "2026-10-29",
      body_md: `## 本期进展\n无\n\n## 问题与风险\n无\n\n## 跨期/待办\n无\n`,
      report_kind: "personal_daily",
    });
    expect(bareNone.some((r) => r.includes("进展"))).toBe(true);
    expect(bareNone.some((r) => r.includes("跨期"))).toBe(true);
  });

  it("passes when risk is 无 and cross has next-step substance", () => {
    const reasons = blockingFinalizeReasons({
      period: "2026-10-29",
      body_md: complete,
      report_kind: "personal_daily",
    });
    expect(reasons).toEqual([]);
  });

  it("blocks weekly cross with intra-week open todos; passes next-period phrasing", () => {
    const bad = `## 本期进展
完成竞品半年报汇析

## 问题与风险
无

## 跨期/待办
- 本周四（11/13）前完成在职合伙人签署邀约

## 备注
无
`;
    const blocked = blockingFinalizeReasons({
      period: "2026-W46",
      body_md: bad,
      report_kind: "personal_weekly",
    });
    expect(blocked.some((r) => r.includes("本周") || r.includes("下期"))).toBe(true);

    const good = bad.replace(
      "本周四（11/13）前完成在职合伙人签署邀约",
      "下期重点：下周一前完成在职合伙人签署邀约",
    );
    expect(
      blockingFinalizeReasons({
        period: "2026-W46",
        body_md: good,
        report_kind: "dept_weekly",
      }),
    ).toEqual([]);
  });

  it("polish strips meta discourse from notes", () => {
    const raw = `## 本期进展
完成竞品半年报汇析

## 问题与风险
无

## 跨期/待办
下期重点：专项汇报

## 备注
（已下沉日常基础事项 3 条，详见过滤对照）
- 各条均为结果导向，无需改写
- 素材已按负责人主线合并，请确认后点击定稿
重组说明：成员同主题已归并，软主题保留。
请确认后点击「定稿」或回复「定稿」
`;
    const out = polishWorkReportBody(raw);
    expect(out).not.toContain("过滤对照");
    expect(out).not.toContain("无需改写");
    expect(out).not.toContain("素材已按");
    expect(out).not.toContain("重组说明");
    // body_md 四节内仍剥定稿 CTA；展示气泡另由 normalize 保留
    expect(out).not.toContain("请确认后点击");
    expect(out).toContain("完成竞品半年报汇析");
  });

  it("isMetaDiscourseLine whitelists short finalize CTA; strips 重组说明", () => {
    expect(isFinalizeCtaLine("请确认后点击「定稿」或回复「定稿」")).toBe(true);
    expect(isFinalizeCtaLine("请确认后点击定稿")).toBe(true);
    expect(isFinalizeCtaLine("请确认；无误请点「定稿」，或回复「定稿」。")).toBe(true);
    expect(isMetaDiscourseLine("请确认后点击「定稿」或回复「定稿」")).toBe(false);
    expect(isMetaDiscourseLine("请确认后点击定稿")).toBe(false);
    expect(isMetaDiscourseLine("重组说明：成员同主题已归并，软主题保留。")).toBe(true);
    expect(isMetaDiscourseLine("风格评估：各条均为结果导向，无需改写。")).toBe(true);
    expect(isMetaDiscourseLine("素材已按负责人主线合并，请确认后点击定稿")).toBe(true);
  });

  it("isMetaDiscourseLine strips 自检/待补/不影响定稿 coaching (not 待补录 placeholder)", () => {
    expect(
      isMetaDiscourseLine(
        "待补量化数据（不影响定稿，可后续补充）：现金流异常项数量与涉及金额",
      ),
    ).toBe(true);
    expect(
      isMetaDiscourseLine(
        "自检：四节齐备；风险条均带影响表述；跨期条目无「本周内」类本期未结口吻。",
      ),
    ).toBe(true);
    expect(isMetaDiscourseLine("待补充：异常项数/金额")).toBe(true);
    expect(isMetaDiscourseLine("缺量化，请补数后再润色")).toBe(true);
    expect(isMetaDiscourseLine("可后续补充异常项数")).toBe(true);
    expect(isMetaDiscourseLine("（待补录）")).toBe(false);
    expect(isMetaDiscourseLine("下期重点：跟进税务回函")).toBe(false);
  });

  it("polish/parse strips 自检/待补 from confirm notes (展示与 save_draft)", () => {
    const dirty = `<!-- orientg:work_report_confirm -->
## 本期进展
- 项目现金流周滚测完成，异常项输出清单

## 问题与风险
无

## 跨期/待办
- 下期重点：管理层专项汇报

## 备注
- 待补量化数据（不影响定稿，可后续补充）：现金流异常项数量与涉及金额、跨期各项责任人
自检：四节齐备；风险条均带影响表述；进展与后续已拆分。
`;
    const polished = polishWorkReportBody(dirty);
    expect(polished).toContain("项目现金流周滚测");
    expect(polished).not.toMatch(/待补量化|不影响定稿|可后续补充/);
    expect(polished).not.toMatch(/自检[：:]/);
    // 空备注落「无」；不得残留待补量化/自检旁白
    expect(extractSection(polished, "备注").trim()).toBe("无");
    expect(extractSection(polished, "备注")).not.toMatch(
      /待补量化|待补充|自检[：:]|不影响定稿|可后续补充|待补录/,
    );

    const next = resolveWorkReportDraftFromHermes({
      report_kind: "dept_weekly",
      period: "2026-W46",
      currentBody: "## 本期进展\n- 旧\n\n## 问题与风险\n无\n\n## 跨期/待办\n- A\n",
      userText: "按建议润色整份",
      assistantReply: dirty,
    });
    expect(next).toContain("项目现金流周滚测");
    expect(extractSection(next, "备注")).not.toMatch(
      /待补量化|待补充|自检[：:]|不影响定稿|可后续补充/,
    );

    const shown = normalizeWorkReportAssistantMarkdown(dirty);
    expect(shown).not.toMatch(/待补量化|自检[：:]|不影响定稿/);
  });

  it("isMetaDiscourseLine strips 补充说明/未提供异常项/保持原表述 process narration", () => {
    expect(
      isMetaDiscourseLine("补充说明：未提供异常项数/金额，保持原表述。"),
    ).toBe(true);
    expect(
      isMetaDiscourseLine("补充说明：用户未补充量化，各节保持原表述。"),
    ).toBe(true);
    expect(isMetaDiscourseLine("未提供异常项，保持原表述")).toBe(true);
    expect(
      isMetaDiscourseLine("税务回函：下周三前跟进（负责人：fin_pro01_member02）"),
    ).toBe(false);
  });

  it("isMetaDiscourseLine strips 已按建议润色/润色要点/三节齐备/无备注节 process narration", () => {
    expect(
      isMetaDiscourseLine(
        "已按建议润色整份（采纳结果导向表述与下期重点改写）；「润色要点」那条已从跨期节删除，无备注节。",
      ),
    ).toBe(true);
    expect(
      isMetaDiscourseLine(
        "三节齐备、跨期条目均为下期重点，无本期内未结口吻，可点「定稿」",
      ),
    ).toBe(true);
    expect(isMetaDiscourseLine("四节齐备，自检通过。确认稿如下：")).toBe(true);
    expect(isMetaDiscourseLine("润色要点：进展改为结果导向，备注节已删除")).toBe(
      true,
    );
    expect(isMetaDiscourseLine("无备注节")).toBe(true);
    expect(
      isMetaDiscourseLine(
        "**定稿前可补充（不强制）** 税务回函的阻塞方——补充后稿子更实；不补充也可定稿。",
      ),
    ).toBe(true);
    // 业务事实不得误伤（文档「齐备」≠「三节齐备」）
    expect(
      isMetaDiscourseLine(
        "退伙协议及相关分配、变更决议文档齐备：非在职合伙人签字全部收集完成",
      ),
    ).toBe(false);
    expect(
      isMetaDiscourseLine("下期重点：竞品财报拆解列为跨期未结项"),
    ).toBe(false);
  });

  it("isMetaDiscourseLine strips 这是周报确认稿 / 可直接点定稿 mixed in sections", () => {
    expect(
      isMetaDiscourseLine("这是周报确认稿，可直接点定稿或回复「定稿」。"),
    ).toBe(true);
    expect(isMetaDiscourseLine("这是周报确认稿")).toBe(true);
    expect(isMetaDiscourseLine("可直接点定稿")).toBe(true);
    expect(
      isMetaDiscourseLine("- 这是周报确认稿，可直接点定稿…"),
    ).toBe(true);
    expect(
      isMetaDiscourseLine(
        "税务回函：下周三前跟进（负责人：example_lead）",
      ),
    ).toBe(false);
  });

  it("polish strips 这是周报确认稿旁白 from 跨期 section", () => {
    const dirty = `<!-- orientg:work_report_confirm -->
## 本期进展
- 竞品半年报口径对齐完成

## 问题与风险
无

## 跨期/待办
- 退伙协议：下周一前完成邀约（负责人：example_lead）
- 这是周报确认稿，可直接点定稿或回复「定稿」。

## 备注
无
`;
    const polished = polishWorkReportBody(dirty);
    expect(extractSection(polished, "跨期/待办")).toContain("退伙协议");
    expect(extractSection(polished, "跨期/待办")).toContain("负责人：example_lead");
    expect(polished).not.toMatch(/这是周报确认稿|可直接点定稿/);
  });

  it("polish/parse strips 润色操作回执 from 跨期 (live dept weekly fixture)", () => {
    const dirty = `<!-- orientg:work_report_confirm -->
## 本期进展
- 竞品半年报口径对齐完成，KR跟踪台账更新至本期口径

## 问题与风险
- 应付对账差异项未结，延迟将影响账务关闭节奏

## 跨期/待办
- 退伙协议在职合伙人签署：下周一前完成邀约，决定协议最终生效
- 税务回函：下周三前完成跟进
- 已按建议润色整份（采纳结果导向表述与下期重点改写）；「润色要点」那条已从跨期节删除，无备注节。
- 三节齐备、跨期条目均为下期重点，无本期内未结口吻，可点「定稿」
润色要点：进展条目改为结果导向表述，备注节已删除，未写入自检或待补旁白。

## 备注
无
`;
    const polished = polishWorkReportBody(dirty);
    expect(polished).toContain("竞品半年报口径对齐");
    expect(extractSection(polished, "跨期/待办")).toContain("退伙协议");
    expect(extractSection(polished, "跨期/待办")).toContain("税务回函");
    expect(polished).not.toMatch(/已按建议润色|润色要点|三节齐备|四节齐备|无备注节/);
    expect(extractSection(polished, "跨期/待办")).not.toMatch(
      /可点[「"']?定稿|已从跨期节删除|未写入自检/,
    );

    const next = resolveWorkReportDraftFromHermes({
      report_kind: "dept_weekly",
      period: "2026-W46",
      currentBody:
        "## 本期进展\n- 旧\n\n## 问题与风险\n无\n\n## 跨期/待办\n- A\n",
      userText: "按建议润色整份；另外把润色要点那条去掉",
      assistantReply: dirty,
    });
    expect(extractSection(next, "跨期/待办")).toContain("下周一前");
    expect(next).not.toMatch(/已按建议润色|润色要点|三节齐备|无备注节/);

    const shown = normalizeWorkReportAssistantMarkdown(dirty);
    expect(shown).not.toMatch(/已按建议润色|润色要点|三节齐备|无备注节/);
    // 纯短 CTA 仍可留在气泡末尾（四节外）
    const withCta = `${dirty.trim()}\n\n可点「定稿」`;
    const shownCta = normalizeWorkReportAssistantMarkdown(withCta);
    expect(shownCta).toMatch(/可点[「"']?定稿/);
    expect(shownCta).not.toMatch(/已按建议润色|三节齐备/);
  });

  it("polish drops doc_chunk lines", () => {
    const raw = `## 本期进展
完成对账
[doc_chunk id=x]

## 问题与风险
无

## 跨期/待办
明日重点：复核

## 备注
无
`;
    const out = polishWorkReportBody(raw);
    expect(out).not.toMatch(/doc_chunk/);
    expect(out).toContain("完成对账");
  });

  it("polish strips weekly synth source crumbs (### / dates / 个人日报)", () => {
    const raw = `## 本期进展
-
2026

### 2026-11-10 · 个人日报2026
11-10 ·个人日报2026
11-10
退伙协议及相关分配、变更决议文档：非在职合伙人签字全部收集完成
汇报助理：完成功能要求与基础 UI

## 问题与风险
2026-11-10 ·个人日报2026
11-10
无

## 跨期/待办
### 2026-11-10 ·个人日报2026
退伙协议：本周内邀约在职合伙人签署

## 备注
无
`;
    const out = polishWorkReportBody(raw);
    expect(out).not.toMatch(/###/);
    expect(out).not.toMatch(/个人日报/);
    expect(out).not.toMatch(/(^|\n)\s*-?\s*2026\s*(\n|$)/);
    expect(out).not.toMatch(/(^|\n)\s*-?\s*11-10\s*(\n|$)/);
    expect(out).not.toMatch(/11-10\s*[·•]/);
    expect(out).toContain("退伙协议");
    expect(out).toContain("汇报助理");
  });

  it("polish strips live seed labels like 2026-11-11 · 个人日报 2026-11-11 / 11-11 / 个人日报 2026", () => {
    const raw = `## 本期进展
### 2026-11-11 · 个人日报 2026-11-11
2026-11-11 · 个人日报 2026
个人日报 2026
11-11
- 退伙协议及相关分配、变更决议文档：非在职合伙人签字全部收集完成
### 2026-11-10 · 个人日报 2026-11-10
- 汇报助理：完成功能要求与基础 UI

## 问题与风险
2026-11-11 · 个人日报 2026-11-11
11-11
暂无

## 跨期/待办
### 2026-11-11 · 个人日报 2026-11-11
- 退伙协议：本周内邀约在职合伙人签署

## 备注
无
`;
    const out = polishWorkReportBody(raw);
    expect(out).not.toMatch(/###/);
    expect(out).not.toMatch(/个人日报/);
    expect(out).not.toMatch(/(^|\n)\s*-?\s*11-11\s*(\n|$)/);
    expect(out).not.toMatch(/2026-11-11\s*[·•]/);
    expect(out).toContain("退伙协议");
    expect(out).toContain("汇报助理");
    expect(extractSection(out, "问题与风险")).toMatch(/暂无|无/);
  });

  it("polish strips dept per-person blocks (username · period · 个人周报)", () => {
    const raw = `## 本期进展
### example_lead · 2026-W46 · 个人周报 2026
example_lead · 2026-W46 · 个人周报
2026-11-11 · 个人日报 2026
- 负责人推进海南跨境资金专项口径对齐
### fin_pro01_member01 · 2026-W46 · 个人周报
fin_pro01_member01 · 2026-W46 · 成员周报
- 同步海南跨境资金专项材料

## 问题与风险
无

## 跨期/待办
### example_lead · 2026-W46 · 个人周报
- 下周重点：管理层材料

## 备注
无
`;
    const out = polishWorkReportBody(raw);
    expect(out).not.toMatch(/###/);
    expect(out).not.toMatch(/example_lead\s*[·•]/);
    expect(out).not.toMatch(/fin_pro01_member01/);
    expect(out).not.toMatch(/个人日报|个人周报|成员周报/);
    expect(out).toContain("海南跨境资金专项");
  });

  it("polish keeps soft theme headings (### / **topic**) while still stripping source crumbs", () => {
    const raw = `## 本期进展
### 退伙协议与合伙企业治理
- 非在职合伙人签字全部收集完成
**财务与资金计划**
- 确定往来账平账与贷款回流口径
### 2026-11-11 · 个人日报 2026-11-11
- 不应保留来源标签行
### example_lead · 2026-W46 · 个人周报
- 按人分块须剥

## 问题与风险
无

## 跨期/待办
- 下期重点：在职合伙人签署

## 备注
（基础事项已下沉 2 条，详见过滤对照）
`;
    const out = polishWorkReportBody(raw);
    expect(out).toContain("**退伙协议与合伙企业治理**");
    expect(out).toContain("**财务与资金计划**");
    expect(out).toContain("非在职合伙人签字");
    expect(out).not.toMatch(/###/);
    expect(out).not.toMatch(/个人日报|example_lead\s*[·•]|个人周报/);
    expect(out).not.toContain("基础事项已下沉");
    expect(out).not.toContain("过滤对照");
  });

  it("polish demotes misleveled ## soft themes (never same level as section headers)", () => {
    const raw = `## 本期进展
## 退伙协议与合伙企业治理
- 非在职合伙人签字全部收集完成
## 财务与资金计划
- 确定往来账平账口径

## 问题与风险
无

## 跨期/待办
- 下期重点：在职合伙人签署

## 备注
无
`;
    const out = polishWorkReportBody(raw);
    expect(out).toMatch(/^## 本期进展$/m);
    expect(out).toMatch(/^## 问题与风险$/m);
    expect(out).toContain("**退伙协议与合伙企业治理**");
    expect(out).toContain("**财务与资金计划**");
    expect(out).not.toMatch(/^## 退伙协议/m);
    expect(out).not.toMatch(/^## 财务与资金计划/m);
    const themeLines = out
      .split("\n")
      .map((ln) => ln.trim())
      .filter((ln) => /退伙协议|财务与资金/.test(ln));
    expect(themeLines).toEqual([
      "**退伙协议与合伙企业治理**",
      "**财务与资金计划**",
    ]);
  });

  it("polish repairs asymmetric soft-theme bold (*foo** / **foo*) and strips W46 draft crumb", () => {
    const raw = `## 本期进展
*退伙协议与合伙企业治理**
- 非在职合伙人签字全部收集完成
**资金与账务口径*
- 确定往来账平账口径
部门周报2026-W46草稿

## 问题与风险
无

## 跨期/待办
- 下期重点：在职合伙人签署

## 备注
无
`;
    const out = polishWorkReportBody(raw);
    expect(out).toContain("**退伙协议与合伙企业治理**");
    expect(out).toContain("**资金与账务口径**");
    const themeLines = out
      .split("\n")
      .map((ln) => ln.trim())
      .filter((ln) => /退伙协议|资金与账务/.test(ln));
    expect(themeLines).toEqual([
      "**退伙协议与合伙企业治理**",
      "**资金与账务口径**",
    ]);
    expect(out).not.toContain("部门周报2026-W46草稿");
    expect(out).not.toMatch(/W46/);
  });

  it("sanitizeWorkReportTitle scrubs ISO-week / glued draft dirt", () => {
    expect(
      sanitizeWorkReportTitle("部门周报2026-W46草稿", "dept_weekly", "2026-W46", "财务部"),
    ).toBe("财务部周报 · 2026年11月第2周");
    expect(sanitizeWorkReportTitle("W46周报", "personal_weekly", "2026-W46")).toBe(
      "个人周报 · 2026年11月第2周",
    );
    expect(
      sanitizeWorkReportTitle(
        "财务部周报 · 2026年11月第2周",
        "dept_weekly",
        "2026-W46",
        "财务部",
      ),
    ).toBe("财务部周报 · 2026年11月第2周");
  });
});

describe("cross period disposition", () => {
  it("writes three-state into 跨期/待办", () => {
    const base = structureWorkReportNl({
      report_kind: "personal_daily",
      period: "2026-10-29",
      nl: "进展A",
    }).body_md;
    const next = applyCrossPeriodDisposition(base, "still_blocked", "等税局回函");
    expect(next).toContain("仍阻塞");
    expect(next).toContain("等税局回函");
  });
});

describe("gap reply + next questions", () => {
  it("applies gap reply into risk section", () => {
    const base = structureWorkReportNl({
      report_kind: "personal_daily",
      period: "2026-10-29",
      nl: "有进展",
    }).body_md;
    const next = applyGapReply(base, "「问题与风险」尚未填写（可写「无」）", "无");
    expect(next).toMatch(/## 问题与风险\n无/);
  });

  it("returns at most 2 next questions", () => {
    expect(nextGapQuestions(["a", "b", "c", "d"], 2)).toEqual(["a", "b"]);
    expect(nextGapQuestions(["a", "b", "c", "d"])).toEqual(["a", "b", "c", "d"]);
  });
});

describe("accumulate draft / RAG contamination guard", () => {
  it("treats 无 as trivial none", () => {
    expect(isTrivialNoneReply("无")).toBe(true);
    expect(isTrivialNoneReply("签署了合同")).toBe(false);
  });

  it("infers asked section from assistant follow-up", () => {
    expect(inferAskedSectionFromAssistant("有何问题与风险？没有请说「无」")).toBe(
      "问题与风险",
    );
    expect(inferAskedSectionFromAssistant("先说说本期做成了什么？")).toBe("本期进展");
    expect(
      inferAskedSectionFromAssistant(
        "问题与风险已记录。接下来：有没有跨期事项或下期待办？",
      ),
    ).toBe("跨期/待办");
    expect(
      inferAskedSectionFromAssistant(
        "跨期/待办已记录。最后两项可选：1.有没有需要他人协助的事项？",
      ),
    ).toBe("需协助");
    expect(
      inferAskedSectionFromAssistant(
        "已根据你的说明更新「跨期/待办」。可继续说本期进展。",
      ),
    ).toBe("本期进展");
    expect(
      inferAskedSectionFromAssistant(
        "开始写今日日报（周期 2026-11-03）。先说说本期做成了什么；我会一次性问齐风险/跨期/需协助等缺项，你可编号一并答。",
      ),
    ).toBe("本期进展");
  });

  it("splits completed vs 后续 into progress / cross", () => {
    const { progress, cross } = splitProgressAndCarryover(
      "吴江签署完成，后续还需要约其他人时间签署",
    );
    expect(progress).toContain("吴江签署");
    expect(cross).toMatch(/后续还需要/);
    expect(detectCrossPeriodDisposition("吴江签署完成，后续还需要约其他人时间签署")).toBe(
      null,
    );
    expect(detectCrossPeriodDisposition("已解决")).toBe("resolved");
  });

  it("keeps 完成了… after 后续； semicolon in 进展 (not 跨期)", () => {
    const { progress, cross } = splitProgressAndCarryover(
      "吴江的签署件已收到，并安排了徐总签署，后续要再约其他人签署；完成了竞品半年报汇析",
    );
    expect(progress).toMatch(/吴江的签署件已收到/);
    expect(progress).toMatch(/完成了竞品半年报汇析/);
    expect(progress).not.toMatch(/后续要再约/);
    expect(cross).toMatch(/后续要再约其他人签署/);
    expect(cross).not.toMatch(/竞品/);
  });

  it("splits exact user phrase 「后需要再约其他人进行签署」 (no 续)", () => {
    const { progress, cross } = splitProgressAndCarryover(
      "吴江的签署件收回，并已安排徐总也做了签署，后需要再约其他人进行签署；完成了竞品半年报汇析",
    );
    expect(progress).toMatch(/吴江的签署件收回/);
    expect(progress).toMatch(/徐总/);
    expect(progress).toMatch(/完成了竞品半年报汇析/);
    expect(progress).not.toMatch(/后需要再约/);
    expect(progress).not.toMatch(/再约其他人/);
    expect(cross).toMatch(/后需要再约其他人进行签署/);
    expect(cross).not.toMatch(/竞品/);
  });

  it("scrub moves 「后需要再约」 clause and Hermes 「后续需再约」 out of 进展", () => {
    const userish = `## 本期进展
吴江的签署件收回，并已安排徐总也做了签署，后需要再约其他人进行签署；完成了竞品半年报汇析

## 问题与风险
无

## 跨期/待办
推进海南事项

## 备注
无
`;
    const scrubbed = scrubCarryoverFromProgressBody(userish);
    expect(extractSection(scrubbed, "本期进展")).toMatch(/竞品半年报/);
    expect(extractSection(scrubbed, "本期进展")).not.toMatch(/再约其他人/);
    expect(extractSection(scrubbed, "跨期/待办")).toMatch(/再约其他人/);
    expect(extractSection(scrubbed, "跨期/待办")).toMatch(/海南/);

    const hermesDirty = `## 本期进展
- 吴江的签署件收回，并已安排徐总签署，后续需再约其他相关人员签署
- 完成了竞品半年报汇析

## 问题与风险
无

## 跨期/待办
- 推进海南事项
`;
    const hermesOut = scrubCarryoverFromProgressBody(hermesDirty);
    expect(extractSection(hermesOut, "本期进展")).toMatch(/竞品半年报/);
    expect(extractSection(hermesOut, "本期进展")).not.toMatch(/再约/);
    expect(extractSection(hermesOut, "跨期/待办")).toMatch(/再约/);
    expect(extractSection(hermesOut, "跨期/待办")).toMatch(/海南/);
  });

  it("numbered batch UNION 跨期: 再约签署 + 海南 (does not wipe split)", () => {
    const base = structureWorkReportNl({
      report_kind: "personal_daily",
      period: "2026-11-03",
      nl: "",
    }).body_md;
    const afterProgress = accumulateWorkReportDraft({
      report_kind: "personal_daily",
      period: "2026-11-03",
      currentBody: base,
      userText:
        "吴江的签署件收回，并已安排徐总也做了签署，后需要再约其他人进行签署；完成了竞品半年报汇析",
      askedSection: "本期进展",
      assistantAsk: "先说说本期做成了什么？",
    });
    expect(extractSection(afterProgress, "本期进展")).toMatch(/竞品半年报/);
    expect(extractSection(afterProgress, "跨期/待办")).toMatch(/再约其他人/);

    const afterBatch = accumulateWorkReportDraft({
      report_kind: "personal_daily",
      period: "2026-11-03",
      currentBody: afterProgress,
      userText: "2.无 3.推进海南事项 4.无",
      assistantAsk:
        "请一并补充：2.问题与风险？没有请说「无」 3.跨期/待办的下期重点？ 4.需协助？",
    });
    const cross = extractSection(afterBatch, "跨期/待办");
    expect(cross).toMatch(/再约其他人/);
    expect(cross).toMatch(/海南/);
    expect(extractSection(afterBatch, "问题与风险")).toBe("无");
    expect(extractSection(afterBatch, "本期进展")).toMatch(/竞品半年报/);
  });

  it("resolve Hermes confirm scrub 「后续需再约」 from 进展 into 跨期 UNION", () => {
    const hermesConfirm = `稿件已齐，请确认：

<!-- orientg:work_report_confirm -->

## 本期进展
- 吴江的签署件收回，并已安排徐总签署，后续需再约其他相关人员签署
- 完成了竞品半年报汇析

## 问题与风险
无

## 跨期/待办
- 推进海南事项

## 需协助
无

确认无误后请点「定稿」，或回复「定稿」。`;
    const next = resolveWorkReportDraftFromHermes({
      report_kind: "personal_daily",
      period: "2026-11-03",
      currentBody: "",
      userText: "确认",
      assistantReply: hermesConfirm,
      assistantAsk: "",
    });
    expect(extractSection(next, "本期进展")).toMatch(/竞品半年报/);
    expect(extractSection(next, "本期进展")).not.toMatch(/再约/);
    expect(extractSection(next, "跨期/待办")).toMatch(/再约/);
    expect(extractSection(next, "跨期/待办")).toMatch(/海南/);
  });

  it("splits 签署-后续还需 (hyphen / no punctuation)", () => {
    const hyphen = splitProgressAndCarryover(
      "已收到吴江协议签署-后续还需约其他人完成签署",
    );
    expect(hyphen.progress).toMatch(/吴江.*签署/);
    expect(hyphen.progress).not.toMatch(/后续/);
    expect(hyphen.cross).toMatch(/后续还需约/);

    const glued = splitProgressAndCarryover("吴江签署完成后续还需约其他人完成签署");
    expect(glued.progress).toMatch(/签署完成/);
    expect(glued.progress).not.toMatch(/后续/);
    expect(glued.cross).toMatch(/后续还需约/);
  });

  it("scrub + polish strip 后续 from 本期进展", () => {
    const dirty = `## 本期进展
已收到吴江协议签署-后续还需约其他人完成签署

## 问题与风险
无

## 跨期/待办
约其他人完成签署

## 备注
无
`;
    const out = polishWorkReportBody(dirty);
    expect(extractSection(out, "本期进展")).toMatch(/吴江/);
    expect(extractSection(out, "本期进展")).not.toMatch(/后续/);
    expect(extractSection(out, "跨期/待办")).toMatch(/约其他人/);
  });

  it("maps numbered multi-section answers", () => {
    const mapped = mapNumberedAnswersToSections(
      "1.协议文档 2.竞品半年报 3.无 4.海南事项",
      "",
    );
    expect(mapped?.["本期进展"]).toMatch(/协议文档/);
    expect(mapped?.["本期进展"]).toMatch(/竞品半年报/);
    expect(mapped?.["问题与风险"]).toBe("无");
    expect(mapped?.["跨期/待办"]).toContain("海南");
  });

  it("accumulate splits 后续 out of 本期进展", () => {
    const base = structureWorkReportNl({
      report_kind: "personal_daily",
      period: "2026-11-03",
      nl: "",
    }).body_md;
    const next = accumulateWorkReportDraft({
      report_kind: "personal_daily",
      period: "2026-11-03",
      currentBody: base,
      userText: "吴江签署完成，后续还需要约其他人时间签署",
      askedSection: "本期进展",
      assistantAsk: "先说说本期做成了什么？",
    });
    expect(extractSection(next, "本期进展")).toMatch(/吴江签署/);
    expect(extractSection(next, "本期进展")).not.toMatch(/后续还需要/);
    expect(extractSection(next, "跨期/待办")).toMatch(/后续还需要/);
  });

  it("accumulate keeps 竞品半年报 in 进展 when after 后续；", () => {
    const base = structureWorkReportNl({
      report_kind: "personal_daily",
      period: "2026-11-03",
      nl: "",
    }).body_md;
    const next = accumulateWorkReportDraft({
      report_kind: "personal_daily",
      period: "2026-11-03",
      currentBody: base,
      userText:
        "吴江的签署件已收到，并安排了徐总签署，后续要再约其他人签署；完成了竞品半年报汇析",
      askedSection: "本期进展",
      assistantAsk: "先说说本期做成了什么？",
    });
    const progress = extractSection(next, "本期进展");
    const cross = extractSection(next, "跨期/待办");
    expect(progress).toMatch(/吴江的签署件已收到/);
    expect(progress).toMatch(/竞品半年报/);
    expect(cross).toMatch(/后续要再约其他人签署/);
    expect(cross).not.toMatch(/竞品/);
  });

  it("「无」 only fills risk and never clears 本期进展", () => {
    const base = structureWorkReportNl({
      report_kind: "personal_daily",
      period: "2026-11-03",
      nl: "完成合同签署",
    }).body_md;
    const next = accumulateWorkReportDraft({
      report_kind: "personal_daily",
      period: "2026-11-03",
      currentBody: base,
      userText: "无",
      askedSection: "问题与风险",
      assistantReply: `## 本期进展
无

## 问题与风险
无

## 跨期/待办
无

## 备注
无
`,
    });
    expect(extractSection(next, "本期进展")).toContain("完成合同签署");
    expect(extractSection(next, "问题与风险")).toBe("无");
    expect(extractSection(next, "跨期/待办")).not.toBe("无");
  });

  it("merge preserves progress against all-无 incoming", () => {
    const cur = `## 本期进展
签署完成

## 问题与风险
（待补录）

## 跨期/待办
（待补录）

## 备注
（待补录）
`;
    const inc = `## 本期进展
无

## 问题与风险
无

## 跨期/待办
无

## 备注
无
`;
    const merged = mergeWorkReportBodyPreserve(cur, inc);
    expect(extractSection(merged, "本期进展")).toContain("签署完成");
    expect(extractSection(merged, "问题与风险")).toBe("无");
  });
});

describe("parseHermesConfirmMarkdown → draft (Hermes SoT)", () => {
  const hermesConfirm = `稿件已齐，请确认：

<!-- orientg:work_report_confirm -->

## 本期进展
- 完成竞品财报矩阵核对
- 更新资金周报口径

## 问题与风险
无

## 跨期/待办
- 明日重点：跟进税务咨询回复

## 需协助
无

确认无误后请点「定稿」，或回复「定稿」。`;

  it("parses Hermes confirm block with ## 本期进展 into body_md", () => {
    const parsed = parseHermesConfirmMarkdown(hermesConfirm);
    expect(parsed.hasConfirmBlock).toBe(true);
    expect(parsed.body_md).toContain("## 本期进展");
    expect(parsed.body_md).toContain("竞品财报矩阵核对");
    expect(parsed.body_md).toContain("## 跨期/待办");
    expect(parsed.body_md).toContain("明日重点");
    expect(extractSection(parsed.body_md || "", "问题与风险")).toBe("无");
  });

  it("detects confirm without HTML marker when canonical sections present", () => {
    const reply = `请确认以下结构：

## 本期进展
- 签署完成

## 问题与风险
无

## 跨期/待办
- 下期重点：周报汇总
`;
    const parsed = parseHermesConfirmMarkdown(reply);
    expect(parsed.hasConfirmBlock).toBe(true);
    expect(extractSection(parsed.body_md || "", "本期进展")).toContain("签署完成");
  });

  it("does not treat batch-ask prose as confirm block", () => {
    const ask = `好的，请一并补充：
1. 本期进展做成了什么？
2. 问题与风险？没有请说「无」
3. 跨期/待办的下期重点？`;
    const parsed = parseHermesConfirmMarkdown(ask);
    expect(parsed.hasConfirmBlock).toBe(false);
    expect(parsed.body_md).toBeNull();
  });

  it("resolveWorkReportDraftFromHermes prefers Hermes confirm over accumulate heuristics", () => {
    const stale = `## 本期进展
- 旧草稿会被覆盖

## 问题与风险
（待补录）

## 跨期/待办
（待补录）

## 备注
（待补录）
`;
    const next = resolveWorkReportDraftFromHermes({
      report_kind: "personal_daily",
      period: "2026-11-03",
      currentBody: stale,
      userText: "确认",
      assistantReply: hermesConfirm,
      assistantAsk: "",
    });
    expect(extractSection(next, "本期进展")).toContain("竞品财报矩阵核对");
    expect(extractSection(next, "本期进展")).not.toContain("旧草稿会被覆盖");
    expect(extractSection(next, "跨期/待办")).toContain("明日重点");
  });

  it("strips same-period bubble meta from confirm body (不得进 draft/save_draft)", () => {
    const dirty = `<!-- orientg:work_report_confirm -->
## 本期进展
- 完成竞品半年报口径核对

## 问题与风险
无

## 跨期/待办
- 下期重点：签署

## 备注
- 无
同周期已定稿：个人周报（11-11）、个人日报（11-10、11-11）。这份部门周报仍为草稿，可点「定稿」或继续修改。
`;
    expect(isMetaDiscourseLine("同周期已定稿：个人周报（11-11）")).toBe(true);
    expect(
      isMetaDiscourseLine("这份部门周报仍为草稿，可点「定稿」或继续修改。"),
    ).toBe(true);
    const parsed = parseHermesConfirmMarkdown(dirty);
    expect(parsed.hasConfirmBlock).toBe(true);
    const next = resolveWorkReportDraftFromHermes({
      report_kind: "dept_weekly",
      period: "2026-W46",
      currentBody: "## 本期进展\n- 干净初稿\n\n## 问题与风险\n无\n\n## 跨期/待办\n- 下期重点：A\n",
      userText: "读取本周部门周报",
      assistantReply: dirty,
    });
    expect(next).toContain("竞品半年报口径核对");
    expect(next).not.toContain("同周期已定稿");
    expect(next).not.toContain("仍为草稿");
    expect(next).not.toMatch(/可点[「"]?定稿/);
    expect(extractSection(next, "备注")).not.toMatch(/同周期|仍为草稿|11-10/);
  });

  it("normalizes glued Hermes headers like ## 问题与风险无 and ##本期进展", () => {
    const glued = `四节齐备：
<!-- orientg:work_report_confirm -->
##本期进展
- 竞品半年报核对

## 问题与风险无

## 跨期/待办
- 明日重点：跟进披露

## 备注无
`;
    const parsed = parseHermesConfirmMarkdown(glued);
    expect(parsed.hasConfirmBlock).toBe(true);
    expect(extractSection(parsed.body_md || "", "本期进展")).toContain("竞品");
    expect(extractSection(parsed.body_md || "", "问题与风险")).toBe("无");
    expect(extractSection(parsed.body_md || "", "跨期/待办")).toContain("明日重点");
  });

  it("parses live Hermes fence-mangled confirm (E2E fixture)", () => {
    const live = `四节齐备，自检通过。确认稿如下：\`markdown<!

- - orientg:work_report_confirm -->##本期进展
- 竞品半年报核对
- 资金周报口径更新

## 问题与风险无

## 跨期/待办
- 明日重点：跟进竞品下半年披露与签署件收尾

## 备注无\`请回复**定稿**确认，或指出需修改处。`;
    const parsed = parseHermesConfirmMarkdown(live);
    expect(parsed.hasConfirmBlock).toBe(true);
    expect(extractSection(parsed.body_md || "", "本期进展")).toContain("竞品半年报核对");
    expect(extractSection(parsed.body_md || "", "问题与风险")).toBe("无");
    expect(extractSection(parsed.body_md || "", "跨期/待办")).toContain("明日重点");
  });

  it("parses split marker + ### section headers (chat-rendered weekly confirm)", () => {
    const live = `以下为确认稿：

<!

orientg:work_report_confirm -->
### 本期进展
- 经营看板口径一致：收入/毛利拆分差异累计闭环5条

### 问题与风险
- 毛利拆分差异第2条仍待业务确认

### 跨期/待办
- 本周五前出结论或书面例外

### 备注
无
`;
    const parsed = parseHermesConfirmMarkdown(live);
    expect(parsed.hasConfirmBlock).toBe(true);
    expect(parsed.body_md).toContain("## 本期进展");
    expect(extractSection(parsed.body_md || "", "本期进展")).toContain("经营看板");
    expect(extractSection(parsed.body_md || "", "跨期/待办")).toContain("本周五");
  });

  it("parses split marker + bare section headers (live weekly confirm)", () => {
    const live = `梳理润色成专业周报确认稿

<!

orientg:work_report_confirm -->
本期进展
退伙协议与合伙企业治理

    退伙协议及相关分配、变更决议文档：非在职合伙人签字全部收集完成，协议文件齐备
    合伙企业首次分红方案与增资变更规划确认落定，配套资金安排已明确

财务与资金计划

    确定往来账平账、贷款接收及贷款回流风险处置的资金计划，并明确对应开票与记账口径

汇报助理开发

    完成功能要求、步骤规划与基础 UI定义，框架搭建到位并实现初步对话页面

问题与风险

    暂无

跨期/待办

    退伙协议：本周内邀约在职合伙人签署，影响协议最终生效
    资金计划执行：平往来账、接收贷款及回流风险处置按既定口径落地
    汇报助理：继续跟进周报生成、飞书对接等模块开发

备注

    无

合并说明：两篇日报素材中退伙协议与汇报助理条目重复，已去重并保留更完整表述；资金与分红/增资条目为新增结果，未引入未出现的事实。请确认后点击「定稿」或回复「定稿」。`;
    const parsed = parseHermesConfirmMarkdown(live);
    expect(parsed.hasConfirmBlock).toBe(true);
    expect(parsed.marker).toBe(true);
    expect(parsed.body_md).toContain("## 本期进展");
    expect(extractSection(parsed.body_md || "", "本期进展")).toContain("退伙协议");
    expect(extractSection(parsed.body_md || "", "本期进展")).toContain("资金计划");
    expect(extractSection(parsed.body_md || "", "问题与风险")).toMatch(/暂无|无/);
    expect(extractSection(parsed.body_md || "", "跨期/待办")).toContain("在职合伙人签署");
    expect(extractSection(parsed.body_md || "", "备注")).toMatch(/^无$/m);

    const seed = `## 本期进展
### 2026-11-11 · 个人日报 2026-11-11
- 旧种子噪声

## 问题与风险
（待补录）

## 跨期/待办
（待补录）

## 备注
（待补录）
`;
    const next = resolveWorkReportDraftFromHermes({
      report_kind: "personal_weekly",
      period: "2026-W46",
      currentBody: seed,
      userText: "请梳理润色成专业周报确认稿",
      assistantReply: live,
    });
    expect(next).not.toMatch(/###/);
    expect(next).not.toMatch(/个人日报/);
    expect(extractSection(next, "本期进展")).toContain("分红方案");
    expect(extractSection(next, "本期进展")).not.toContain("旧种子噪声");
  });

  it("falls back to accumulateWorkReportDraft when Hermes has no confirm block", () => {
    const base = structureWorkReportNl({
      report_kind: "personal_daily",
      period: "2026-11-03",
      nl: "",
    }).body_md;
    const next = resolveWorkReportDraftFromHermes({
      report_kind: "personal_daily",
      period: "2026-11-03",
      currentBody: base,
      userText: "完成了凭证核对",
      assistantReply: "已记录进展。还有问题与风险吗？没有请说「无」。",
      assistantAsk: "先说说本期做成了什么？",
      askedSection: "本期进展",
    });
    expect(extractSection(next, "本期进展")).toContain("凭证核对");
  });
});

describe("normalizeWorkReportAssistantMarkdown (client presentation)", () => {
  it("preserves soft-theme **topic** and repairs *topic** (does not eat a star as bullet)", () => {
    const raw = `## 本期进展
**退伙协议与合伙企业治理**
- 非在职合伙人签字全部收集完成
*资金与账务口径**
- 确定往来账平账口径

## 问题与风险
无`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    expect(out).toContain("**退伙协议与合伙企业治理**");
    expect(out).toContain("**资金与账务口径**");
    const themeLines = out
      .split("\n")
      .map((ln) => ln.trim())
      .filter((ln) => /退伙协议|资金与账务/.test(ln));
    expect(themeLines).toEqual([
      "**退伙协议与合伙企业治理**",
      "**资金与账务口径**",
    ]);
    expect(out).not.toContain("- *退伙协议");
  });

  it("demotes ## / ### soft themes below section ## (display path)", () => {
    const raw = `## 本期进展
## 退伙协议与合伙企业治理
- 非在职合伙人签字全部收集完成
### 财务与资金计划
- 确定往来账平账口径

## 问题与风险
无`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    expect(out).toMatch(/^## 本期进展$/m);
    expect(out).toMatch(/^## 问题与风险$/m);
    expect(out).toContain("**退伙协议与合伙企业治理**");
    expect(out).toContain("**财务与资金计划**");
    expect(out).not.toMatch(/^## 退伙协议/m);
    expect(out).not.toMatch(/^###?\s*财务与资金/m);
  });

  it("inserts newlines before glued CTA 请回复编号", () => {
    const raw =
      "完成了竞品半年报汇析请回复编号，确认后出确认稿。";
    const out = normalizeWorkReportAssistantMarkdown(raw);
    expect(out).toMatch(/竞品半年报汇析\n\n请回复编号/);
    expect(out).not.toMatch(/汇析请回复/);
  });

  it("splits 备注无---请确认 glued CTA", () => {
    const raw = `## 备注
无---请确认以上日报内容是否准确无误。`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    expect(out).toMatch(/无\n\n请确认以上/);
    expect(out).not.toMatch(/无---请确认/);
  });

  it("aligns progress bullets to same indent (- marker)", () => {
    const raw = `已记录本期进展：

- 吴江的签署件已收回，并安排徐总完成签署

    完成了竞品半年报汇析

请回复编号，确认后出确认稿。`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    const progressLines = out
      .split("\n")
      .filter((ln) => /吴江|竞品半年报/.test(ln));
    expect(progressLines).toHaveLength(2);
    expect(progressLines[0]).toMatch(/^- 吴江/);
    expect(progressLines[1]).toMatch(/^- 完成了竞品半年报汇析$/);
    expect(progressLines.every((ln) => !/^\s+-/.test(ln))).toBe(true);
    expect(out).toMatch(/竞品半年报汇析\n\n请回复编号/);
  });

  it("normalizes * / • bullets and strips nested indent under ## 本期进展", () => {
    const raw = `## 本期进展
* 签署完成
  • 完成了竞品半年报汇析

## 问题与风险
无`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    const prog = extractSection(out, "本期进展");
    expect(prog.split("\n")).toEqual([
      "- 签署完成",
      "- 完成了竞品半年报汇析",
    ]);
  });

  it("lifts bare first progress line when sibling is bullet (parallel align)", () => {
    const raw = `## 本期进展
吴江的签署件已收回，并安排徐总完成签署

- 完成了竞品半年报汇析

## 问题与风险
无`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    const prog = extractSection(out, "本期进展");
    expect(prog.split("\n")).toEqual([
      "- 吴江的签署件已收回，并安排徐总完成签署",
      "- 完成了竞品半年报汇析",
    ]);
  });

  it("fixes live Hermes glued header ##本期进展-正文 + parallel bullets", () => {
    const raw = `## 本期进展-吴江的签署件已收回，并安排徐总完成签署
- 完成了竞品半年报汇析

## 问题与风险无

## 跨期/待办
- 推进海南事项并跟进签署收尾

## 备注无`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    expect(extractSection(out, "本期进展").split("\n")).toEqual([
      "- 吴江的签署件已收回，并安排徐总完成签署",
      "- 完成了竞品半年报汇析",
    ]);
    expect(extractSection(out, "问题与风险")).toBe("无");
    expect(extractSection(out, "备注")).toBe("无");
  });

  it("hides split confirm marker from chat display (<! + newline + orientg…-->)", () => {
    const raw = `以下为确认稿：

<!

orientg:work_report_confirm -->
## 本期进展
- 经营看板口径一致

## 问题与风险
无

## 跨期/待办
- 本周五前出结论

## 备注
无
`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    expect(out).not.toMatch(/<!/);
    expect(out).not.toMatch(/orientg:work_report_confirm/);
    expect(out).not.toMatch(/<!--/);
    expect(extractSection(out, "本期进展")).toContain("经营看板");
  });

  it("hides fence-mangled confirm marker leftovers from chat display", () => {
    const raw = `四节齐备，自检通过。确认稿如下：\`markdown<!

- - orientg:work_report_confirm -->##本期进展
- 竞品半年报核对

## 问题与风险无

## 跨期/待办
- 明日重点：跟进披露

## 备注无`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    expect(out).not.toMatch(/<!/);
    expect(out).not.toMatch(/orientg:work_report_confirm/);
    expect(out).not.toMatch(/<!--\s*!/);
    expect(extractSection(out, "本期进展")).toContain("竞品半年报核对");
  });

  it("keeps finalize CTA outside sections; strips 重组说明 / 风格评估", () => {
    const raw = `<!-- orientg:work_report_confirm -->
## 本期进展
- 完成竞品半年报汇析

## 问题与风险
无

## 跨期/待办
- 下期重点：专项汇报

## 备注
无

重组说明：成员同主题已归并，软主题保留。
风格评估：各条均为结果导向，无需改写。
请确认后点击「定稿」或回复「定稿」`;
    const out = normalizeWorkReportAssistantMarkdown(raw);
    expect(extractSection(out, "本期进展")).toContain("竞品半年报汇析");
    expect(extractSection(out, "备注")).toBe("无");
    expect(out).not.toContain("重组说明");
    expect(out).not.toContain("风格评估");
    expect(out).not.toContain("无需改写");
    expect(out).toContain("请确认");
    expect(out).toMatch(/请确认后点击[「"']?定稿/);
  });
});

describe("sanitizeHermesWorkReportReply (storage post-process)", () => {
  it("stitches split marker to single-line before persist/parse", () => {
    const raw = `确认稿：

<!

orientg:work_report_confirm -->
## 本期进展
- 退伙协议收尾
`;
    const out = sanitizeHermesWorkReportReply(raw);
    expect(out).toContain("<!-- orientg:work_report_confirm -->");
    expect(out).not.toMatch(/<!\s*\n/);
    expect(out.split("\n").some((ln) => ln.trim() === "<!-- orientg:work_report_confirm -->")).toBe(
      true,
    );
  });
});
