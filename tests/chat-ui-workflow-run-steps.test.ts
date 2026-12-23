// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient } from "@work-shape/catalyst-api-client";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { createTranslationContext, TranslationProvider } from "./support/chat-ui/shared";
import {
  createInstanceSource,
  fixWithAgentPrompt,
  toWorkflow,
  toWorkflowRun,
  toWorkflowStepRun,
  WorkflowRunPage,
  WorkflowsHostProvider,
  WorkflowsSourceProvider,
  type WorkflowsHost,
  type WorkflowsSource
} from "@work-shape/catalyst-chat-ui/workflows";
import { WorkspaceApiClientProvider } from "@work-shape/catalyst-chat-ui/workspace-api-client";
import { UiRoot, uiLabelsEn, type FlowCanvasProps } from "@work-shape/catalyst-ui";
import { CONDITION_WAIT_MS, required } from "./support/assertions";
import { openConversationAbout } from "./support/chat-ui";

// Happy DOM has no layout dimensions. Keep the real nodes and the Workflow graph, and
// replace only the canvas engine that would otherwise wait for a nonzero viewport.
vi.mock("@work-shape/catalyst-ui", async (importOriginal) => {
  const ui = await importOriginal<typeof import("@work-shape/catalyst-ui")>();
  return {
    ...ui,
    FlowCanvas: ({ graph, panel }: FlowCanvasProps) =>
      createElement(
        "div",
        null,
        graph.nodes.map((node) =>
          createElement(ui.FlowNode, {
            key: node.id,
            label: node.title,
            title: node.title,
            ...(node.status === undefined ? {} : { status: node.status })
          })
        ),
        panel
      )
  };
});

// The mounted page of a run. UI-FIX-1: the page of a run says when the steps of the run could
// not be read, with Try again, under the head of the run it holds. Try again reads the run and
// its steps again, also where a later reading of steps it held failed. While the steps are on
// their way, and once they arrived, it says nothing of the kind. Where the run's own reading
// fails too, the page says only that it lost the instance, as before. And a failed run's "Fix
// with the agent" (UXA-6b) for a reader who may write the Workflow.

const en = createTranslationContext("en");
const { t } = en;
const STEPS_FAILED = t("workflows.run.stepsFailedToLoad");
/** The start of the line a run says while the instance does not answer about it. */
const SILENT = t("workflows.run.stale", { seconds: "{s}" }).split("{s}")[0] ?? "";

type StepRunResource = Parameters<typeof toWorkflowStepRun>[0];

const definition = {
  id: "notify-clients",
  name: "Notify clients",
  steps: [
    { id: "start", name: "Start by hand", type: "trigger", triggers: [{ kind: "manual" }] },
    { id: "clients", name: "Load the clients", type: "operation", operation: "crm.list" },
    { id: "result", name: "Result", type: "output", input: {} }
  ]
};
/** The Workflow with a loop over the clients, before its result. */
const loopDefinition = toWorkflow({
  name: "notify-clients",
  config: {
    ...definition,
    steps: [
      ...definition.steps.slice(0, 2),
      {
        id: "each_client",
        name: "For each client",
        type: "loop",
        items: { step: "clients", path: "" },
        steps: [
          { id: "send", name: "Send", type: "operation", operation: "crm.send" },
          { id: "record", name: "Record", type: "operation", operation: "crm.record" }
        ]
      },
      definition.steps[2]
    ]
  }
});
const createdAt = "2026-10-12T09:00:00.000Z";
const doneRun = toWorkflowRun({
  id: "wr_1",
  workflow: "notify-clients",
  trigger: "manual",
  status: "done",
  startedBy: { id: "user_1", label: "Ada Lovelace" },
  createdAt,
  startedAt: "2026-10-12T09:00:01.000Z",
  finishedAt: "2026-10-12T09:00:42.000Z"
});
const runningRun = toWorkflowRun({
  id: "wr_1",
  workflow: "notify-clients",
  trigger: "manual",
  status: "running",
  startedBy: { id: "user_1", label: "Ada Lovelace" },
  createdAt,
  startedAt: "2026-10-12T09:00:01.000Z"
});
const doneClients: StepRunResource = {
  id: "sr_clients",
  stepId: "clients",
  stepType: "operation",
  status: "done",
  attempt: 1,
  createdAt
};

const unused = () => Promise.reject(new Error("Not read by the page of a run."));

