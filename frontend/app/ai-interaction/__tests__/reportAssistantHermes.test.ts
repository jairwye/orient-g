import {
  WORK_REPORT_SKILL_ID,
  buildCrossPeriodNagHermesMessages,
  buildHistoryIndexHint,
  buildReportAssistantContextMessage,
  extractReportPeriodFromQuery,
  isReportHistoryIntent,
  requestHermesCrossPeriodNag,
  resolveCrossPeriodNagText,
  softenReportAssistantStatus,
  stripReportEvidenceSpam,
} from "../reportAssistantHermes";

describe("reportAssistantHermes", () => {
  it("exports work report skill id", () => {
    expect(WORK_REPORT_SKILL_ID).toBe("skill.finance.work_report.v1");
  });

  it("builds system context with kind and period", () => {
    const msg = buildReportAssistantContextMessage({
      report_kind: "personal_daily",
      period: "2026-10-30",
      report_id: "r1",
      title: "日报",
      body_md: "## 本期进展\n做了 A",
    });
    expect(msg.role).toBe("system");
    expect(msg.content).toContain("personal_daily");
    expect(msg.content).toContain("2026-10-30");
    expect(msg.content).toContain("r1");
    expect(msg.content).toContain("本期进展");
    expect(msg.content).toContain("需协助");
    expect(msg.content).toContain("HTTP");
    expect(msg.content).toContain("禁止定稿");
    expect(msg.content).toContain("一次性抛齐");
    expect(msg.content).toContain("禁止挤牙膏");
    expect(msg.content).toContain("不预检索");
  });

  it("injects KR-style soft coaching (targeted, non-blocking)", () => {
    const msg = buildReportAssistantContextMessage({
      report_kind: "personal_daily",
      period: "2026-11-04",
      body_md: "## 本期进展\n参加了对账会议",
    });
    expect(msg.content).toMatch(/结果.?活动|结果导向|活动句/);
    expect(msg.content).toMatch(/可量化|量化/);
    expect(msg.content).toMatch(/时间|时限|下期/);
    expect(msg.content).toMatch(/风险/);
    expect(msg.content).toMatch(/1\s*[-–—~至到]\s*3|1-3/);
    expect(msg.content).toMatch(/可改为/);
    expect(msg.content).toMatch(/不拦|不阻断|禁止.*拒.*定稿|风格.*软|软.*辅导/);
    expect(msg.content).not.toMatch(/拒[绝止].*活动句|活动句.*不可定稿/);
  });

  it("detects history intent vs gap none", () => {
    expect(isReportHistoryIntent("对照一下上周日报")).toBe(true);
    expect(isReportHistoryIntent("无")).toBe(false);
    expect(isReportHistoryIntent("签署了合同")).toBe(false);
  });

  it("detects date lookup and 读取本周部门周报 as history intent", () => {
    expect(isReportHistoryIntent("10月29的日报写了些啥")).toBe(true);
    expect(isReportHistoryIntent("10月29日日报写了什么")).toBe(true);
    expect(isReportHistoryIntent("2026-10-29 的日报内容")).toBe(true);
    expect(isReportHistoryIntent("看看上周周报写了啥")).toBe(true);
    expect(isReportHistoryIntent("那篇日报写了哪些")).toBe(true);
    // 「读取/读一下」本周部门周报 = 查阅，禁止写回 draft
    expect(isReportHistoryIntent("读取本周部门周报")).toBe(true);
    expect(isReportHistoryIntent("读一下本周部门周报")).toBe(true);
    expect(isReportHistoryIntent("请读取本期部门周报草稿")).toBe(true);
    // 写报推进，非历史查阅
    expect(isReportHistoryIntent("今日竞品分析做完了")).toBe(false);
    expect(isReportHistoryIntent("继续写日报")).toBe(false);
    expect(isReportHistoryIntent("生成本周部门周报初稿")).toBe(false);
    expect(isReportHistoryIntent("汇总生成部门周报")).toBe(false);
  });

  it("continue-edit analyze context: review loaded body, no empty first-round ask template", () => {
    const msg = buildReportAssistantContextMessage({
      report_kind: "personal_daily",
      period: "2026-11-13",
      title: "飞书写报",
      body_md: "## 本期进展\n- 完成竞品核对\n\n## 问题与风险\n无\n\n## 跨期/待办\n- 明日重点：签署\n",
      continueEditAnalyze: true,
    });
    expect(msg.content).toMatch(/继续改|已载入|对照分析|质量/);
    expect(msg.content).toContain("完成竞品核对");
    expect(msg.content).toMatch(/可改为/);
    expect(msg.content).toContain("继续改·对照分析");
    expect(msg.content).not.toMatch(/首轮一次性抛齐必问项/);
    expect(msg.content).toMatch(/禁止.*空白四节|禁止.*残缺空节|禁止按「新开写」/);
    expect(msg.content).toMatch(/禁止.*确认稿|orientg:work_report_confirm/);
    // 操作指引：分析后用户必须知道怎么改
    expect(msg.content).toMatch(/操作指引|怎么改|可点选/);
    expect(msg.content).toContain("按建议润色整份");
    expect(msg.content).toMatch(/只改第\s*N\s*条|采纳\s*1、3|采纳第/);
    expect(msg.content).toMatch(/我自己补充/);
    expect(msg.content).toMatch(/采纳第.?条|你可回复/);
    // 缺真实数字：禁止 N/X/M 占位；分析轮可请补充；确认稿禁待补/自检旁白
    expect(msg.content).toMatch(/禁止.*N\/X\/M|禁止.*占位|勿用\s*N\/X\/M/);
    expect(msg.content).toMatch(/请补充/);
    expect(msg.content).toMatch(/待补|自检/);
    // 禁止「质量门空壳 + 仅操作指引」
    expect(msg.content).toMatch(/禁止.*空壳|禁止.*仅操作指引|须贴原句|质量门判定/);
  });

  it("write context injects 来源提交人 materials and handoff rules for agent judgment", () => {
    const msg = buildReportAssistantContextMessage({
      report_kind: "dept_weekly",
      period: "2026-W46",
      body_md: "## 本期进展\n- A\n\n## 跨期/待办\n- 税务回函\n",
      openCrossChecklist: [
        {
          item: "跟进税务回函",
          username: "example_lead",
          display: "example_lead",
        },
        { item: "应付对账差异闭环" },
      ],
    });
    expect(msg.content).toMatch(/来源提交人：example_lead/);
    expect(msg.content).toMatch(/来源提交人.*即为负责人|来源提交人即为负责人/);
    expect(msg.content).toMatch(/确认稿交接清单|交接清单/);
    expect(msg.content).toMatch(/禁止.*整表.*待业务确认|有来源提交人时禁止/);
    expect(msg.content).toMatch(/按建议润色整份/);
  });

  it("vague revise context forbids confirm draft", () => {
    const msg = buildReportAssistantContextMessage({
      report_kind: "personal_weekly",
      period: "2026-W46",
      vagueReviseClarify: true,
    });
    expect(msg.content).toContain("修改意图澄清");
    expect(msg.content).toMatch(/禁止.*确认稿/);
    expect(msg.content).not.toContain("一次性抛齐");
  });

  it("injects open cross numbered asks into write context", () => {
    const msg = buildReportAssistantContextMessage({
      report_kind: "personal_daily",
      period: "2026-11-11",
      openCrossNumberedAsks: "1. 退伙协议 —— 仍阻塞 / 已解决 / 有何变化？",
    });
    expect(msg.content).toContain("上期未结跨期");
    expect(msg.content).toContain("退伙协议");
  });

  it("history context tells Hermes not to emit confirm draft", () => {
    const msg = buildReportAssistantContextMessage({
      report_kind: "personal_daily",
      period: "2026-11-03",
      historyLookup: true,
      historyIndexHint: "· 2026-11-03 | finalized | 个人日报",
    });
    expect(msg.content).toContain("历史查阅");
    expect(msg.content).toMatch(/禁止.*确认稿|勿.*定稿|不要.*确认 Markdown/i);
    expect(msg.content).toContain("list");
    expect(msg.content).toContain("未找到该日日报");
    expect(msg.content).toContain("2026-11-03");
    expect(msg.content).toContain("本地汇报索引");
    expect(msg.content).toMatch(/work_report_index|period 索引|按 period/i);
  });

  it("extracts dated period from history query", () => {
    expect(extractReportPeriodFromQuery("10月29的日报写了些啥")).toBe("2026-10-29");
    expect(extractReportPeriodFromQuery("2026-10-29 的日报内容")).toBe("2026-10-29");
    expect(extractReportPeriodFromQuery("继续写日报")).toBeNull();
  });

  it("history index hint for missing period forbids unrelated body like 完成对账", () => {
    const hint = buildHistoryIndexHint(
      [
        {
          period: "2026-11-03",
          status: "draft",
          title: "质量门应拒纯无跨期",
          body_md: "## 本期进展\n完成对账\n\n## 问题与风险\n无",
          report_id: "wr_x",
        },
        {
          period: "2026-11-03",
          status: "finalized",
          title: "个人日报 2026-11-03",
          body_md: "## 本期进展\n- 完成竞品半年报口径核对",
          report_id: "wr_y",
        },
      ],
      "2026-10-29",
    );
    expect(hint).toMatch(/没有该日定稿日报|未找到/);
    expect(hint).toContain("2026-10-29");
    expect(hint).not.toContain("完成对账");
  });

  it("history index hint for hit period includes matching body only", () => {
    const hint = buildHistoryIndexHint(
      [
        {
          period: "2026-11-03",
          status: "finalized",
          title: "个人日报 2026-11-03",
          body_md: "## 本期进展\n- 完成竞品半年报口径核对\n\n## 问题与风险\n无",
          report_id: "wr_y",
        },
      ],
      "2026-11-03",
    );
    expect(hint).toContain("完成竞品半年报口径核对");
    expect(hint).toContain("2026-11-03");
  });

  it("softens MCP/reasoning status noise", () => {
    expect(softenReportAssistantStatus("Hermes 仍在执行（MCP 工具 / 推理），请稍候…")).toBe(
      "正在整理…",
    );
    expect(softenReportAssistantStatus("无额外补检索 query；基于证据约束重新综合…")).toBe(
      "正在整理…",
    );
    expect(softenReportAssistantStatus("连接 Hermes…")).toBe("连接中…");
  });

  it("strips doc_chunk evidence spam from replies", () => {
    const raw =
      "已记入风险为无。\n\n- [doc_chunk] xxx 问题与风险=无\n- [doc_chunk] 跨期=无\n\n下一问：跨期？";
    const cleaned = stripReportEvidenceSpam(raw);
    expect(cleaned).toContain("已记入风险为无");
    expect(cleaned).not.toMatch(/doc_chunk/i);
  });
});

