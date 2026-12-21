// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TranslationProvider } from "./support/chat-ui/shared";
import {
  toWorkflow,
  useWorkflow,
  useWorkflowEditing,
  WorkflowsSourceProvider,
  type WorkflowsSource
} from "@work-shape/catalyst-chat-ui/workflows";
import { WorkspaceApiClientProvider } from "@work-shape/catalyst-chat-ui/workspace-api-client";
import { CONDITION_WAIT_MS, required } from "./support/assertions";

// The editor takes the draft as the instance reads it. A discard moves the draft back to the
// published revision, which is lower than the one the editor holds: the canvas then shows the
// published steps at once. A read from before a save of its own, kept because the read after it
// failed, never takes the saved revision back.

const WORKFLOW = "bookings";
type Config = Readonly<Record<string, unknown>>;
type Editing = NonNullable<ReturnType<typeof useWorkflowEditing>>;

const manifestNamed = (result: string) => ({
  id: WORKFLOW,
  name: "Bookings",
  steps: [
    { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
    { id: "result", name: result, type: "output", input: { count: { value: 1 } } }
  ]
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const resultName = (editing: Editing | undefined): unknown => {
  const steps: unknown = editing?.manifest.steps;
  const result = Array.isArray(steps)
    ? steps.find((step): step is Record<string, unknown> => isRecord(step) && step.id === "result")
    : undefined;
  return result?.name;
};

/** A draft at revision 3 over the published revision 2, as the instance holds them. */
function instance() {
  const published = { config: { name: WORKFLOW, manifest: manifestNamed("Result") }, revision: 2 };
  let draft: { config: Config; revision: number } = {
    config: { name: WORKFLOW, manifest: manifestNamed("Changed") },
    revision: 3
  };
  let failing = false;
  const view = () => {
    const manifest = isRecord(draft.config.manifest) ? draft.config.manifest : {};
    return {
      ...toWorkflow(
        { name: WORKFLOW, config: manifest, publishedRevision: 2 },
        {},
        { draftRevision: draft.revision, publishedRevision: 2 }
      ),
      definition: { config: draft.config, manifest, revision: draft.revision }
    };
  };
  const unused = () => Promise.reject(new Error("Not used here."));
  const source: WorkflowsSource = {
    key: "workflow-editing-discard",
    listWorkflows: unused,
    getWorkflow: () =>
      failing ? Promise.reject(new Error("The instance did not answer.")) : Promise.resolve(view()),
    runs: undefined,
    drafts: {
      publish: unused,
      discard: unused,
      test: unused,
      runLiveOnce: unused,
      listLiveOnce: unused,
      readRevision: (_workflow, revision) =>
        Promise.resolve(
          revision === 2
            ? {
                config: published.config,
                manifest: published.config.manifest,
                revision: 2
              }
            : required(view().definition)
        ),
      validate: () => Promise.resolve([]),
      save: (_workflow, config, expected) => {
        draft = { config, revision: expected + 1 };
        return Promise.resolve({ revision: expected + 1 });
      }
    }
  };
  return {
    source,
    /** Another writer, or the page's own menu, discards the draft. */
    discard: () => {
      draft = { ...published };
    },
    /** Every read from now on fails: the page keeps what it read last. */
    failReads: () => {
      failing = true;
    }
  };
}

let editing: Editing | undefined;

function Harness() {
  const read = useWorkflow("cw_1", WORKFLOW);
  editing = useWorkflowEditing({
    workspaceId: "cw_1",
    workflowId: WORKFLOW,
    workflow: read.workflow,
    mayWrite: true
  });
  return null;
}

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) await unmount();
  editing = undefined;
});

async function mount(source: WorkflowsSource): Promise<QueryClient> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
              TranslationProvider,
              { locale: "en", children: null },
              createElement(Harness)
            )
          )
        )
      )
    );
  });
  unmounts.push(async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    container.remove();
    vi.unstubAllGlobals();
  });
  return queryClient;
}

async function settled(check: () => void) {
  await vi.waitFor(async () => act(async () => check()), { timeout: CONDITION_WAIT_MS });
}

describe("the editor of a Workflow's draft, after a discard", () => {
  it("shows the published revision at once once the draft is discarded", async () => {
    const held = instance();
    const queryClient = await mount(held.source);
    await settled(() => expect(resultName(editing)).toBe("Changed"));

    held.discard();
    await act(async () => queryClient.invalidateQueries());

    await settled(() => expect(resultName(editing)).toBe("Result"));
    expect(editing?.changes.steps.size ?? 0).toBe(0);
  });

  it("keeps what it saved where the read after that save failed", async () => {
    const held = instance();
    await mount(held.source);
    await settled(() => expect(resultName(editing)).toBe("Changed"));

    // The read after the save fails: the page still holds revision 3, the save made 4.
    held.failReads();
    await act(async () => required(editing).set("result", { name: "Mine" }));
    await act(async () => required(editing).save());

    await settled(() => expect(editing?.unsaved.size).toBe(0));
    expect(resultName(editing)).toBe("Mine");
  });
});