/** A refusal without anything of the steps in it. */
const unreadable = () => Promise.reject(new Error("unreadable"));

const unmounts: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"]
  });
});
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) {
    await unmount();
  }
  vi.useRealTimers();
});

type RunView = typeof doneRun;

/**
 * The page of a run whose steps and run the instance answers as `listSteps` and `readRun` do,
 * call after call. `nextCursor` says where the page after the one read from a cursor starts.
 */
async function mountRunPage(
  listSteps: (
    cursor: string | undefined,
    signal: AbortSignal
  ) => Promise<readonly StepRunResource[]>,
  readRun: () => Promise<RunView> = () => Promise.resolve(doneRun),
  nextCursor: (cursor: string | undefined) => string | undefined = () => undefined,
  options: {
    workflow?: ReturnType<typeof toWorkflow>;
    runs?: WorkflowsSource["runs"];
    host?: Partial<WorkflowsHost>;
  } = {}
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const getRun = vi.fn(readRun);
  const listFrameStepRuns = vi.fn(
    async (_runId: string, cursor: string | undefined, signal: AbortSignal) => ({
      stepRuns: (await listSteps(cursor, signal)).map(toWorkflowStepRun),
      entryLoops: [],
      nextCursor: nextCursor(cursor)
    })
  );
  const source: WorkflowsSource = {
    key: "run-steps",
    listWorkflows: unused,
    getWorkflow: () =>
      Promise.resolve(
        options.workflow ??
          toWorkflow(
            { name: "notify-clients", config: definition, publishedRevision: 2 },
            { mayStart: true },
            { draftRevision: 2, publishedRevision: 2 }
          )
      ),
    runs: {
      listRuns: unused,
      listFrameStepRuns,
      listEntryStepRuns: unused,
      start: unused,
      cancel: unused,
      ...options.runs,
      getRun
    }
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } }
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          WorkspaceApiClientProvider,
          { apiBaseUrl: "https://chat.example.com", children: null },
          createElement(
            WorkflowsSourceProvider,
            { source, children: null },
            createElement(
              WorkflowsHostProvider,
              {
                value: {
                  rights: {
                    instance: { read: true, write: false, publish: false, delete: false }
                  },
                  viewerId: "user_1",
                  workspace: { id: "cw_1", name: "Office" },
                  showRoute: () => undefined,
                  ...options.host
                },
                children: null
              },
              createElement(
                TranslationProvider,
                { locale: "en", children: null },
                createElement(
                  UiRoot,
                  { mode: "light", labels: uiLabelsEn },
                  createElement(WorkflowRunPage, { workflow: "notify-clients", run: "wr_1" })
                )
              )
            )
          )
        )
      )
    );
  });
  const unmount = async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    container.remove();
    vi.unstubAllGlobals();
  };
  unmounts.push(unmount);
  return {
    container,
    getRun,
    listFrameStepRuns,
    unmount: async () => {
      unmounts.splice(unmounts.indexOf(unmount), 1);
      await unmount();
    }
  };
}

async function until(check: () => void): Promise<void> {
  await vi.waitFor(
    async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      check();
    },
    { timeout: CONDITION_WAIT_MS }
  );
}

function tryAgain(container: ParentNode): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === t("tryAgain")
  );
}

