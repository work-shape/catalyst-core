// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UiRoot, uiLabelsDe, uiLabelsEn, type FlowCanvasProps } from "@work-shape/catalyst-ui";
import {
  WorkflowRun,
  useWorkflowRun,
  workflowRunData,
  type WorkflowRunClient
} from "@work-shape/catalyst-workflow-ui";
import { workflowMessages } from "@work-shape/catalyst-workflow-ui/internal";
import { createTranslationContext } from "./support/chat-ui/shared";
import { recordedApiClient } from "./support/recorded-api-client";

// Happy DOM has no layout dimensions, so the canvas engine is replaced by its nodes and panel.
vi.mock("@work-shape/catalyst-ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@work-shape/catalyst-ui")>()),
  FlowCanvas: ({ graph, panel }: FlowCanvasProps) =>
    createElement(
      "div",
      null,
      graph.nodes.map((node) => createElement("p", { key: node.id }, node.title)),
      panel
    )
}));

const WORKFLOW = "send-letters";
const definition = {
  id: WORKFLOW,
  name: "Send letters",
  steps: [
    { id: "start", name: "Start by hand", type: "trigger", triggers: [{ kind: "manual" }] },
    { id: "load", name: "Load the letters", type: "operation", operation: "letters.list" }
  ]
};
const run = {
  id: "wr_1",
  workflow: WORKFLOW,
  trigger: "manual",
  mode: "live",
  status: "running",
  definitionRevisionId: "rev_1",
  principal: { id: "sp_1", name: "letters", displayLabel: "Letters" },
  startedBy: { kind: "user", id: "user_1", label: "Ada Lovelace" },
  rootRunId: "wr_1",
  depth: 0,
  stepRunCount: 2,
  deadlineAt: "2026-10-13T09:00:00.000Z",
  createdAt: "2026-10-12T09:00:00.000Z",
  startedAt: "2026-10-12T09:00:00.000Z"
};
const stepRun = (stepId: string, change: object) => ({
  id: `sr_${stepId}`,
  runId: run.id,
  key: stepId,
  stepId,
  stepType: "operation",
  status: "done",
  attempt: 1,
  createdAt: "2026-10-12T09:00:01.000Z",
  startedAt: "2026-10-12T09:00:01.000Z",
  finishedAt: "2026-10-12T09:00:02.000Z",
  ...change
});

const refused = () =>
  Response.json({ error: { code: "FORBIDDEN", message: "no" } }, { status: 403 });

/** An instance with one run, whose answers a test changes while the page follows it. */
function instance(answers: { status: string; mayReadRun?: boolean; mayReadWorkflow?: boolean }) {
  return recordedApiClient(({ operation, query }) => {
    switch (operation) {
      case "workflows.get_run":
        return answers.mayReadRun === false ? refused() : { ...run, status: answers.status };
      case "workflows.list_step_runs":
        return query.cursor === undefined
          ? { items: [stepRun("start", { stepType: "trigger" })], nextCursor: "second" }
          : {
              items: [
                stepRun("load", {
                  status: answers.status,
                  ...(answers.status === "failed"
                    ? { error: { code: "loop_items_not_a_list", message: "internal wording" } }
                    : {})
                })
              ]
            };
      case "workflows.list":
        return { items: [] };
      case "assets.get":
        return answers.mayReadWorkflow === false
          ? refused()
          : {
              id: "asset_1",
              kind: "workflow",
              name: WORKFLOW,
              scope: { kind: "instance" },
              updatedAt: run.createdAt,
              revision: 1,
              publishedRevision: 1,
              config: { manifest: definition }
            };
      default:
        throw new Error(`Unexpected ${operation}`);
    }
  });
}

/** A page of its own: the API client and the UI library, and nothing of the interface. */
function BusinessPage({ client, locale }: { client: WorkflowRunClient; locale: "en" | "de" }) {
  return createElement(UiRoot, {
    mode: "light",
    labels: locale === "de" ? uiLabelsDe : uiLabelsEn,
    children: createElement(WorkflowRun, { locale, data: useWorkflowRun(client, "wr_1") })
  });
}

