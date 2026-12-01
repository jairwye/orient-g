import { normalizeAssistantMarkdown } from "../markdownNormalize";
import {
  isSoftThemeBoldPara,
  SECTION_HEADING_CLASS,
  SOFT_THEME_CLASS,
} from "../markdownBubbleTheme";

describe("MarkdownBubble soft-theme hierarchy classes", () => {
  it("detects standalone **soft theme** lines", () => {
    expect(isSoftThemeBoldPara("**退伙协议与合伙企业治理**")).toBe(true);
    expect(isSoftThemeBoldPara("**主题** 还有正文")).toBe(false);
    expect(isSoftThemeBoldPara("本期进展")).toBe(false);
  });

  it("keeps soft-theme class visually below section ##", () => {
    expect(SECTION_HEADING_CLASS).toMatch(/text-base/);
    expect(SECTION_HEADING_CLASS).toMatch(/font-semibold/);
    expect(SOFT_THEME_CLASS).toMatch(/text-xs/);
    expect(SOFT_THEME_CLASS).toMatch(/font-medium/);
    expect(SOFT_THEME_CLASS).toMatch(/text-zinc-300/);
    expect(SOFT_THEME_CLASS).not.toMatch(/text-base/);
    expect(SOFT_THEME_CLASS).not.toMatch(/font-semibold/);
  });
});

describe("normalizeAssistantMarkdown", () => {
  it("inserts newline before heading glued to table row", () => {
    const raw = "|-15.14%|##二、管理费用分项明细对比\n|分项|2025|";
    const out = normalizeAssistantMarkdown(raw);
    expect(out).toContain("|-15.14%|\n\n##二、管理费用分项明细对比");
  });

  it("fixes broken formula pipe row", () => {
    const raw = "变动幅度 = (本期 - 上期) / |上期金额|\n\n| ×100%";
    const out = normalizeAssistantMarkdown(raw);
    expect(out).toContain(" ×100%");
    expect(out).not.toMatch(/\n\|\s*×100%/);
  });

  it("promotes leading 结论 to heading", () => {
    const raw = "结论2025年度管理费用合计为4493万元。";
    const out = normalizeAssistantMarkdown(raw);
    expect(out.startsWith("## 结论")).toBe(true);
  });

  it("splits glued bold heading and bullet list", () => {
    const raw = "**任务执行**-编写、调试-执行终端命令";
    const out = normalizeAssistantMarkdown(raw);
    expect(out).toContain("**任务执行**");
    expect(out).toContain("- 编写");
  });

  it("does not strip next-line progress bullets after ## 本期进展", () => {
    const raw = `## 本期进展
- 吴江的签署件已收回，并安排徐总完成签署
- 完成了竞品半年报汇析`;
    const out = normalizeAssistantMarkdown(raw);
    expect(out).toContain("- 吴江的签署件已收回");
    expect(out).toContain("- 完成了竞品半年报汇析");
  });

  it("does not split ISO dates inside continue-load prose into list crumbs", () => {
    const raw =
      "已载入「飞书写报 2026-11-13」到当前写作上下文（个人日报 · 2026-11-13）。请说明要改哪几节。";
    const out = normalizeAssistantMarkdown(raw);
    expect(out).toContain("2026-11-13");
    expect(out).not.toMatch(/2026\s*\n/);
    expect(out).not.toMatch(/^\s*-\s*11-13/m);
  });

  it("does not split MM-DD short dates in same-period bubble footer into list crumbs", () => {
    const raw =
      "同周期已定稿：个人周报（11-11）、个人日报（11-10、11-11）。这份部门周报仍为草稿，可点「定稿」或继续修改。";
    const out = normalizeAssistantMarkdown(raw);
    expect(out).toContain("11-11");
    expect(out).toContain("11-10");
    expect(out).not.toMatch(/11\s*\n\s*-?\s*10/);
    expect(out).not.toMatch(/11\s*\n\s*-?\s*11/);
    expect(out).not.toMatch(/^\s*-\s*10/m);
    expect(out).not.toMatch(/^\s*-\s*11[）)].*仍为草稿/m);
  });
});
