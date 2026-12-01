import { describe, expect, it } from "vitest";
import {
  COMPOSER_TEXTAREA_MAX_PX,
  COMPOSER_TEXTAREA_MIN_PX,
  composerTextareaLayout,
} from "../composerChrome";

describe("composerTextareaLayout", () => {
  it("clamps short content to min height and hides overflow", () => {
    expect(composerTextareaLayout(40)).toEqual({
      heightPx: COMPOSER_TEXTAREA_MIN_PX,
      overflowY: "hidden",
    });
  });

  it("grows with content below max without scrollbar", () => {
    expect(composerTextareaLayout(180)).toEqual({
      heightPx: 180,
      overflowY: "hidden",
    });
  });

  it("caps at max and enables internal scroll", () => {
    expect(composerTextareaLayout(COMPOSER_TEXTAREA_MAX_PX + 80)).toEqual({
      heightPx: COMPOSER_TEXTAREA_MAX_PX,
      overflowY: "auto",
    });
  });
});
