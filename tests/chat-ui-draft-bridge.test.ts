import { describe, expect, it } from "vitest";
import { draftBridgeStep } from "./support/chat-ui";

// The composer and the draft it stands for agree after every change of either. A text put into
// the draft from elsewhere, such as a refused message or a change request to an approval, shows
// in the composer that is open, and the empty composer does not wipe it. The draft takes what
// the bridge hands it a render later, and that text coming back is no text from elsewhere.

type Render = { draft: string; text: string; ends?: number; draftKey?: string };

/** The steps of the bridge over successive renders of one composer, the first one included. */
function walk(...renders: Render[]) {
  let seen: Parameters<typeof draftBridgeStep>[0];
  return renders.map(({ draftKey = "conv_1", ends = 0, ...now }) => {
    const next = draftBridgeStep(seen, { draftKey, ends, ...now });
    seen = next.seen;
    return next.step;
  });
}

describe("the composer and its draft", () => {
  it("show a text the draft got while the composer was open and empty", () => {
    expect(
      walk({ draft: "", text: "" }, { draft: "Bitte die Frist ändern", text: "" }).at(-1)
    ).toEqual({ show: "Bitte die Frist ändern" });
  });

  it("keep what the person typed over a text that came meanwhile", () => {
    expect(
      walk({ draft: "", text: "" }, { draft: "Bitte die Frist ändern", text: "Hallo" }).at(-1)
    ).toEqual({ keep: "Hallo" });
  });

  it("take each keystroke into the draft", () => {
    expect(
      walk(
        { draft: "", text: "" },
        { draft: "", text: "H" },
        { draft: "H", text: "Ha" },
        { draft: "Ha", text: "Ha" }
      ).slice(1)
    ).toEqual([{ keep: "H" }, { keep: "Ha" }, undefined]);
  });

  it("do not bring back a character deleted before the draft took it", () => {
    // "c" typed and deleted again within one render of the draft.
    expect(
      walk(
        { draft: "ab", text: "ab" },
        { draft: "ab", text: "abc" },
        { draft: "ab", text: "ab" },
        { draft: "abc", text: "ab" },
        { draft: "ab", text: "ab" }
      ).slice(1)
    ).toEqual([{ keep: "abc" }, undefined, { keep: "ab" }, undefined]);
  });

  it("do not bring back a message sent before the draft took it", () => {
    // Pasted and sent at once: the composer is empty before the draft holds the text.
    expect(
      walk(
        { draft: "", text: "" },
        { draft: "", text: "Hallo" },
        { draft: "", text: "" },
        { draft: "Hallo", text: "" },
        { draft: "", text: "" }
      ).slice(1)
    ).toEqual([{ keep: "Hallo" }, undefined, { keep: "" }, undefined]);
  });

  it("show a refused message as it comes back after the person sent it", () => {
    expect(
      walk(
        { draft: "", text: "" },
        { draft: "", text: "Frage" },
        { draft: "Frage", text: "Frage" },
        { draft: "Frage", text: "" },
        { draft: "", text: "" },
        { draft: "Frage", text: "" }
      ).slice(1)
    ).toEqual([{ keep: "Frage" }, undefined, { keep: "" }, undefined, { show: "Frage" }]);
  });

  it("show a text from elsewhere equal to one the draft took long before", () => {
    expect(
      walk(
        { draft: "", text: "" },
        { draft: "", text: "Frage" },
        { draft: "Frage", text: "Frage" },
        { draft: "", text: "" },
        { draft: "Frage", text: "" }
      ).slice(1)
    ).toEqual([{ keep: "Frage" }, undefined, undefined, { show: "Frage" }]);
  });

  it("show the draft of another conversation as it opens", () => {
    expect(
      walk({ draft: "", text: "" }, { draftKey: "conv_2", draft: "Entwurf", text: "" }).at(-1)
    ).toEqual({ show: "Entwurf" });
    expect(walk({ draft: "Entwurf", text: "" })).toEqual([{ show: "Entwurf" }]);
  });

  it("let go of a sent text, and keep one typed since", () => {
    const sent = { draft: "Frage", text: "Frage" };
    expect(walk(sent, { draft: "", ends: 1, text: "Frage" }).at(-1)).toEqual({ show: "" });
    expect(walk(sent, { draft: "", ends: 1, text: "Frage und mehr" }).at(-1)).toEqual({
      keep: "Frage und mehr"
    });
  });
});
