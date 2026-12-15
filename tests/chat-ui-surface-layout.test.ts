import { describe, expect, it } from "vitest";
import { floorRepair, scrollTopKeepingPlace } from "@work-shape/catalyst-chat-ui/reading-place";
import {
  clampSurfaceWidth,
  SPLIT_MIN_FALLBACK_PX,
  surfacePlacement
} from "@work-shape/catalyst-chat-ui/surface-layout";

const SPLIT_MIN = SPLIT_MIN_FALLBACK_PX;
const SIDEBAR = 280;
const SIDEBAR_COLLAPSED = 48;
/** The main area of a window: what the sidebar leaves. */
const mainOf = (windowWidth: number, sidebar = SIDEBAR) => windowWidth - sidebar;

describe("the split between the conversation and what opens at its right", () => {
  it("stands beside the conversation from twice the minimum and covers it below", () => {
    expect(surfacePlacement(760, SPLIT_MIN)).toBe("beside");
    expect(surfacePlacement(759, SPLIT_MIN)).toBe("covering");
    // A window of 1024 with the sidebar open has no room for both sides; collapsed it has.
    expect(surfacePlacement(mainOf(1024), SPLIT_MIN)).toBe("covering");
    expect(surfacePlacement(mainOf(1024, SIDEBAR_COLLAPSED), SPLIT_MIN)).toBe("beside");
    // Before the area is measured nothing is known to be narrow.
    expect(surfacePlacement(undefined, SPLIT_MIN)).toBe("beside");
  });

  it("never leaves the conversation less than its minimum, whatever width was chosen", () => {
    for (const windowWidth of [1040, 2560]) {
      for (const sidebar of [SIDEBAR, SIDEBAR_COLLAPSED]) {
        const main = mainOf(windowWidth, sidebar);
        for (const chosen of [0, 560, 5000]) {
          const width = clampSurfaceWidth(chosen, main, SPLIT_MIN);
          expect(width).toBeGreaterThanOrEqual(SPLIT_MIN);
          expect(main - width).toBeGreaterThanOrEqual(SPLIT_MIN);
        }
      }
    }
  });
});

describe("the reader's place when the thread wraps anew", () => {
  it("puts the block that was being read back where it stood", () => {
    expect(
      scrollTopKeepingPlace({
        scrollTop: 1782,
        maxScrollTop: 5000,
        atEnd: false,
        blockTop: { before: 96, now: 240 }
      })
    ).toBe(1926);
    expect(
      scrollTopKeepingPlace({
        scrollTop: 1782,
        maxScrollTop: 5000,
        atEnd: false,
        blockTop: { before: 96, now: -336 }
      })
    ).toBe(1350);
  });

  it("keeps a reader at the end at the end", () => {
    expect(
      scrollTopKeepingPlace({
        scrollTop: 3060,
        maxScrollTop: 3348,
        atEnd: true,
        blockTop: { before: 96, now: 96 }
      })
    ).toBe(3348);
  });
});

describe("the thread's floor while an answer is worked on", () => {
  // A reader at the end of a turn that assistant-ui keeps at the top with 570 px of space.
  const atEnd = { scrollTopBefore: 1036, reserveBefore: 570, holding: true };

  it("grows the space under the turn by what a shrinking row pulled the thread down", () => {
    // The activity row (40 px) leaves when the run ends; the browser pulled the thread down.
    expect(floorRepair({ ...atEnd, scrollTop: 996, maxScrollTop: 996, reserve: 570 })).toEqual({
      to: "reserve",
      by: 40
    });
  });

  it("holds the height in its own spacer while the space is gone for a moment", () => {
    expect(
      floorRepair({ ...atEnd, scrollTop: 466, maxScrollTop: 466, reserve: undefined })
    ).toEqual({ to: "floor", by: 570 });
    // Outside a run and its short hold, a space that goes is let go.
    expect(
      floorRepair({
        ...atEnd,
        holding: false,
        scrollTop: 466,
        maxScrollTop: 466,
        reserve: undefined
      })
    ).toBeUndefined();
  });

  it("leaves a reader who scrolled up alone", () => {
    expect(
      floorRepair({ ...atEnd, scrollTop: 600, maxScrollTop: 996, reserve: 570 })
    ).toBeUndefined();
  });

  it("leaves a thread without space under its turn", () => {
    // A long answer leaves no space; its end getting shorter moves it as anywhere else.
    expect(
      floorRepair({ ...atEnd, reserveBefore: 0, scrollTop: 996, maxScrollTop: 996, reserve: 0 })
    ).toBeUndefined();
    // No turn kept at the top at all, such as an opened conversation.
    expect(
      floorRepair({
        ...atEnd,
        reserveBefore: undefined,
        scrollTop: 996,
        maxScrollTop: 996,
        reserve: undefined
      })
    ).toBeUndefined();
  });
});
