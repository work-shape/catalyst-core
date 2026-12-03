import { describe, expect, it } from "vitest";
import { readToolDisplayProjection } from "@work-shape/catalyst-chat-ui/tool-call";
import { projectWorkspaceToolDisplay } from "./support/chat-ui";

const command = "set -e\npython - <<'PY'\nfrom pptx import Presentation\nPY";
const result = { output: { status: "completed", exitCode: 0 } };

describe("workspace command step", () => {
  it("reads as what the agent said the command does, with the command in its details", () => {
    const args = { summary: "Folien für die Präsentation auswählen", command };

    const display = readToolDisplayProjection({
      args,
      result,
      toolName: "workspace.exec",
      locale: "de"
    });

    expect(display).toMatchObject({ title: "Folien für die Präsentation auswählen" });
    expect(display.actionLabel).toBeUndefined();
    expect(
      projectWorkspaceToolDisplay({ args, result, toolName: "workspace.exec" })?.sections.find(
        (section) => section.label === "Command"
      )?.value
    ).toContain("from pptx import Presentation");
  });

  it("reads as a step on the files, never as the command, without a summary", () => {
    for (const locale of ["de", "en"] as const) {
      const display = readToolDisplayProjection({
        args: { command },
        result,
        toolName: "workspace.exec",
        locale
      });

      expect(display.title).toBe(
        locale === "de" ? "Mit den Dateien arbeiten" : "Work on the files"
      );
      expect(display.actionLabel).toBeUndefined();
    }
  });
});
