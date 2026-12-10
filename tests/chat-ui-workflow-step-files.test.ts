// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TranslationProvider } from "./support/chat-ui/shared";
import {
  StepFiles,
  WorkflowsSourceProvider,
  type WorkflowsSource
} from "@work-shape/catalyst-chat-ui/workflows";
import { WorkspaceApiClientProvider } from "@work-shape/catalyst-chat-ui/workspace-api-client";
import { UiRoot, uiLabelsEn } from "@work-shape/catalyst-ui";

// The files an agent step saved, on its panel (AW-6): each named with its size, and a
// screenshot shown from the bytes the run's own read serves, never from a path of its own.

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) await unmount();
});

function unused(): never {
  throw new Error("not used here");
}

describe("an agent step's files", () => {
  it("lists the files and shows the images it reads through the run by their ids", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const getStepFile = vi.fn(
      (_runId: string, _stepRunId: string, _path: string, _signal: AbortSignal) =>
        Promise.resolve(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }))
    );
    const source: WorkflowsSource = {
      key: "step-files",
      listWorkflows: unused,
      getWorkflow: unused,
      runs: {
        listRuns: unused,
        getRun: unused,
        listFrameStepRuns: unused,
        listEntryStepRuns: unused,
        start: unused,
        cancel: unused,
        getStepFile
      }
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    unmounts.push(async () => {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    });
    await act(async () => {
      root.render(
        createElement(
          WorkspaceApiClientProvider,
          { apiBaseUrl: "https://chat.example.com", children: null },
          createElement(
            WorkflowsSourceProvider,
            { source, children: null },
            createElement(
              TranslationProvider,
              { locale: "en", children: null },
              createElement(
                UiRoot,
                { mode: "light", labels: uiLabelsEn },
                createElement(StepFiles, {
                  runId: "wr_1",
                  stepRunId: "sr_1",
                  files: [
                    { id: "f1", path: "notes.txt", bytes: 12, mimeType: "text/plain" },
                    {
                      id: "f2",
                      path: "screenshots/example.png",
                      bytes: 2048,
                      mimeType: "image/png"
                    }
                  ],
                  truncated: true
                })
              )
            )
          )
        )
      );
    });
    await vi.waitFor(() => expect(container.querySelector("img")).not.toBeNull());
    expect(container.textContent).toContain("notes.txt");
    expect(container.textContent).toContain("2 KiB");
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("screenshots/example.png");
    expect(container.querySelector("img")?.getAttribute("src")).toMatch(/^blob:/u);
    expect(getStepFile).toHaveBeenCalledTimes(1);
    expect(getStepFile.mock.calls[0]?.slice(0, 3)).toEqual(["wr_1", "sr_1", "f2"]);
    // More files than the list holds is said of the files, not of the transcript.
    expect(container.textContent).toContain("only the first 2");
  });
});
