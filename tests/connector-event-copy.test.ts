import { describe, expect, it } from "vitest";
import {
  CONNECTOR_EVENT_NOTICE_TEXT_MAX,
  CONNECTOR_EVENT_NOTICE_TITLE_MAX,
  connectorEventNoticeCopy
} from "@work-shape/catalyst-workflows";

// The inbox notices a connector event watch writes: the platform's own words in the reader's
// language, with names from outside taken as plain text and bounded to what a notice holds.

const kinds = ["abandoned", "refused", "failing"] as const;
const locales = ["en", "de"] as const;

describe("the notices of a connector event watch", () => {
  it("names the subject and offers the start by hand where an event did not start the Workflow", () => {
    for (const kind of ["abandoned", "refused"] as const) {
      const en = connectorEventNoticeCopy("en", kind, {
        workflow: "Sort invoices",
        subject: "Inbox"
      });
      expect(en.title).toContain("“Sort invoices”");
      expect(en.text).toContain("“Inbox”");
      expect(en.text).toContain("start “Sort invoices” by hand");
      if (kind === "abandoned") expect(en.text).toContain("waits for it to settle");
      const de = connectorEventNoticeCopy("de", kind, {
        workflow: "Rechnungen",
        subject: "Eingang"
      });
      expect(de.text).toContain("„Eingang“");
      expect(de.text).toContain("„Rechnungen“ von Hand starten");
    }
  });

  it("names the Workflow and the Connection where a watch has failed for an hour, and asks to check it", () => {
    const en = connectorEventNoticeCopy("en", "failing", {
      workflow: "Sort invoices",
      subject: "Shared files"
    });
    expect(en).toEqual({
      title: "“Sort invoices” cannot check “Shared files”",
      text: "For more than an hour, the workflow “Sort invoices” has not been able to check the connection “Shared files” for anything new, so it does not start. Check the connection."
    });
    const de = connectorEventNoticeCopy("de", "failing", {
      workflow: "Rechnungen",
      subject: "Ablage"
    });
    expect(de.text).toContain("Verbindung „Ablage“");
    expect(de.text).toContain("Prüfe die Verbindung.");
  });

  it("keeps a name plain text: no line breaks, no direction overrides, markup left as it is", () => {
    const { title, text } = connectorEventNoticeCopy("en", "refused", {
      workflow: "Pay\n\n**now**‮",
      subject: "<script>alert(1)</script>\r\u0000"
    });
    expect(title).toBe("“Pay **now**” was not allowed to start for “<script>alert(1)</script>”");
    expect(text).not.toMatch(/[\n\r\u0000‮]/u);
  });

  it("cuts long names so the title and the text fit a notice, never inside a character", () => {
    const long = "😀".repeat(2000);
    for (const locale of locales) {
      for (const kind of kinds) {
        for (const names of [
          { workflow: long, subject: long },
          { workflow: "Short", subject: long },
          { workflow: long, subject: "Short" }
        ]) {
          const { title, text } = connectorEventNoticeCopy(locale, kind, names);
          expect(title.length).toBeLessThanOrEqual(CONNECTOR_EVENT_NOTICE_TITLE_MAX);
          expect(text.length).toBeLessThanOrEqual(CONNECTOR_EVENT_NOTICE_TEXT_MAX);
          expect(title).toContain("…");
          // No lone surrogate, which encoding refuses: every character is whole.
          expect(() => encodeURIComponent(title)).not.toThrow();
          expect(() => encodeURIComponent(text)).not.toThrow();
          // A short name next to a long one stays whole.
          if (names.workflow === "Short") expect(title).toContain("Short");
          if (names.subject === "Short") expect(title).toContain("Short");
        }
      }
    }
  });
});
