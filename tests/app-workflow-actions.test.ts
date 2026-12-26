import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createInstanceWorkflows,
  createJobWorker,
  resolveInstanceModules,
  type InstanceWorkflows
} from "@work-shape/catalyst-client-assembly";
import {
  APP_WORKFLOW_RUN_OUTPUT_MAX_BYTES,
  WORKFLOW_ASSET_KIND,
  appWorkflowRunOutput,
  asAgentRunId,
  asCollaborationWorkspaceId,
  asConversationId,
  asToolCallId,
  type AuthenticatedUser,
  type JobWorker,
  type Logger,
  type ModuleSnapshot,
  type OperationRegistry,
  type PlatformStores
} from "@work-shape/catalyst-core";
import { runOperation } from "@work-shape/catalyst-tool-execution";
import { clientInstanceId } from "./support/access-instance";
import {
  action,
  setupAppActions,
  type AppActionsInstance,
  type Frame
} from "./support/app-actions";
import { expectStatus } from "./support/app-instance";
import { getTestOperationCalls } from "./support/test-instance";
import { withTestSql } from "./support/test-sql";
import { instanceWorkflowAssetKind, runSchema } from "./support/workflow-instance";

// APP-6a: an App starts a published Workflow through a named action of kind `workflow`. The
// frame's call starts the run as the viewer, who needs only the right to use the App: its
// publisher was asked to use the Workflow (DP-1b). The frame
// follows the run it started through `apps.sessions.get_workflow_run`. A draft starts a test
// run (DP-1): of the Workflow's draft for a tester who may write it, else of its published
// revision, and never a live one. Real build, real call path, real engine on a real
// database, Workflows as published assets; the Workflow echoes the page it is given.
//
// Every test here fails without the change: the build refused an action file that names a
// Workflow, and a frame had no way to read a run.

const silent: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child: () => silent
};

const WORKFLOW = "visit-log";
const OTHER_WORKFLOW = "visit-other";
/** A Workflow with a draft and no published revision. */
const UNPUBLISHED_WORKFLOW = "visit-unpublished";

/** A Workflow that starts by hand and answers the page it was given. */
const visitWorkflow = (id: string) => ({
  id,
  name: "Visit log",
  inputs: {
    type: "object",
    properties: { page: { type: "string" }, source: { type: "string" } },
    additionalProperties: false
  },
  outputs: {
    type: "object",
    properties: { page: { type: "string" } },
    required: ["page"]
  },
  steps: [
    { id: "start", name: "Start by hand", type: "trigger", triggers: [{ kind: "manual" }] },
    {
      id: "result",
      name: "Result",
      type: "output",
      input: { page: { ref: { step: "start", path: "input.page" } } }
    }
  ]
});

const visitAction = (workflow: string) =>
  action([
    `workflow: ${workflow}`,
    "input:",
    "  schema: { type: object, properties: { page: { type: string } }, required: [page] }",
    '  mapping: { page: "{{page}}", source: app }'
  ]);

/**
 * The App `visits`: one button that starts the Workflow with the page it names. Its draft
 * adds one that starts a Workflow nobody has published.
 */
const visitsApp = (marker: string) => [
  {
    path: "app.yaml",
    text: JSON.stringify({ id: "visits", name: "Visits", kit: "1.3.0", entry: "index.html" })
  },
  { path: "index.html", text: `<!doctype html><title>Visits</title><p>${marker}</p>` },
  { path: "actions/log-visit.action.yaml", text: visitAction(WORKFLOW) },
  ...(marker === "draft"
    ? [{ path: "actions/log-unpublished.action.yaml", text: visitAction(UNPUBLISHED_WORKFLOW) }]
    : [])
];

const startedSchema = z.object({
  runId: z.string(),
  status: z.literal("done"),
  result: z.looseObject({ id: z.string(), workflow: z.string(), status: z.string() })
});
const followedSchema = z.object({
  id: z.string(),
  workflow: z.string(),
  status: z.string(),
  output: z.unknown().optional(),
  outputTruncated: z.boolean().optional(),
  mode: z.literal("test").optional(),
  workflowRevision: z
    .object({ kind: z.enum(["draft", "published"]), number: z.number().optional() })
    .optional(),
  simulatedSteps: z.array(z.string()).optional()
});

