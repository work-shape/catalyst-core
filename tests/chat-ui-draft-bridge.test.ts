import { describe, expect, it } from "vitest";
import { draftBridgeStep } from "./support/chat-ui";

// The composer and the draft it stands for agree after every change of either. A text put into
// the draft from elsewhere, such as a refused message or a change request to an approval, shows
// in the composer that is open, and the empty composer does not wipe it.

const seen = { draftKey: "conv_1", draft: "", ends: 0 };

describe("the composer and its draft", () => {
  it("show a text the draft got while the composer was open and empty", () => {
    expect(draftBridgeStep(seen, { ...seen, draft: "Bitte die Frist ändern", text: "" })).toEqual({
      show: "Bitte die Frist ändern"
    });
  });

  it("keep what the person typed over a text that came meanwhile", () => {
    expect(
      draftBridgeStep(seen, { ...seen, draft: "Bitte die Frist ändern", text: "Hallo" })
    ).toEqual({ keep: "Hallo" });
  });

  it("take each keystroke into the draft", () => {
    expect(draftBridgeStep(seen, { ...seen, text: "H" })).toEqual({ keep: "H" });
    expect(draftBridgeStep({ ...seen, draft: "" }, { ...seen, draft: "H", text: "Ha" })).toEqual({
      keep: "Ha"
    });
    expect(draftBridgeStep({ ...seen, draft: "H" }, { ...seen, draft: "Ha", text: "Ha" })).toBe(
      undefined
    );
  });

  it("show the draft of another conversation as it opens", () => {
    expect(
      draftBridgeStep(seen, { draftKey: "conv_2", draft: "Entwurf", ends: 0, text: "" })
    ).toEqual({ show: "Entwurf" });
    expect(draftBridgeStep(undefined, { ...seen, draft: "Entwurf", text: "" })).toEqual({
      show: "Entwurf"
    });
  });

  it("let go of a sent text, and keep one typed since", () => {
    const sent = { ...seen, draft: "Frage" };
    expect(draftBridgeStep(sent, { ...sent, draft: "", ends: 1, text: "Frage" })).toEqual({
      show: ""
    });
    expect(draftBridgeStep(sent, { ...sent, draft: "", ends: 1, text: "Frage und mehr" })).toEqual({
      keep: "Frage und mehr"
    });
  });
});