describe("the steps of a run on its page", () => {
  it("says they could not be read, and reads the run and its steps again on Try again", async () => {
    let answer: () => Promise<readonly StepRunResource[]> = unreadable;
    const page = await mountRunPage(() => answer());
    await until(() => expect(page.container.textContent).toContain(STEPS_FAILED));
    // The sentence is the interface's own: nothing the refusal said reaches the page.
    expect(page.container.textContent).not.toContain("unreadable");
    // It is the steps that failed, not the run.
    expect(page.container.textContent).not.toContain(t("workflows.run.failedToLoad"));

    // Try again that fails once more says so once more.
    let stepReads = page.listFrameStepRuns.mock.calls.length;
    await act(async () => tryAgain(page.container)?.click());
    // The reading and its two tries have all failed before the next step of the test.
    await until(() =>
      expect(page.listFrameStepRuns.mock.calls.length).toBeGreaterThanOrEqual(stepReads + 3)
    );
    await until(() => expect(page.container.textContent).toContain(STEPS_FAILED));

    const runReads = page.getRun.mock.calls.length;
    stepReads = page.listFrameStepRuns.mock.calls.length;
    answer = () => Promise.resolve([doneClients]);
    await act(async () => tryAgain(page.container)?.click());

    await until(() => expect(page.container.textContent).not.toContain(STEPS_FAILED));
    expect(page.getRun.mock.calls.length).toBeGreaterThan(runReads);
    expect(page.listFrameStepRuns.mock.calls.length).toBeGreaterThan(stepReads);
    // A done run's state stands once its step runs are there.
    await until(() => expect(page.container.textContent).toContain(t("workflows.run.done")));
  });

  it("says nothing of a failure while they load, nor once they arrived", async () => {
    let arrive: (steps: readonly StepRunResource[]) => void = () => undefined;
    const page = await mountRunPage(
      () =>
        new Promise((resolve) => {
          arrive = resolve;
        })
    );
    await until(() => expect(page.listFrameStepRuns).toHaveBeenCalled());
    expect(page.container.textContent).not.toContain(STEPS_FAILED);
    await act(async () => arrive([doneClients]));
    await until(() => expect(page.container.textContent).toContain(t("workflows.run.done")));
    expect(page.container.textContent).not.toContain(STEPS_FAILED);
  });

  it("says a later reading of the steps of a going run failed, until Try again reads them", async () => {
    let answer: () => Promise<readonly StepRunResource[]> = () => Promise.resolve([doneClients]);
    const page = await mountRunPage(
      () => answer(),
      () => Promise.resolve(runningRun)
    );
    await until(() => expect(page.listFrameStepRuns).toHaveBeenCalled());
    await until(() => expect(page.container.textContent).toContain(t("workflows.run.running")));
    expect(page.container.textContent).not.toContain(STEPS_FAILED);

    // The next reading every two seconds fails, and so do the two tries after it.
    answer = unreadable;
    await until(() => expect(page.container.textContent).toContain(STEPS_FAILED));
    expect(tryAgain(page.container)).toBeDefined();
    // The head of the run it holds stays, and the run is not said to be lost.
    expect(page.container.textContent).toContain(t("workflows.run.running"));
    expect(page.container.textContent).toContain(definition.name);
    expect(page.container.textContent).not.toContain(SILENT);

    answer = () => Promise.resolve([doneClients]);
    await act(async () => tryAgain(page.container)?.click());
    await until(() => expect(page.container.textContent).not.toContain(STEPS_FAILED));
    expect(page.container.textContent).toContain(t("workflows.run.running"));
  });

  it("says only that the instance is silent where the run it holds and its steps both fail", async () => {
    let runAnswer: () => Promise<RunView> = () => Promise.resolve(runningRun);
    let stepsAnswer: () => Promise<readonly StepRunResource[]> = () =>
      Promise.resolve([doneClients]);
    const page = await mountRunPage(
      () => stepsAnswer(),
      () => runAnswer()
    );
    await until(() => expect(page.listFrameStepRuns).toHaveBeenCalled());
    await until(() => expect(page.container.textContent).toContain(t("workflows.run.running")));

    // Both readings every two seconds fail, and so do their tries.
    runAnswer = unreadable;
    stepsAnswer = unreadable;
    await until(() => expect(page.container.textContent).toContain(SILENT));
    // The steps' failure stays unsaid, with no Try again: the page tries again by itself.
    await until(() => expect(page.container.textContent).not.toContain(STEPS_FAILED));
    expect(tryAgain(page.container)).toBeUndefined();
    // The head of the run it holds stays.
    expect(page.container.textContent).toContain(t("workflows.run.running"));
    expect(page.container.textContent).toContain(definition.name);

    // Once the instance answers again, the page says nothing of either.
    runAnswer = () => Promise.resolve(runningRun);
    stepsAnswer = () => Promise.resolve([doneClients]);
    // The two readings recover on their own clocks, so the page is read until both have.
    await until(() => {
      expect(page.container.textContent).not.toContain(SILENT);
      expect(page.container.textContent).not.toContain(STEPS_FAILED);
    });
    expect(page.container.textContent).toContain(t("workflows.run.running"));
  });

  // The API lists loop items in creation order too. The after-loop step lives past page one,
  // and a finished run never polls again to find it: only automatic cursor following can.
  it("draws the step after 150 loop items of two steps without a click, incrementally", async () => {
    const rows: StepRunResource[] = [
      doneClients,
      {
        ...doneClients,
        id: "sr_loop",
        stepId: "each_client",
        stepType: "loop",
        loop: { total: 150, done: 150, failed: 0, running: 0 }
      },
      ...Array.from({ length: 150 }, (_, index) =>
        ["send", "record"].map((stepId): StepRunResource => ({
          ...doneClients,
          id: `sr_${index}_${stepId}`,
          stepId,
          containerStepRunId: "sr_loop",
          iteration: { index }
        }))
      ).flat(),
      { ...doneClients, id: "sr_result", stepId: "result", stepType: "output" }
    ];
    const cursors: (string | undefined)[] = [];
    let release: () => void = () => undefined;
    const laterPage = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = createApiClient({
      baseUrl: "https://chat.example.com",
      fetchImpl: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        expect(url.pathname).toBe(
          apiOperations["workflows.list_step_runs"].path.replace(":runId", doneRun.id)
        );
        expect(url.searchParams.get("limit")).toBe("200");
        const cursor = url.searchParams.get("cursor") ?? undefined;
        cursors.push(cursor);
        if (cursor !== undefined) await laterPage;
        const offset = Number(cursor ?? 0);
        const items = rows
          .slice(offset, offset + 200)
          .map((row) => ({ ...row, runId: doneRun.id, key: row.id }));
        return Response.json({
          items,
          ...(offset + 200 < rows.length ? { nextCursor: String(offset + 200) } : {})
        });
      }
    });
    const page = await mountRunPage(unused, undefined, undefined, {
      workflow: loopDefinition,
      runs: createInstanceSource(client, "paged-run").runs
    });
    const node = (name: string) =>
      page.container.querySelector(`[data-slot="flow-node"][aria-label*="${name}"]`);
    await until(() => expect(cursors).toEqual([undefined, "200"]));
    // Page one paints before the second response. The after-loop node is still plain.
    expect(node("Load the clients")?.getAttribute("data-status")).toBe("done");
    expect(node("Result")?.getAttribute("data-status")).not.toBe("done");
    await act(async () => release());
    await until(() => expect(node("Result")?.getAttribute("data-status")).toBe("done"));
    expect(page.container.querySelector("[data-run-more-steps]")).toBeNull();
    expect(cursors).toEqual([undefined, "200"]);
  });

  // EW-4: the API says `running` of a run whose `approval` step waits, so the step says it.
  it("says above the canvas whose decision a running run waits for", async () => {
    const page = await mountRunPage(
      () =>
        Promise.resolve([
          {
            ...doneClients,
            status: "waiting",
            stepType: "approval",
            approval: { since: createdAt, user: { id: "user_2", name: "Miriam Voss" } }
          }
        ]),
      () => Promise.resolve(runningRun)
    );
    await until(() =>
      expect(page.container.querySelector("[data-run-line]")?.textContent).toContain("Miriam Voss")
    );
  });

  // LOWS-C 5: the panel of the step a run failed at names the account the run acted as. The
  // Workflow runs as another account now, and that one never stands in the panel.
  it("names the run's own account in the panel of the failed step, not the Workflow's now", async () => {
    const failedRun = toWorkflowRun({
      id: "wr_1",
      workflow: "notify-clients",
      trigger: "manual",
      status: "failed",
      startedBy: { id: "user_1", label: "Ada Lovelace" },
      principal: { displayLabel: "Belegprüfung" },
      createdAt,
      startedAt: "2026-10-12T09:00:01.000Z",
      finishedAt: "2026-10-12T09:00:42.000Z",
      error: { code: "FORBIDDEN", message: "x", action: "connection.use" }
    });
    const workflow = toWorkflow(
      { name: "notify-clients", config: definition, publishedRevision: 2 },
      { mayStart: true, runsAs: "Buchhaltung" },
      { draftRevision: 2, publishedRevision: 2 }
    );
    const refusedClients: StepRunResource = {
      ...doneClients,
      status: "failed",
      source: "CRM",
      error: { code: "FORBIDDEN", message: "x", action: "connection.use" }
    };
    const page = await mountRunPage(
      () => Promise.resolve([refusedClients]),
      () => Promise.resolve(failedRun),
      undefined,
      { workflow }
    );
    await until(() =>
      expect(page.container.textContent).toContain(
        "This runStateFailedReads fromCRMThe workflow may not do this: its account “Belegprüfung” may not use the Connection"
      )
    );
    expect(page.container.textContent).not.toContain("its account “Buchhaltung”");
  });

  it("follows more than ten frame pages, including pages with no frame steps", async () => {
    const page = await mountRunPage(
      (cursor) =>
        Promise.resolve(
          cursor === "12" ? [{ ...doneClients, id: "sr_result", stepId: "result" }] : []
        ),
      undefined,
      (cursor) => (Number(cursor ?? 0) < 12 ? String(Number(cursor ?? 0) + 1) : undefined)
    );
    await until(() => expect(page.listFrameStepRuns).toHaveBeenCalledTimes(13));
    await until(() =>
      expect(
        page.container
          .querySelector('[data-slot="flow-node"][aria-label="Result"]')
          ?.getAttribute("data-status")
      ).toBe("done")
    );
    expect(page.listFrameStepRuns.mock.calls.map((call) => call[1])).toEqual([
      undefined,
      ...Array.from({ length: 12 }, (_, index) => String(index + 1))
    ]);
  });

  it("aborts the outstanding frame page on leaving and never follows its next cursor", async () => {
    let signal: AbortSignal | undefined;
    let release: (steps: readonly StepRunResource[]) => void = () => undefined;
    const page = await mountRunPage(
      (cursor, currentSignal) => {
        if (cursor === undefined) return Promise.resolve([doneClients]);
        signal = currentSignal;
        return new Promise((resolve) => {
          release = resolve;
        });
      },
      undefined,
      (cursor) => (cursor === undefined ? "c2" : "c3")
    );
    await until(() => expect(signal).toBeDefined());
    await page.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => release([doneClients]));
    expect(page.listFrameStepRuns.mock.calls.map((call) => call[1])).toEqual([undefined, "c2"]);
  });
});

