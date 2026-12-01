import { normalizeAgentDisplayText, UI_AGENT, UI_REPORT_ASSISTANT } from "../ui_labels";

describe("UI_AGENT", () => {
  it("uses 智能体 as product label", () => {
    expect(UI_AGENT.label).toBe("智能体");
    expect(UI_AGENT.newSessionTitle).toBe("新智能体对话");
  });
});

describe("UI_REPORT_ASSISTANT", () => {
  it("uses 汇报助理 as peer nav label", () => {
    expect(UI_REPORT_ASSISTANT.label).toBe("汇报助理");
  });
});

describe("normalizeAgentDisplayText", () => {
  it("migrates legacy session titles", () => {
    expect(normalizeAgentDisplayText("新 Agent 对话")).toBe("新智能体对话");
    expect(normalizeAgentDisplayText("Agent 对话")).toBe("智能体对话");
  });
});
