import {
  assistantMessageBubbleWrapClass,
  assistantMessageRowClass,
} from "../agentLayoutUtils";

describe("assistantMessageRowClass", () => {
  it("uses full column width on agent view", () => {
    expect(assistantMessageRowClass(true)).toContain("w-full");
    expect(assistantMessageRowClass(true)).not.toContain("max-w-[85%]");
  });

  it("fixes 85% width on chat/report view (no shrink-to-fit)", () => {
    expect(assistantMessageRowClass(false)).toContain("w-[85%]");
    expect(assistantMessageRowClass(false)).toContain("max-w-[85%]");
    expect(assistantMessageRowClass(false)).not.toContain("w-full");
  });
});

describe("assistantMessageBubbleWrapClass", () => {
  it("grows to fill row on agent view", () => {
    expect(assistantMessageBubbleWrapClass(true)).toContain("flex-1");
  });

  it("fills row on chat/report bubbles (short confirm draft same width as long)", () => {
    expect(assistantMessageBubbleWrapClass(false)).toContain("flex-1");
  });
});
