import { describe, expect, it } from "vitest";
import {
  isBlankReportSession,
  type ReportAssistantSession,
} from "../reportAssistantSessions";

function base(partial: Partial<ReportAssistantSession> = {}): ReportAssistantSession {
  return {
    id: "r1",
    title: "汇报对话",
    created_at: 1,
    updated_at: 1,
    messages: [],
    kind: "personal_daily",
    period: "",
    title_field: "",
    body_md: "",
    report_id: null,
    card: null,
    hermes_session_id: null,
    cross_nag_shown: false,
    draft_ready: false,
    ...partial,
  };
}

describe("isBlankReportSession", () => {
  it("treats welcome-only / chip assistant as blank", () => {
    expect(
      isBlankReportSession(
        base({
          messages: [
            { id: "1", role: "system", text: "你好，我是汇报助理。" },
            { id: "2", role: "assistant", text: "开始写今日日报…" },
          ],
        }),
      ),
    ).toBe(true);
  });

  it("is non-blank after first user message", () => {
    expect(
      isBlankReportSession(
        base({
          messages: [
            { id: "1", role: "system", text: "欢迎" },
            { id: "2", role: "user", text: "本期完成了 A/B" },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("is non-blank when body_md or report_id exists", () => {
    expect(isBlankReportSession(base({ body_md: "## 进展\n- x" }))).toBe(false);
    expect(isBlankReportSession(base({ report_id: "wr_1" }))).toBe(false);
  });
});
