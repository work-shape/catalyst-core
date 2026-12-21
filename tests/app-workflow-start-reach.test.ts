import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WORKFLOW_ASSET_KIND } from "@work-shape/catalyst-core";
import { clientInstanceId } from "./support/access-instance";
import {
  action,
  resultSchema,
  setupAppActions,
  type AppActionsInstance
} from "./support/app-actions";
import { expectStatus } from "./support/app-instance";
import { operationOf } from "./support/connection-operations";
import { issuePersonalKey, personalKeyServer, personalKeyToken } from "./support/personal-api-keys";
import { instanceWorkflowAssetKind } from "./support/workflow-instance";

// WF-OUT: an App published by a person can pass a closed Connection's data to a Workflow
// published with a key, which could copy it into a Data Store open to outside clients.
const textInput = [
  "input:",
  "  schema: { type: object, properties: { text: { type: string } }, required: [text] }",
  '  mapping: { text: "{{text}}" }'
];

const reader = (id: string, connection: string, workflow: string) => [
  {
    path: "app.yaml",
    text: JSON.stringify({
      id,
      name: "Reader",
      kit: "1.3.0",
      entry: "index.html",
      connections: [connection]
    })
  },
  { path: "index.html", text: "<!doctype html><title>Reader</title>" },
  {
    path: "actions/load.action.yaml",
    text: action([`connection: ${connection}`, "operation: echo", "effect: reading", ...textInput])
  },
  { path: "actions/keep.action.yaml", text: action([`workflow: ${workflow}`, ...textInput]) }
];

