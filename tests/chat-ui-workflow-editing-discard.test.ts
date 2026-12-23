// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@work-shape/catalyst-api-client";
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
// published steps at once, and what was not saved goes with the draft. A read from before a
// save of its own, kept because the read after it failed, never takes the saved revision back.
// A save refused because the draft was discarded meanwhile is made again on the published one.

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

const stepName = (editing: Editing | undefined, id: string): unknown => {
  const steps: unknown = editing?.manifest.steps;
  const found = Array.isArray(steps)
    ? steps.find((step): step is Record<string, unknown> => isRecord(step) && step.id === id)
    : undefined;
  return found?.name;
};
const resultName = (editing: Editing | undefined) => stepName(editing, "result");

/** A draft at revision 3 over the published revision 2, as the instance holds them. */
function instance() {
  const published = { config: { name: WORKFLOW, manifest: manifestNamed("Result") }, revision: 2 };
  let draft: { config: Config; revision: number } = {
    config: { name: WORKFLOW, manifest: manifestNamed("Changed") },
    revision: 3
  };
  let failing = false;
  // The store never gives a revision number twice.
  let highest = 3;
  let failAfterRetry = false;
  let latency = 0;
  const saves: number[] = [];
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
    getWorkflow: async () => {
      if (latency > 0) await new Promise((resolve) => setTimeout(resolve, latency));
      if (failing) throw new Error("The instance did not answer.");
      return view();
    },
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
        saves.push(expected);
        if (expected !== draft.revision) {
          return Promise.reject(new ApiError(412, "revision conflict", {}));
        }
        highest += 1;
        draft = { config, revision: highest };
        // The read after a retried save fails, where asked: the page keeps what it read.
        if (failAfterRetry && saves.length > 1) failing = true;
        return Promise.resolve({ revision: highest });
      }
    }
  };
  return {
    source,
    /** The revision each save expected. */
    saves,
    /** Another writer, or the page's own menu, discards the draft. */
    discard: () => {
      draft = { ...published };
    },
    /** Every read from now on takes this long, as over a network. */
    slowReads: (ms: number) => {
      latency = ms;
    },
    /** The read after a save that was made again fails. */
    failReadAfterRetry: () => {
      failAfterRetry = true;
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

  it("drops what was not saved with the discarded draft, and says no conflict", async () => {
    const held = instance();
    const queryClient = await mount(held.source);
    await settled(() => expect(resultName(editing)).toBe("Changed"));
    await act(async () => required(editing).set("result", { name: "Mine" }));
    expect(resultName(editing)).toBe("Mine");

    held.discard();
    await act(async () => queryClient.invalidateQueries());

    await settled(() => expect(resultName(editing)).toBe("Result"));
    expect(editing?.unsaved.size).toBe(0);
    expect(editing?.conflicts).toEqual([]);
    expect(editing?.dropped).toEqual([]);
  });

  it("saves on the published revision where the draft was discarded behind the page's back", async () => {
    const held = instance();
    await mount(held.source);
    await settled(() => expect(resultName(editing)).toBe("Changed"));

    // Another writer discards; the page has not read it again. The person renames a step
    // the discard left as it was. The read after the refused save lands before the reread
    // the save makes itself, as it does over a network.
    held.discard();
    held.slowReads(30);
    await act(async () => required(editing).set("start", { name: "Start now" }));
    await act(async () => required(editing).save());

    await settled(() => expect(editing?.saving).toBe(false));
    expect(held.saves).toEqual([3, 2]);
    expect(editing?.error).toBeUndefined();
    expect(editing?.conflicts).toEqual([]);
    await settled(() => expect(stepName(editing, "start")).toBe("Start now"));
    expect(resultName(editing)).toBe("Result");
    expect(editing?.unsaved.size).toBe(0);
  });

  it("never takes the discard again once a retried save made a newer revision", async () => {
    const held = instance();
    await mount(held.source);
    await settled(() => expect(resultName(editing)).toBe("Changed"));

    held.discard();
    held.slowReads(30);
    held.failReadAfterRetry();
    await act(async () => required(editing).set("start", { name: "Start now" }));
    await act(async () => required(editing).save());

    await settled(() => expect(editing?.saving).toBe(false));
    expect(held.saves).toEqual([3, 2]);
    // The page still holds the read that showed the discard; the saved revision stays.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(stepName(editing, "start")).toBe("Start now");
    expect(editing?.unsaved.size).toBe(0);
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