describe("Fix with the agent on a failed run's page (UXA-6b)", () => {
  const refusal = { code: "FORBIDDEN", message: "The instance's own sentence" };
  const failedRunResource = (): Parameters<typeof toWorkflowRun>[0] => ({
    id: "wr_1",
    workflow: "notify-clients",
    trigger: "manual",
    status: "failed",
    startedBy: { id: "user_1", label: "Ada Lovelace" },
    createdAt,
    startedAt: "2026-10-12T09:00:01.000Z",
    finishedAt: "2026-10-12T09:00:42.000Z",
    error: refusal
  });
  const failedRun = toWorkflowRun(failedRunResource());
  const failedClients: StepRunResource = { ...doneClients, status: "failed", error: refusal };
  const workflowFor = (mayStart: boolean) =>
    toWorkflow(
      { name: "notify-clients", config: definition, publishedRevision: 2 },
      { mayStart },
      { draftRevision: 2, publishedRevision: 2 }
    );
  const writer = (editWithAgent: NonNullable<WorkflowsHost["editWithAgent"]>, write = true) => ({
    rights: { instance: { read: true, write, publish: false, delete: false } },
    editWithAgent
  });
  const editNothing = () => Promise.resolve();
  /** The run's moment as its page's title says it. */
  const runDate = new Date(createdAt).toLocaleString("en", {
    dateStyle: "long",
    timeStyle: "short"
  });
  const button = (container: ParentNode, label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (entry) => entry.textContent === label
    );
  const mountFailed = (
    host: Partial<WorkflowsHost>,
    options: {
      mayStart?: boolean;
      run?: RunView;
      steps?: () => Promise<readonly StepRunResource[]>;
    } = {}
  ) =>
    mountRunPage(
      options.steps ?? (() => Promise.resolve([failedClients])),
      () => Promise.resolve(options.run ?? failedRun),
      undefined,
      { workflow: workflowFor(options.mayStart ?? true), host }
    );

  it("opens the conversation about the Workflow with the failed step and its reason", async () => {
    const editWithAgent = vi.fn<NonNullable<WorkflowsHost["editWithAgent"]>>(editNothing);
    const page = await mountFailed(writer(editWithAgent));
    await until(() =>
      expect(button(page.container, t("workflows.fix.withAgent"))?.disabled).toBe(false)
    );
    expect(button(page.container, t("workflows.run.again"))).toBeDefined();
    await act(async () => button(page.container, t("workflows.fix.withAgent"))?.click());
    expect(editWithAgent).toHaveBeenCalledTimes(1);
    const [workflow, prompt] = required(editWithAgent.mock.calls[0]);
    expect(workflow).toBe("notify-clients");
    expect(prompt).toBe(
      t("workflows.fix.promptAtStep", {
        date: runDate,
        step: "Load the clients",
        reason: t("workflows.reason.missingRight")
      })
    );
    expect(prompt).not.toContain("FORBIDDEN");
    expect(prompt).not.toContain("The instance's own sentence");
  });

  it("waits for the step runs, so a click never loses the failed step", async () => {
    let arrive: (stepRuns: readonly StepRunResource[]) => void = () => undefined;
    const stepRuns = new Promise<readonly StepRunResource[]>((resolve) => {
      arrive = resolve;
    });
    const page = await mountFailed(writer(editNothing), { steps: () => stepRuns });
    await until(() => expect(button(page.container, t("workflows.fix.withAgent"))).toBeDefined());
    expect(button(page.container, t("workflows.fix.withAgent"))?.disabled).toBe(true);
    await act(async () => arrive([failedClients]));
    await until(() =>
      expect(button(page.container, t("workflows.fix.withAgent"))?.disabled).toBe(false)
    );
  });

  it("is offered by the reader's rights and the run's state, with Run again only to a starter", async () => {
    const cases = [
      { host: writer(editNothing), mayStart: false, fix: true, again: false },
      { host: writer(editNothing, false), mayStart: true, fix: false, again: true },
      {
        host: writer(editNothing),
        mayStart: true,
        run: doneRun,
        fix: false,
        again: true
      }
    ];
    for (const entry of cases) {
      const page = await mountFailed(entry.host, {
        mayStart: entry.mayStart,
        ...(entry.run ? { run: entry.run } : {})
      });
      await until(() =>
        expect(page.container.textContent).toContain(
          entry.run ? t("workflows.run.done") : t("workflows.run.failed")
        )
      );
      expect(button(page.container, t("workflows.fix.withAgent")) !== undefined).toBe(entry.fix);
      expect(button(page.container, t("workflows.run.again")) !== undefined).toBe(entry.again);
      await page.unmount();
    }
  });

  it("says on the page where the instance refuses the conversation", async () => {
    const page = await mountFailed(
      writer(() =>
        Promise.reject(
          new ApiError(403, "Forbidden", { error: { code: "FORBIDDEN", message: "x" } })
        )
      )
    );
    await until(() =>
      expect(button(page.container, t("workflows.fix.withAgent"))?.disabled).toBe(false)
    );
    await act(async () => button(page.container, t("workflows.fix.withAgent"))?.click());
    await until(() => expect(page.container.textContent).toContain(t("workflows.edit.refused")));
  });

  it("names a step in a loop by its name, never a step's id, and the run's reason without one", () => {
    const failed = (stepId: string) =>
      toWorkflowStepRun({
        ...doneClients,
        id: `sr_${stepId}`,
        stepId,
        status: "failed",
        error: { code: "x", message: "y" }
      });
    const steps = loopDefinition.steps;
    expect(fixWithAgentPrompt(failedRun, [failed("send")], steps, en)).toContain("“Send”");
    const gone = fixWithAgentPrompt(failedRun, [failed("old_step")], steps, en);
    expect(gone).not.toContain("old_step");
    expect(gone).toBe(
      t("workflows.fix.prompt", { date: runDate, reason: t("workflows.reason.other") })
    );
    expect(fixWithAgentPrompt(failedRun, [], steps, en)).toContain(
      t("workflows.reason.missingRight")
    );
    const unexplained = toWorkflowRun({ ...failedRunResource(), error: undefined });
    expect(fixWithAgentPrompt(unexplained, [], undefined, en)).toContain(
      t("workflows.reason.other")
    );
  });

  it("opens the conversation beside the Workflow's page with the prompt, if any, in its composer", () => {
    const openPage = vi.fn();
    const showConversation = vi.fn();
    const setDraft = vi.fn();
    const deps = {
      routeState: { showConversation },
      dock: { openPage },
      draftController: { setDraft }
    };
    const conversation = { id: "conv_1", collaborationWorkspaceId: "cw_1" };
    const asset = { kind: "workflow" as const, name: "notify-clients" };
    openConversationAbout(conversation, asset, "Fix it", deps);
    expect(openPage).toHaveBeenCalledWith(
      { kind: "workflow", collaborationWorkspaceId: "cw_1", workflow: "notify-clients" },
      "conv_1"
    );
    expect(showConversation).not.toHaveBeenCalled();
    expect(setDraft).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv_1" }),
      "Fix it"
    );
    setDraft.mockClear();
    openConversationAbout(conversation, asset, undefined, deps);
    expect(setDraft).not.toHaveBeenCalled();
  });
});