describe("the reach of an App that starts a Workflow", () => {
  let t: AppActionsInstance;
  let key: { authorization: string };

  beforeAll(async () => {
    t = await setupAppActions({
      modules: { workflows: { enabled: true }, personalApiKeys: { enabled: true } },
      furtherKinds: [
        instanceWorkflowAssetKind(
          () => t.stores,
          () => t.operationCalls.registry
        )
      ],
      server: (stores) => personalKeyServer(stores)
    });
    const scopes = ["workflow.read", "workflow.write", "workflow.publish", "workflow.use"];
    key = await personalKeyToken(t, (await issuePersonalKey(t, scopes, t.root.id)).secret);
  });
  afterAll(() => t.closeAll());

  async function publishWorkflow(workflow: string, publisher: "key" | "person", child?: string) {
    const params = { kind: WORKFLOW_ASSET_KIND, name: workflow };
    const manifest = {
      id: workflow,
      name: "Keep text",
      inputs: { type: "object", properties: { text: { type: "string" } } },
      outputs: { type: "object" },
      steps: [
        {
          id: "start",
          name: "Start",
          type: "trigger",
          triggers: [{ kind: "manual" }, { kind: "parent" }]
        },
        ...(child
          ? [{ id: "child", name: "Child", type: "workflow", workflow: child, input: {} }]
          : []),
        {
          id: "result",
          name: "Result",
          type: "output",
          input: { text: { ref: { step: "start", path: "input.text" } } }
        }
      ]
    };
    await t.expectOk(t.root.id, "assets.put", {
      params,
      payload: { config: { name: workflow, manifest }, expectedRevision: null }
    });
    await t.expectOk(t.root.id, "assets.publish", {
      params,
      payload: { revision: 1 },
      ...(publisher === "key" ? { headers: key } : {})
    });

    const asset = await t.stores.configAssets.getConfigAsset({ clientInstanceId, ...params });
    const revisionId = asset?.publishedRevisionId;
    if (!revisionId) throw new Error("The Workflow has no published revision");
    expect(
      await t.stores.workflowNotices.publishedByCredential({ clientInstanceId, revisionId })
    ).toBe(publisher === "key");
  }

  async function putReader(workflow: string, reach: "open" | "closed", other?: string) {
    const connection = `source-${workflow}-${reach}`;
    const exposure = reach === "open" ? ["bridge", "outside"] : ["bridge"];
    await t.seed(connection, { operations: [operationOf("echo", { exposure })] });
    const app = `read-${workflow}`;
    const files = reader(app, connection, workflow);
    if (other) {
      files.push({
        path: "actions/other.action.yaml",
        text: action([`workflow: ${other}`, ...textInput])
      });
    }
    expectStatus(await t.putApp(t.root.id, app, files), 200);
    return app;
  }

  async function publishReader(workflow: string, reach: "open" | "closed", other?: string) {
    const app = await putReader(workflow, reach, other);
    expectStatus(await t.publish(t.root.id, app, 1), 200);
    const asset = await t.stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: "app",
      name: app
    });
    if (!asset?.publishedRevisionId) throw new Error("The App has no published revision");
    return { app, revisionId: asset.publishedRevisionId };
  }

  const runs = (workflow: string) => t.stores.workflowRuns.listRuns({ clientInstanceId, workflow });

  async function click(workflow: string, app: string, mode: "published" | "draft" = "published") {
    const frame = await t.openApp(t.root.id, mode, app);
    const read = await t.callAction(t.root.id, frame, "load", { text: "one row" });
    expectStatus(read, 200);
    const { result } = resultSchema.parse(read.json());
    return t.callAction(t.root.id, frame, "keep", result, { "idempotency-key": workflow });
  }

  async function expectRefused(workflow: string, response: Awaited<ReturnType<typeof click>>) {
    expectStatus(response, 409);
    expect(t.refusal(response).details).toMatchObject({ reason: "reach_person_only", workflow });
    expect(response.body).toContain("the App that starts it");
    expect(response.body).not.toContain(`source-${workflow}`);
    expect(await runs(workflow)).toEqual([]);
  }

  // Supply an origin directly when the frame would no longer serve this revision.
  function fromOrigin(workflow: string, appRevisionId: string, appName?: string) {
    return t.invoke(
      t.root,
      "workflows.start",
      { workflow, input: { text: "one row" } },
      {
        effect: "changing",
        idempotencyKey: `${workflow}-${appName ?? "page"}-${appRevisionId}`,
        origin: {
          kind: "app",
          appName,
          appRevisionId,
          actionName: "keep",
          pageSessionId: "session"
        }
      }
    );
  }

  it("refuses a key-published Workflow when the App reads a closed Connection", async () => {
    const workflow = "keep-closed";
    await publishWorkflow(workflow, "key");
    const { app } = await publishReader(workflow, "closed");
    await expectRefused(workflow, await click(workflow, app));
  });

  it("starts a key-published Workflow when the App's reach is open", async () => {
    const workflow = "keep-open";
    await publishWorkflow(workflow, "key");
    const { app } = await publishReader(workflow, "open");
    expectStatus(await click(workflow, app), 200);
    expect(await runs(workflow)).toHaveLength(1);
  });

  it("starts a person-published Workflow even when the App reads a closed Connection", async () => {
    const workflow = "keep-person";
    await publishWorkflow(workflow, "person");
    const { app } = await publishReader(workflow, "closed");
    expectStatus(await click(workflow, app), 200);
    expect(await runs(workflow)).toHaveLength(1);
  });

  async function startThroughRelay(
    workflow: string,
    publisher: "key" | "person",
    reach: "open" | "closed"
  ) {
    const relay = `relay-${workflow}`;
    await publishWorkflow(workflow, publisher);
    await publishWorkflow(relay, "person", workflow);
    const { app } = await publishReader(relay, reach);
    expectStatus(await click(relay, app), 200);

    const [run] = await runs(relay);
    if (!run?.operationRunId) throw new Error("Missing App start Operation Run");
    return startFromRelay(workflow, run.id);
  }

  async function startFromRelay(workflow: string, workflowRunId: string) {
    const { result } = await t.invoke(
      t.root,
      "workflows.start",
      { workflow, input: { text: "one row" } },
      {
        effect: "changing",
        idempotencyKey: workflow,
        origin: { kind: "workflow", workflowRunId, stepRunId: "child" }
      }
    );
    return result;
  }

  it("refuses a key-published Workflow through a person-published relay from a closed App", async () => {
    const workflow = "keep-chain-closed";
    expect(await startThroughRelay(workflow, "key", "closed")).toMatchObject({
      status: "failed",
      error: { code: "CONFLICT", details: { reason: "reach_person_only", workflow } }
    });
    expect(await runs(workflow)).toEqual([]);
  });

  it.each(["age", "conversation"] as const)(
    "still refuses a closed App through a relay after %s cleanup deletes the start",
    async (cleanup) => {
      const workflow = `keep-chain-${cleanup}`;
      const relay = `relay-${workflow}`;
      await publishWorkflow(workflow, "key");
      await publishWorkflow(relay, "person", workflow);
      const page =
        cleanup === "conversation"
          ? await t.openPage(t.root.id, reader("page-reader", "crm", relay))
          : undefined;
      if (page) {
        // A Page simulates writes. Invoke the start with the origin of its real read.
        const read = await t.callAction(t.root.id, page, "load", { text: "one row" });
        expectStatus(read, 200);
        const { runId, result } = resultSchema.parse(read.json());
        const { origin } = await t.runOf(runId);
        if (origin.kind !== "app") throw new Error("Missing Page origin");
        const started = await t.invoke(
          t.root,
          "workflows.start",
          { workflow: relay, input: result },
          {
            effect: "changing",
            idempotencyKey: relay,
            origin: { ...origin, actionName: "keep", target: { workflow: relay } }
          }
        );
        expect(started.result.status).toBe("done");
      } else {
        const { app } = await publishReader(relay, "closed");
        expectStatus(await click(relay, app), 200);
      }
      const [run] = await runs(relay);
      if (!run?.operationRunId) throw new Error("Missing App start Operation Run");
      const ref = { clientInstanceId, id: run.operationRunId };
      expect(await t.stores.operationRuns.get(ref)).toMatchObject({ origin: { kind: "app" } });
      if (page) {
        await t.expectOk(t.root.id, "conversations.delete", {
          params: { conversationId: page.conversationId }
        });
      } else {
        await t.stores.operationRuns.deleteWithoutConversationOlderThan({
          clientInstanceId,
          days: 0,
          limit: 1000
        });
      }
      expect(await t.stores.operationRuns.get(ref)).toBeUndefined();
      expect(await startFromRelay(workflow, run.id)).toMatchObject({
        status: "failed",
        error: { code: "CONFLICT", details: { reason: "reach_person_only", workflow } }
      });
      expect(await runs(workflow)).toEqual([]);
    }
  );

  it("starts a key-published Workflow through a person-published relay from an open App", async () => {
    const workflow = "keep-chain-open";
    expect(await startThroughRelay(workflow, "key", "open")).toMatchObject({ status: "done" });
    expect(await runs(workflow)).toHaveLength(1);
  });

  it("starts a person-published Workflow through a person-published relay from a closed App", async () => {
    const workflow = "keep-chain-person";
    expect(await startThroughRelay(workflow, "person", "closed")).toMatchObject({ status: "done" });
    expect(await runs(workflow)).toHaveLength(1);
  });

  it("refuses an unknown App, a missing revision and a Page without an App name", async () => {
    const workflow = "keep-missing";
    await publishWorkflow(workflow, "key");
    const { app, revisionId } = await publishReader(workflow, "open");
    for (const [name, revision] of [
      ["missing", revisionId],
      [app, "missing"],
      [undefined, revisionId]
    ] as const) {
      expect((await fromOrigin(workflow, revision, name)).result).toMatchObject({
        status: "failed",
        error: { code: "CONFLICT", details: { reason: "reach_person_only", workflow } }
      });
    }
    expect(await runs(workflow)).toEqual([]);
  });

  it("treats a missing manifest as closed even when the published App is open", async () => {
    const workflow = "keep-manifest";
    await publishWorkflow(workflow, "key");
    const { app, revisionId } = await publishReader(workflow, "open");
    const assets = t.stores.configAssets;
    const read = assets.getConfigAssetRevisionById.bind(assets);
    const lookup = vi
      .spyOn(assets, "getConfigAssetRevisionById")
      .mockImplementation(async (input) => {
        const revision = await read(input);
        return revision && input.revisionId === revisionId ? { ...revision, config: {} } : revision;
      });
    try {
      expect((await fromOrigin(workflow, revisionId, app)).result).toMatchObject({
        status: "failed",
        error: { code: "CONFLICT", details: { reason: "reach_person_only", workflow } }
      });
      expect(await runs(workflow)).toEqual([]);
    } finally {
      lookup.mockRestore();
    }
  });

  it("checks a closed App draft on a test start even when the published App is open", async () => {
    const workflow = "keep-draft";
    await publishWorkflow(workflow, "key");
    const { app } = await publishReader(workflow, "open");
    await putReader(workflow, "closed");
    await expectRefused(workflow, await click(workflow, app, "draft"));
  });

  async function readerWithUnpublishedChild(workflow: string) {
    const child = `${workflow}-child`;
    await publishWorkflow(child, "person");
    await publishWorkflow(workflow, "key", child);
    const { app } = await publishReader(workflow, "open");
    await t.expectOk(t.root.id, "workflows.unpublish", { params: { workflow: child } });
    return app;
  }

  it("starts a test run from an open draft frame when the Workflow's child is unpublished", async () => {
    const workflow = "keep-test";
    const app = await readerWithUnpublishedChild(workflow);
    expectStatus(await click(workflow, app, "draft"), 200);
    expect(await runs(workflow)).toMatchObject([{ mode: "test" }]);
  });

  it("refuses a published frame for the Workflow's own reach when its child is unpublished", async () => {
    const workflow = "keep-live";
    const app = await readerWithUnpublishedChild(workflow);
    const response = await click(workflow, app);
    expectStatus(response, 409);
    expect(t.refusal(response).details).toMatchObject({ reason: "reach_person_only", workflow });
    expect(response.body).toContain("it now reads data");
    expect(response.body).not.toContain("the App that starts it");
    expect(await runs(workflow)).toEqual([]);
  });

  it("uses the open revision in the origin after a closed revision replaces it", async () => {
    const workflow = "keep-earlier";
    await publishWorkflow(workflow, "key");
    const { app, revisionId } = await publishReader(workflow, "open");
    await putReader(workflow, "closed");
    expectStatus(await t.publish(t.root.id, app, 2), 200);
    expect((await fromOrigin(workflow, revisionId, app)).result).toMatchObject({ status: "done" });
    expect(await runs(workflow)).toHaveLength(1);
  });

  it("reads Connection exposure again at the start", async () => {
    const workflow = "keep-changed";
    await publishWorkflow(workflow, "key");
    const { app } = await publishReader(workflow, "open");
    await t.seed(`source-${workflow}-open`, {
      operations: [operationOf("echo", { exposure: ["bridge"] })]
    });
    await expectRefused(workflow, await click(workflow, app));
  });

  it("checks the Workflow started by another action of the same App", async () => {
    const workflow = "keep-sibling";
    const other = "other-reader";
    await publishWorkflow(workflow, "key");
    await publishWorkflow(other, "person");
    const { app } = await publishReader(workflow, "open", other);
    await t.expectOk(t.root.id, "workflows.unpublish", { params: { workflow: other } });
    await expectRefused(workflow, await click(workflow, app));
  });

  it("still lets a person start the key-published Workflow by hand", async () => {
    const workflow = "keep-manual";
    await publishWorkflow(workflow, "key");
    await publishReader(workflow, "closed");
    await t.expectOk(t.root.id, "workflows.start", {
      params: { workflow },
      payload: { input: { text: "one row" } }
    });
    expect(await runs(workflow)).toHaveLength(1);
  });
});
