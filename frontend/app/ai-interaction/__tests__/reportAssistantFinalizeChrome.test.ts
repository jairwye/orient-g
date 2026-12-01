import {
  CROSS_NAG_LOADING_HINT,
  buildReportAssistantWelcomeText,
  reportAssistantMessageUsesAssistantChrome,
  shouldAttachWorkReportProductCard,
  shouldShowCrossNagLoadingTip,
  shouldShowReportFinalizeChip,
  shouldShowStickyResultCard,
} from "../reportAssistantFinalizeChrome";

describe("reportAssistantFinalizeChrome", () => {
  it("hides finalize chip after finalized status", () => {
    expect(
      shouldShowReportFinalizeChip({
        draftReady: true,
        bodyMd: "## 本期进展\n- a",
        reportId: "r1",
        cardStatus: "finalized",
        localSoftBlocked: false,
        lastUserText: "定稿",
      }),
    ).toBe(false);
  });

  it("hides finalize chip when last user turn is history lookup", () => {
    expect(
      shouldShowReportFinalizeChip({
        draftReady: true,
        bodyMd: "## 本期进展\n- a",
        reportId: "r1",
        cardStatus: "draft",
        localSoftBlocked: false,
        lastUserText: "10月29的日报写了些啥",
      }),
    ).toBe(false);
  });

  it("shows finalize when draft ready and writing flow", () => {
    expect(
      shouldShowReportFinalizeChip({
        draftReady: true,
        bodyMd: "## 本期进展\n- a",
        reportId: null,
        cardStatus: null,
        localSoftBlocked: false,
        lastUserText: "确认无误",
      }),
    ).toBe(true);
  });

  it("still shows finalize when soft-blocked (本周内等)；点击后再拦", () => {
    expect(
      shouldShowReportFinalizeChip({
        draftReady: true,
        bodyMd: "## 本期进展\n- a\n\n## 跨期/待办\n- 本周内邀约签署",
        reportId: null,
        cardStatus: "draft",
        localSoftBlocked: true,
        lastUserText: "确认无误",
      }),
    ).toBe(true);
  });

  it("sticky result card dismissible after finalize", () => {
    expect(
      shouldShowStickyResultCard({
        hasCard: true,
        dismissed: false,
      }),
    ).toBe(true);
    expect(
      shouldShowStickyResultCard({
        hasCard: true,
        dismissed: true,
      }),
    ).toBe(false);
  });

  it("hides sticky product card while Hermes polish after synthesize seed", () => {
    expect(
      shouldShowStickyResultCard({
        hasCard: true,
        dismissed: false,
        awaitingHermesConfirm: true,
      }),
    ).toBe(false);
    expect(
      shouldShowStickyResultCard({
        hasCard: true,
        dismissed: false,
        awaitingHermesConfirm: false,
      }),
    ).toBe(true);
  });

  it("does not attach product card on synthesize seed; attaches after confirm persist", () => {
    expect(
      shouldAttachWorkReportProductCard({
        phase: "synthesize_seed",
        hasCard: true,
      }),
    ).toBe(false);
    expect(
      shouldAttachWorkReportProductCard({
        phase: "hermes_confirm_persisted",
        hasCard: true,
      }),
    ).toBe(true);
    expect(
      shouldAttachWorkReportProductCard({
        phase: "finalize",
        hasCard: true,
      }),
    ).toBe(true);
    expect(
      shouldAttachWorkReportProductCard({
        phase: "hermes_confirm_persisted",
        hasCard: false,
      }),
    ).toBe(false);
  });

  it("shows cross-nag loading tip while waiting; hides after done", () => {
    expect(shouldShowCrossNagLoadingTip({ crossNagLoading: true })).toBe(true);
    expect(shouldShowCrossNagLoadingTip({ crossNagLoading: false })).toBe(false);
    expect(CROSS_NAG_LOADING_HINT).toContain("上期未结");
  });

  it("welcome text is short; no Hermes/月报/可见性/预检索; folder ready appends 目录就绪", () => {
    const withFolder = buildReportAssistantWelcomeText({ folderReady: true });
    expect(withFolder).toBe(
      "你好，我是汇报助理。用对话写报即可。点「写今日日报」或「生成本周周报初稿」开始，或直接说本期要点；我会一次性问齐缺项，齐备后再定稿。个人汇报目录已就绪。",
    );
    expect(withFolder).not.toMatch(/Hermes|月报|可见性|预检索/);
    const withoutFolder = buildReportAssistantWelcomeText({ folderReady: false });
    expect(withoutFolder).toBe(
      "你好，我是汇报助理。用对话写报即可。点「写今日日报」或「生成本周周报初稿」开始，或直接说本期要点；我会一次性问齐缺项，齐备后再定稿。",
    );
    expect(withoutFolder).not.toContain("个人汇报目录已就绪");
  });

  it("system + assistant use assistant chrome (AiAvatar row); user does not", () => {
    expect(reportAssistantMessageUsesAssistantChrome("system")).toBe(true);
    expect(reportAssistantMessageUsesAssistantChrome("assistant")).toBe(true);
    expect(reportAssistantMessageUsesAssistantChrome("user")).toBe(false);
  });
});