describe("Hermes cross-period nag (主路径)", () => {
  const rawHints = [
    "2026-11-10 · 个人日报：退伙协议本周内邀约在职合伙人签署；汇报助理继续跟进周报",
    "2026-11-11 · 个人日报：退伙协议待签署完成，已发文催办；汇报助理联调飞书",
  ];

  it("builds scoped messages that pass raw hints as material (not client-authored nag)", () => {
    const msgs = buildCrossPeriodNagHermesMessages(rawHints);
    expect(msgs[0]?.role).toBe("system");
    expect(msgs[0]?.content).toMatch(/按事项归并|事项归并/);
    expect(msgs[0]?.content).toMatch(/最新进度/);
    expect(msgs[0]?.content).toMatch(/禁止按日重复|不要按日重复/);
    expect(msgs[0]?.content).toMatch(/不要编造|禁止编造/);
    expect(msgs[0]?.content).toMatch(/编号问项|仍阻塞/);
    expect(msgs[0]?.content).not.toMatch(/上期未结事项已按主题归并并点名最新进度/);
    const user = msgs.find((m) => m.role === "user");
    expect(user?.content).toContain("2026-11-10");
    expect(user?.content).toContain("已发文催办");
    expect(user?.content).toContain("退伙协议");
  });

  it("resolve: Hermes ok → 展示模型文案（非确定性模板）", () => {
    const hermesText = [
      "跨期提醒：按事项归并后还有 2 项未结。",
      "· 【退伙协议】最新（2026-11-11）：待签署，已发文催办",
      "· 【汇报助理】最新（2026-11-11）：联调飞书中",
      "请编号说明：1. 退伙协议 —— 仍阻塞 / 已解决 / 有何变化？",
      "2. 汇报助理 —— 仍阻塞 / 已解决 / 有何变化？",
    ].join("\n");
    const out = resolveCrossPeriodNagText({
      rawHints,
      hermesReply: hermesText,
      hermesOk: true,
    });
    expect(out.source).toBe("hermes");
    expect(out.text).toContain("联调飞书中");
    expect(out.text).toContain("已发文催办");
    expect(out.text).not.toContain("上期未结事项已按主题归并并点名最新进度");
  });

  it("resolve: Hermes 失败/空回复 → 确定性 fallback", () => {
    const empty = resolveCrossPeriodNagText({
      rawHints,
      hermesReply: "",
      hermesOk: false,
    });
    expect(empty.source).toBe("fallback");
    expect(empty.text).toMatch(/跨期提醒|归并|最新进度/);
    expect(empty.text).toMatch(/退伙协议|汇报助理/);

    const confirmSpam = resolveCrossPeriodNagText({
      rawHints,
      hermesReply: "<!-- orientg:work_report_confirm -->\n## 本期进展\n完成对账\n",
      hermesOk: true,
    });
    expect(confirmSpam.source).toBe("fallback");
  });

  it("request: 有 hints → 请求 Hermes → 展示模型文案", async () => {
    const modelNag =
      "跨期提醒（Hermes）：【退伙协议】最新：已发文催办。1. 退伙协议 —— 仍阻塞 / 已解决 / 有何变化？";
    const streamFn = jest.fn(async () => ({
      ok: true,
      reply: modelNag,
      hermes_session_id: "hs_nag_1",
    }));
    const out = await requestHermesCrossPeriodNag(rawHints, {
      streamFn: streamFn as never,
      timeoutMs: 5000,
    });
    expect(streamFn).toHaveBeenCalledTimes(1);
    const msgs = streamFn.mock.calls[0][0] as { role: string; content: string }[];
    expect(msgs.some((m) => m.role === "user" && m.content.includes("已发文催办"))).toBe(
      true,
    );
    expect(out.source).toBe("hermes");
    expect(out.text).toBe(modelNag);
    expect(out.hermes_session_id).toBe("hs_nag_1");
  });

  it("request: Hermes fallback/超时 → 确定性文案", async () => {
    const streamFn = jest.fn(async () => ({
      ok: false,
      reply: "",
      fallback: true,
      error: "hermes unavailable",
    }));
    const out = await requestHermesCrossPeriodNag(rawHints, {
      streamFn: streamFn as never,
      timeoutMs: 1000,
    });
    expect(out.source).toBe("fallback");
    expect(out.text).toMatch(/跨期提醒/);
    expect(out.text).toMatch(/退伙协议|汇报助理/);
  });

  it("request: 外层 abort（换一轮）→ 空文案 aborted，不塞 fallback", async () => {
    const ac = new AbortController();
    const streamFn = jest.fn(async (_msgs: unknown, opts?: { handlers?: { signal?: AbortSignal } }) => {
      ac.abort();
      if (opts?.handlers?.signal?.aborted) {
        throw new Error("AbortError");
      }
      return { ok: false, reply: "", fallback: true };
    });
    const out = await requestHermesCrossPeriodNag(rawHints, {
      streamFn: streamFn as never,
      signal: ac.signal,
      timeoutMs: 5000,
    });
    expect(out.aborted).toBe(true);
    expect(out.text).toBe("");
  });
});