const unmounts: (() => Promise<void>)[] = [];
async function open(client: WorkflowRunClient, locale: "en" | "de" = "en") {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const show = (reader: WorkflowRunClient) =>
    act(async () => root.render(createElement(BusinessPage, { client: reader, locale })));
  await show(client);
  unmounts.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  return Object.assign(container, { show });
}
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) await unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a Workflow run on a page of its own", () => {
  it("follows the run while it is going, reads its last steps, and then stops", async () => {
    const answers = { status: "running" };
    const { client, calls } = instance(answers);
    const reads = () => calls.filter((call) => call.operation === "workflows.get_run").length;
    const page = await open(client, "de");
    await pass(100);
    expect(page.textContent).toContain("Load the letters");
    expect(reads()).toBe(1);

    answers.status = "failed";
    await pass(2_100);
    // The failed step, which only the second page of the step runs names, opens by itself and
    // says why in the page's language, never in the instance's words.
    expect(page.textContent).toContain(workflowMessages.de["workflows.reason.dataMismatch"]);
    expect(page.textContent).not.toContain("internal wording");
    const read = reads();
    await pass(10_000);
    expect(reads()).toBe(read);
  });

  it("shows nothing it read before once the instance refuses it, and stops asking", async () => {
    const answers = { status: "running", mayReadRun: true };
    const { client, calls } = instance(answers);
    const page = await open(client);
    await pass(100);
    expect(page.textContent).toContain("Load the letters");

    answers.mayReadRun = false;
    await pass(2_100);
    expect(page.textContent).toContain(workflowMessages.en["workflows.run.unavailable"]);
    expect(page.textContent).not.toContain("Load the letters");
    const asked = calls.length;
    await pass(10_000);
    expect(calls).toHaveLength(asked);
  });

  it("never shows one reader what another reader's client read", async () => {
    const page = await open(instance({ status: "running" }).client);
    await pass(100);
    expect(page.textContent).toContain("Load the letters");
    // The other reader's instance does not answer yet: nothing of the first one stands meanwhile.
    const silent = instance({ status: "running" }).client;
    const never = () => new Promise<never>(() => undefined);
    await page.show({ ...silent, workflows: { ...silent.workflows, get_run: never } });
    expect(page.textContent).not.toContain("Load the letters");

    await page.show(instance({ status: "running", mayReadWorkflow: false }).client);
    await pass(100);
    expect(page.textContent).toContain(workflowMessages.en["workflows.run.stepsHidden"]);
    expect(page.textContent).not.toContain("Load the letters");
  });

  it("maps no steps of another run and no definition of another Workflow", () => {
    const shown = { ...run, trigger: "manual", mode: "live", status: "running" } as const;
    const step = { ...stepRun("load", {}), status: "done" } as const;
    const workflow = { name: WORKFLOW, config: { manifest: definition } };
    const own = workflowRunData({ run: shown, stepRuns: [step], workflow });
    expect(own.stepRuns).toHaveLength(1);
    expect(own.workflow?.steps).toHaveLength(2);

    const other = workflowRunData({
      run: shown,
      stepRuns: [step, { ...step, runId: "wr_2" }],
      workflow: { ...workflow, name: "another" }
    });
    expect(other.stepRuns).toBeUndefined();
    expect(other.workflow).toBeUndefined();
  });

  it("says why the steps are missing where the reader may not read the Workflow", async () => {
    const { client } = instance({ status: "running", mayReadWorkflow: false });
    const page = await open(client);
    await pass(100);
    expect(page.textContent).toContain(workflowMessages.en["workflows.run.stepsHidden"]);
    expect(page.textContent).not.toContain("Load the letters");
  });

  it("names the places of the interface as the interface names them", () => {
    for (const locale of ["en", "de"] as const) {
      const { t } = createTranslationContext(locale);
      const words = workflowMessages[locale];
      expect(words["workflows.place.accounts"]).toBe(
        `${t("nav.settings")} › ${t("settings.apiAccess")}`
      );
      expect(words["workflows.place.exposure"]).toBe(t("connections.operationExposure"));
      expect(words["workflows.place.exposureOutside"]).toBe(t("connections.exposureOutside"));
      expect(words["workflows.place.exposureWorkflow"]).toBe(t("connections.exposureWorkflow"));
    }
  });
});