describe("an App that starts a Workflow", () => {
  let t: AppActionsInstance;
  let worker: JobWorker;

  beforeAll(async () => {
    let workflows: InstanceWorkflows | undefined;
    let modules: ModuleSnapshot | undefined;
    let stores: PlatformStores | undefined;
    let registry: OperationRegistry | undefined;
    const kind = instanceWorkflowAssetKind(
      () => {
        if (!stores) throw new Error("The instance is not set up");
        return stores;
      },
      () => registry
    );
    t = await setupAppActions({
      modules: { workflows: { enabled: true } },
      furtherKinds: [kind],
      server(instanceStores, config, built) {
        if (!built.operationCalls) throw new Error("The instance built no call path");
        stores = instanceStores;
        registry = built.operationCalls.registry;
        modules = resolveInstanceModules(config, []).snapshot;
        workflows = createInstanceWorkflows({
          modules,
          clientInstanceId,
          stores: instanceStores,
          operationCalls: built.operationCalls
        });
        return {};
      },
      register(route) {
        for (const register of workflows?.routes ?? []) register(route);
      }
    });
    if (!workflows || !modules) throw new Error("The instance did not build its server");
    // The App is published only with its Workflow live (DP-0).
    for (const id of [WORKFLOW, OTHER_WORKFLOW]) {
      const address = { kind: WORKFLOW_ASSET_KIND, name: id };
      const put = await t.expectOk(t.root.id, "assets.put", {
        params: address,
        payload: { config: { name: id, manifest: visitWorkflow(id) }, expectedRevision: null }
      });
      const { revision } = z.object({ revision: z.number() }).parse(put.json());
      await t.expectOk(t.root.id, "assets.publish", { params: address, payload: { revision } });
    }
    await t.expectOk(t.root.id, "assets.put", {
      params: { kind: WORKFLOW_ASSET_KIND, name: UNPUBLISHED_WORKFLOW },
      payload: {
        config: { name: UNPUBLISHED_WORKFLOW, manifest: visitWorkflow(UNPUBLISHED_WORKFLOW) },
        expectedRevision: null
      }
    });
    worker = createJobWorker({
      stores: t.stores,
      clientInstanceId,
      handlers: workflows.jobHandlers,
      modules,
      logger: silent
    });
    expectStatus(await t.putApp(t.admin.id, "visits", visitsApp("published")), 200);
    expectStatus(await t.publish(t.admin.id, "visits", 1), 200);
    expectStatus(await t.putApp(t.admin.id, "visits", visitsApp("draft")), 200);
  });
  afterAll(async () => {
    await worker.stop();
    await t.closeAll();
  });

  async function readRun(userId: string, frame: Frame, runId: string) {
    return t.call(userId, "apps.sessions.get_workflow_run", {
      params: { pageSessionId: frame.pageSessionId, runId },
      payload: frame.proof
    });
  }

  /** Runs what is due until the run has ended, and reads it as the frame follows it. */
  async function followToEnd(userId: string, frame: Frame, runId: string) {
    for (let pass = 0; pass < 50; pass++) {
      await worker.runDue();
      const response = await readRun(userId, frame, runId);
      expectStatus(response, 200);
      const run = followedSchema.parse(response.json());
      if (!["queued", "running", "waiting"].includes(run.status)) return run;
    }
    throw new Error(`Workflow Run ${runId} did not end`);
  }

  // DP-1b: the App is the gate for its Workflow. Fails without it: kai, who may use the App and
  // not the Workflow, was refused with workflow.use named, and the App's button failed for him.
  it("starts the published Workflow as a viewer who may use the App and not the Workflow, who follows the run to its result", async () => {
    // kai holds no right on any Workflow: only the publisher was asked it.
    expectStatus(
      await t.call(t.kai.id, "workflows.start", {
        params: { workflow: WORKFLOW },
        payload: { input: { page: "/outside" } },
        headers: { "idempotency-key": "outside-1" }
      }),
      403
    );
    const frame = await t.openApp(t.kai.id, "published", "visits");
    expect(await t.can(t.kai.id, frame)).toEqual({
      "log-visit": expect.not.stringMatching(/deny/u)
    });

    const response = await t.callAction(
      t.kai.id,
      frame,
      "log-visit",
      { page: "/pricing" },
      { "idempotency-key": "start-1" }
    );

    expectStatus(response, 200);
    const started = startedSchema.parse(response.json());
    expect(started.result.workflow).toBe(WORKFLOW);
    const run = await followToEnd(t.kai.id, frame, started.result.id);
    expect(run).toMatchObject({
      id: started.result.id,
      workflow: WORKFLOW,
      status: "done",
      output: { page: "/pricing" }
    });
    // The run names its starter and the call that started it, and the call what it started.
    const read = await t.call(t.root.id, "workflows.get_run", {
      params: { runId: started.result.id }
    });
    expect(runSchema.parse(read.json()).startedBy).toMatchObject({ kind: "user", id: t.kai.id });
    // The right to start is not the right to read: outside the frame, kai reads no run.
    const outside = await t.call(t.kai.id, "workflows.get_run", {
      params: { runId: started.result.id }
    });
    expectStatus(outside, 403);
    expect(t.refusal(outside)).toMatchObject({
      details: expect.objectContaining({ action: "workflow.read" })
    });
    expect(await t.runOf(started.runId)).toMatchObject({
      operation: "app.visits.log-visit",
      status: "done",
      origin: expect.objectContaining({ kind: "app", target: { workflow: WORKFLOW } })
    });
  });

  it("holds a start, and an agent's read of its run, to what the workspace that owns the Workflow set", async () => {
    const created = await t.expectOk(t.root.id, "workspaces.create", {
      payload: { name: "Owner of the Workflow" }
    });
    const owner = asCollaborationWorkspaceId(z.object({ id: z.string() }).parse(created.json()).id);
    const own = (kind: "workspace" | "instance") =>
      withTestSql(
        (sql) => sql`
          update config_assets
          set scope_kind = ${kind}, scope_id = ${kind === "workspace" ? owner : null}
          where kind = ${WORKFLOW_ASSET_KIND} and name = ${WORKFLOW}`
      );
    const frame = await t.openApp(t.kai.id, "published", "visits");
    const start = (key: string) =>
      t.callAction(t.kai.id, frame, "log-visit", { page: "/" }, { "idempotency-key": key });
    const about = await conversationAbout();
    const { deps } = await getTestOperationCalls(t.instance);
    const readAsAgent = async (runId: string) =>
      (
        await runOperation(
          {
            operation: "workflows.get_run",
            effect: "reading",
            input: { runId },
            actor: admin(),
            workspaceId: about.collaborationWorkspaceId,
            origin: {
              kind: "agent",
              agentName: "workshaper",
              agentRunId: asAgentRunId(`agent-run-${about.id}`),
              conversationId: asConversationId(about.id),
              toolCallId: asToolCallId(`tool-call-${about.id}`),
              toolName: "workflows.get_run"
            },
            correlationId: about.id
          },
          { ...deps, agentToolNames: () => Promise.resolve(["workflows.get_run"]) }
        )
      ).result;
    await own("workspace");
    try {
      const started = await start("owner-silent");
      expectStatus(started, 200);
      const runId = startedSchema.parse(started.json()).result.id;
      expect(await readAsAgent(runId)).toMatchObject({ status: "done" });
      t.state.centralSettings = [{ operation: "workflows.*", value: "deny", workspaceId: owner }];
      const refused = await start("owner-denies");
      expectStatus(refused, 403);
      expect(t.refusal(refused).code).toBe("POLICY_DENIED");
      expect(await readAsAgent(runId)).toMatchObject({
        status: "denied",
        reason: { kind: "policy" }
      });
    } finally {
      t.state.centralSettings = [];
      await own("instance");
    }
  });

  it("hands the frame a run's whole output of 5,000 characters, not the interface's preview of it (DP-0b)", async () => {
    const page = `/${"long-page/".repeat(500)}`;
    const frame = await t.openApp(t.root.id, "published", "visits");
    const response = await t.callAction(
      t.root.id,
      frame,
      "log-visit",
      { page },
      { "idempotency-key": "long-output-1" }
    );
    expectStatus(response, 200);
    const started = startedSchema.parse(response.json());

    const run = await followToEnd(t.root.id, frame, started.result.id);

    expect(page.length).toBeGreaterThan(5_000);
    expect(run.status).toBe("done");
    expect(run.output).toEqual({ page });
    expect(run.outputTruncated).toBeUndefined();
  });

  it("follows no run of a Workflow the App does not start, none of another viewer's frame, and none another viewer started", async () => {
    const other = await t.call(t.root.id, "workflows.start", {
      params: { workflow: OTHER_WORKFLOW },
      payload: {},
      headers: { "idempotency-key": "other-1" }
    });
    expectStatus(other, 200);
    const otherRun = runSchema.parse(other.json());
    const rootFrame = await t.openApp(t.root.id, "published", "visits");
    // The root may read every run, and still the frame reads only what its actions start.
    expectStatus(await readRun(t.root.id, rootFrame, otherRun.id), 404);

    const kaiFrame = await t.openApp(t.kai.id, "published", "visits");
    const started = startedSchema.parse(
      (
        await t.callAction(
          t.kai.id,
          kaiFrame,
          "log-visit",
          { page: "/mine" },
          { "idempotency-key": "start-2" }
        )
      ).json()
    );
    // Another person's frame is no proof for kai.
    expectStatus(await readRun(t.kai.id, rootFrame, started.result.id), 404);
    // The root may read kai's run outside, and still its frame follows only the root's own.
    expectStatus(await readRun(t.root.id, rootFrame, started.result.id), 404);
    expectStatus(await readRun(t.kai.id, kaiFrame, "wfr_none"), 404);
  });

  /** A click in the draft of `visits`, followed to its end as the frame follows it. */
  async function clickInDraft(userId: string, frame: Frame, page: string, key: string) {
    const response = await t.callAction(
      userId,
      frame,
      "log-visit",
      { page },
      { "idempotency-key": key }
    );
    expectStatus(response, 200);
    const started = startedSchema.parse(response.json());
    return { started, run: await followToEnd(userId, frame, started.result.id) };
  }

  it("starts a test run of the Workflow's draft for a tester who may write it, and nothing live (DP-1)", async () => {
    const live = await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: WORKFLOW });
    const frame = await t.openApp(t.admin.id, "draft", "visits");
    expect(await t.can(t.admin.id, frame)).toEqual({
      "log-visit": expect.not.stringMatching(/deny/u),
      "log-unpublished": expect.not.stringMatching(/deny/u)
    });

    const { started, run } = await clickInDraft(t.admin.id, frame, "/draft", "draft-visit");

    expect(run).toMatchObject({
      status: "done",
      output: { page: "/draft" },
      mode: "test",
      workflowRevision: { kind: "draft", number: 1 },
      simulatedSteps: []
    });
    // The click leaves its Operation Run with the target that says it was a test (ADR-0031).
    expect(await t.runOf(started.runId)).toMatchObject({ target: "test", effect: "changing" });
    // The run is a test run that names the App's draft and the action that started it.
    const stored = await t.stores.workflowRuns.readRun({ clientInstanceId, id: started.result.id });
    expect(stored).toMatchObject({
      mode: "test",
      startedBy: { kind: "user", id: t.admin.id },
      startedFrom: {
        kind: "app",
        app: "visits",
        action: "log-visit",
        workflowRevision: "draft"
      }
    });
    // A draft's Workflow with no published revision is tested too, by its writer.
    const unpublished = await t.callAction(
      t.admin.id,
      frame,
      "log-unpublished",
      { page: "/unpublished" },
      { "idempotency-key": "draft-unpublished" }
    );
    expectStatus(unpublished, 200);
    // Its parameters are checked as a call checks them.
    const invalid = await t.callAction(
      t.admin.id,
      frame,
      "log-visit",
      { path: "/draft" },
      { "idempotency-key": "draft-visit-invalid" }
    );
    expectStatus(invalid, 422);
    expect(t.refusal(invalid).details).toMatchObject({ reason: "input_invalid" });
    // Nothing live: every run the draft started is a test run.
    const after = await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: WORKFLOW });
    const liveIds = (runs: typeof live) =>
      runs.filter((one) => one.mode !== "test").map((one) => one.id);
    expect(liveIds(after)).toEqual(liveIds(live));
  });

  it("starts the published revision in mode test for a tester who may only use the Workflow, and refuses one who may not (DP-1)", async () => {
    const appId = await t.assetId("app", "visits");
    await t.withRight(t.kai.id, "app.write", { assetId: appId }, async () => {
      const frame = await t.openApp(t.kai.id, "draft", "visits");
      // In a draft App the tester's own rights apply: kai may not use the Workflow.
      const refused = await t.callAction(
        t.kai.id,
        frame,
        "log-visit",
        { page: "/refused" },
        { "idempotency-key": "draft-kai-refused" }
      );
      expectStatus(refused, 403);
      expect(t.refusal(refused)).toMatchObject({
        details: expect.objectContaining({ action: "workflow.use" })
      });

      const workflowId = await t.assetId(WORKFLOW_ASSET_KIND, WORKFLOW);
      await t.withRight(t.kai.id, "workflow.use", { assetId: workflowId }, async () => {
        const { started, run } = await clickInDraft(t.kai.id, frame, "/kai", "draft-kai");
        expect(run).toMatchObject({
          status: "done",
          output: { page: "/kai" },
          mode: "test",
          workflowRevision: { kind: "published", number: 1 }
        });
        expect(
          await t.stores.workflowRuns.readRun({ clientInstanceId, id: started.result.id })
        ).toMatchObject({ mode: "test", startedFrom: { workflowRevision: "published" } });
      });

      // A Workflow nobody published has no revision a tester who may not write it runs.
      const unpublishedId = await t.assetId(WORKFLOW_ASSET_KIND, UNPUBLISHED_WORKFLOW);
      await t.withRight(t.kai.id, "workflow.use", { assetId: unpublishedId }, async () => {
        const unavailable = await t.callAction(
          t.kai.id,
          frame,
          "log-unpublished",
          { page: "/none" },
          { "idempotency-key": "draft-kai-unpublished" }
        );
        expect(t.refusal(unavailable).details).toMatchObject({ reason: "workflow_unavailable" });
      });
    });
  });

  /** The admin as the call path names a person an agent acts for. */
  const admin = (): AuthenticatedUser => ({
    id: t.admin.id,
    externalUserId: t.admin.id,
    displayLabel: t.admin.displayLabel,
    roles: t.admin.roles,
    permissionRefs: t.admin.permissionRefs,
    clientInstanceId,
    authSource: "test"
  });

  /** A private conversation of the admin in the App's workspace, about `subject` if named. */
  async function conversationAbout(subject?: string) {
    const app = await t.stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: "app",
      name: "visits"
    });
    if (app?.scope.kind !== "workspace") throw new Error("The App has no workspace");
    const conversation = await t.stores.conversations.createConversation({
      visibility: "private",
      clientInstanceId,
      collaborationWorkspaceId: app.scope.workspaceId,
      createdByUserId: t.admin.id,
      createdByExternalUserId: t.admin.id,
      title: "Build visits",
      retainedUntil: "2099-01-01T00:00:00.000Z"
    });
    if (subject !== undefined) {
      await t.stores.conversations.setConversationSubject({
        clientInstanceId,
        conversationId: conversation.id,
        subject: { kind: "app", name: subject }
      });
    }
    return conversation;
  }

  /** `apps.try_action` as the agent of a conversation calls it. */
  async function tryAsAgent(conversationId: string, input: Record<string, unknown>) {
    const calls = await getTestOperationCalls(t.instance);
    return runOperation(
      {
        operation: "apps.try_action",
        effect: "changing",
        input: { app: "visits", ...input },
        actor: admin(),
        origin: {
          kind: "agent",
          agentName: "workshaper",
          agentRunId: asAgentRunId(`agent-run-${conversationId}`),
          conversationId: asConversationId(conversationId),
          toolCallId: asToolCallId(`tool-call-${conversationId}`),
          toolName: "apps.try_action"
        },
        correlationId: `try-${conversationId}`
      },
      // The agent holds the tool; which agents are offered it is the offer's own test.
      { ...calls.deps, agentToolNames: () => Promise.resolve(["apps.try_action"]) }
    );
  }

  // DP-2. Fails without it: an agent had no way to click an App's draft and asked the person to
  // publish the Workflow, or the App, in order to try them.
  it("lets an agent of a conversation about the App try its draft's workflow action: a test run of the Workflow's draft, and nothing live (DP-2)", async () => {
    const live = await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: WORKFLOW });
    // A conversation about no App, or about another, tries nothing.
    const elsewhere = await conversationAbout();
    const refused = await tryAsAgent(elsewhere.id, {
      action: "log-visit",
      input: { page: "/elsewhere" }
    });
    expect(refused.result).toMatchObject({
      status: "failed",
      error: { code: "FORBIDDEN", details: expect.objectContaining({ reason: "app_not_subject" }) }
    });

    const about = await conversationAbout("visits");
    const tried = await tryAsAgent(about.id, { action: "log-visit", input: { page: "/agent" } });

    expect(tried.result).toMatchObject({
      status: "done",
      output: {
        status: "done",
        target: "test",
        operationRunId: expect.any(String),
        workflowRun: {
          workflow: WORKFLOW,
          revision: { kind: "draft", number: 1 },
          runId: expect.any(String)
        }
      }
    });
    const output = z
      .object({ operationRunId: z.string(), workflowRun: z.object({ runId: z.string() }) })
      .parse(tried.result.status === "done" ? tried.result.output : undefined);
    // The click is the button's own run, made in the agent's conversation.
    expect(await t.runOf(output.operationRunId)).toMatchObject({
      operation: "app.visits.log-visit",
      target: "test",
      origin: expect.objectContaining({ kind: "app", appName: "visits", conversationId: about.id })
    });
    for (let pass = 0; pass < 50; pass++) await worker.runDue();
    expect(
      await t.stores.workflowRuns.readRun({ clientInstanceId, id: output.workflowRun.runId })
    ).toMatchObject({
      mode: "test",
      status: "done",
      startedBy: { kind: "user", id: t.admin.id },
      startedFrom: { kind: "app", app: "visits", action: "log-visit", workflowRevision: "draft" }
    });
    const after = await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: WORKFLOW });
    const liveIds = (runs: typeof live) =>
      runs.filter((one) => one.mode !== "test").map((one) => one.id);
    expect(liveIds(after)).toEqual(liveIds(live));
  });

  it("reviews what publishing the App's draft comes to: the App, the Workflows it calls, what is pending and what would refuse it (DP-2, DP-3)", async () => {
    const review = await t.call(t.admin.id, "apps.publish_review", { params: { app: "visits" } });
    expectStatus(review, 200);
    expect(review.json()).toMatchObject({
      app: {
        name: "visits",
        draftRevision: 2,
        publishedRevision: 1,
        pending: true,
        lastChangedBy: expect.any(String),
        refusals: []
      },
      workflows: [
        { name: UNPUBLISHED_WORKFLOW, pending: true, actions: ["log-unpublished"], refusals: [] },
        {
          name: WORKFLOW,
          pending: false,
          publishedRevision: 1,
          actions: ["log-visit"],
          // The try above started a test run of it.
          lastTestRun: expect.objectContaining({ runId: expect.any(String) })
        }
      ],
      // One Publish of the App makes the pending Workflow live with it.
      publishesTogether: true,
      ready: true
    });

    // A writer of the App who may not publish it, nor use its Workflows, is told each.
    const appId = await t.assetId("app", "visits");
    await t.withRight(t.kai.id, "app.write", { assetId: appId }, async () => {
      const kai = await t.call(t.kai.id, "apps.publish_review", { params: { app: "visits" } });
      expectStatus(kai, 200);
      const body = z
        .object({
          ready: z.boolean(),
          app: z.object({ refusals: z.array(z.object({ right: z.string().optional() })) })
        })
        .parse(kai.json());
      expect(body.ready).toBe(false);
      expect(body.app.refusals.map(({ right }) => right)).toEqual(
        expect.arrayContaining(["app.publish", "workflow.use"])
      );
    });
    // Whoever may not write the App reads no review of its draft.
    expectStatus(await t.call(t.kai.id, "apps.publish_review", { params: { app: "visits" } }), 403);
  });
});

// DP-0b: above the size of an action result a frame is told only that the output was cut. The
// engine keeps a run's output within the same size, so no run reaches the cap through a call.
describe("the output of a Workflow Run as a frame is answered it", () => {
  it("answers an output of exactly the cap whole, and one byte more as cut, counting bytes", () => {
    // `{"t":"…"}` is 8 bytes around the text.
    const atCap = { t: "y".repeat(APP_WORKFLOW_RUN_OUTPUT_MAX_BYTES - 8) };
    const overCap = { t: "y".repeat(APP_WORKFLOW_RUN_OUTPUT_MAX_BYTES - 7) };
    expect(appWorkflowRunOutput(atCap)).toEqual({ output: atCap });
    expect(appWorkflowRunOutput(overCap)).toEqual({ outputTruncated: true });
    // "ä" is two bytes as UTF-8: half the cap in characters is the whole cap in bytes.
    const wide = { t: "ä".repeat(APP_WORKFLOW_RUN_OUTPUT_MAX_BYTES / 2) };
    expect(appWorkflowRunOutput(wide)).toEqual({ outputTruncated: true });
  });
});
