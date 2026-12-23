import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  WORKFLOW_APPROVAL_EXPIRES_AFTER_MS,
  asCollaborationWorkspaceId,
  asUserId,
  type ModuleRecordResolver
} from "@work-shape/catalyst-core";
import { parseWorkflowManifest } from "@work-shape/catalyst-workflows";
import { clientInstanceId } from "./support/access-instance";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { required } from "./support/assertions";
import { withTestSql } from "./support/test-sql";
import {
  hangingAt,
  runSchema,
  workflowFixture,
  type WorkflowFixture
} from "./support/workflow-instance";
import { stepRunsOf } from "./support/workflow-runs";

// The `approval` step (EW-4) on Postgres, the engine's jobs and the Inbox of the API: who is
// asked and nobody else, a decision that counts once whichever process dies, the rejection
// path, the end after 7 days, and a person an earlier step names who may not see the subject.
// Acceptance checks 10, 26 and 51 of the Events, Workflows And Guardrails spec.

const ref = (step: string, path: string) => ({ ref: { step, path } });

function workflow(approval: Record<string, unknown>, more: unknown[] = []) {
  return {
    id: "onboarding",
    name: "Onboarding",
    runAs: "workflow-runner",
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
      ...more,
      {
        id: "decide",
        name: "Daten freigeben",
        type: "approval",
        text: { value: "Stimmen die Angaben?" },
        input: { Name: ref("start", "input.name") },
        ...approval
      },
      {
        id: "decided",
        name: "Freigegeben?",
        type: "condition",
        when: { ...ref("decide", "decision"), op: "equals", value: "approved" },
        then: [write("open_account")],
        else: [write("send_back")]
      },
      {
        id: "result",
        name: "Ergebnis",
        type: "output",
        input: { decision: ref("decide", "decision") }
      }
    ]
  };
}
const write = (id: string) => ({
  id,
  name: id,
  type: "operation",
  operation: "connection.crm.write",
  input: { client: { value: id }, note: { value: "x" } }
});

let open: WorkflowFixture | undefined;
afterEach(async () => {
  await open?.instance.close();
  open = undefined;
});

/** The instance with its Connection, the engine's clock, and one module's records. */
async function ready(resolve: ModuleRecordResolver["resolve"] = () => undefined) {
  const clock = { offsetMs: 0 };
  const place: { workspaceId?: string } = {};
  const t = await workflowFixture({
    definitions: "assets",
    now: () => new Date(Date.now() + clock.offsetMs),
    recordResolvers: [
      {
        module: "workflows",
        type: "record",
        workspaceOf: () =>
          place.workspaceId === undefined
            ? undefined
            : asCollaborationWorkspaceId(place.workspaceId),
        resolve
      }
    ]
  });
  open = t;
  await t.seedCrm();
  t.setBehaviour((_operation, input) => Promise.resolve({ received: input }));
  t.state.centralSettings = [{ operation: "connection.crm.write", value: "allow" }];
  await t.allow({ kind: "service_principal", id: t.principal.id }, "connection.use");
  return { t, clock, place };
}

async function publish(
  t: WorkflowFixture,
  manifest: { id: string; steps: unknown[] },
  expectedRevision: number | null = null
) {
  const params = { kind: "workflow", name: manifest.id };
  const written = await t.expectOk(t.admin.id, "assets.put", {
    params,
    payload: { config: { name: manifest.id, manifest }, expectedRevision }
  });
  const { revision } = z.object({ revision: z.number() }).parse(written.json());
  await t.expectOk(t.root.id, "assets.publish", { params, payload: { revision } });
}

const itemSchema = z.object({ id: z.string(), kind: z.string(), status: z.string() }).loose();
async function inbox(t: WorkflowFixture, userId: string, kind = "workflow_step") {
  const response = await t.call(userId, "approval_requests.list");
  // Who may review nothing and was never asked is refused the queue.
  if (response.statusCode === 403) return [];
  expect(response.statusCode).toBe(200);
  return z
    .object({ items: z.array(itemSchema) })
    .parse(response.json())
    .items.filter((item) => item.kind === kind);
}
const decide = (t: WorkflowFixture, userId: string, id: string, payload: Record<string, unknown>) =>
  t.call(userId, "approval_requests.decide", { params: { requestId: id }, payload });

async function run(t: WorkflowFixture, input: Record<string, unknown> = {}, test = false) {
  const response = await t.expectOk(t.root.id, test ? "workflows.test" : "workflows.start", {
    params: { workflow: "onboarding" },
    payload: { input: { name: "Muster GmbH", ...input } }
  });
  return runSchema.parse(response.json()).id;
}

const stepOf = async (t: WorkflowFixture, runId: string, stepId: string) =>
  (await stepRunsOf(t, runId)).find((step) => step.stepId === stepId);

async function untilAsked(t: WorkflowFixture, runId: string) {
  const worker = t.worker();
  for (let pass = 0; pass < 40; pass++) {
    await worker.runDue();
    if ((await stepOf(t, runId, "decide"))?.status === "waiting") return worker;
  }
  throw new Error("The step did not wait");
}

const written = (t: WorkflowFixture) =>
  t.executed.map((call) => z.object({ client: z.string() }).parse(call.input).client);

/** Runs a worker until it dies in its `at`th transaction. */
async function dies(t: WorkflowFixture, at: number) {
  const dying = hangingAt(t.workflows.jobHandlers, at);
  const worker = t.worker(dying.handlers);
  let reached = false;
  const arrived = dying.reached.then(() => {
    reached = true;
  });
  for (let pass = 0; pass < 20 && !reached; pass++) await Promise.race([worker.runDue(), arrived]);
  expect(reached).toBe(true);
  await worker.stop();
}

describe("the approval step", () => {
  it("asks the holders of the right on this Workflow and nobody else, and goes on once with their decision though the worker dies", async () => {
    const { t } = await ready();
    await publish(t, workflow({ to: { right: "workflow.use" } }));
    // Kai may use this Workflow; Lena may read and publish it, and approve another kind.
    const assetId = await t.assetId("workflow", "onboarding");
    await t.grant(t.kai.id, "workflow.use", { assetId });
    for (const action of ["workflow.read", "workflow.publish"])
      await t.grant(t.lena.id, action, { assetId });
    await t.allow({ kind: "user", id: t.lena.id }, "agent.approve");
    const runId = await run(t);
    await untilAsked(t, runId);

    expect(await inbox(t, t.lena.id)).toEqual([]);
    const [item] = await inbox(t, t.kai.id);
    expect(item).toMatchObject({ status: "pending", summary: "Daten freigeben" });
    const id = required(item).id;
    const opened = await t.expectOk(t.kai.id, "approval_requests.get", {
      params: { requestId: id }
    });
    expect(opened.json()).toMatchObject({
      preview: {
        workflow: { id: "onboarding", title: "Onboarding" },
        runId,
        step: { key: "decide", title: "Daten freigeben" },
        instruction: "Stimmen die Angaben?",
        inputs: [{ key: "Name", value: "Muster GmbH" }]
      }
    });
    for (const operation of ["approval_requests.get"] as const)
      expect(
        (await t.call(t.lena.id, operation, { params: { requestId: id } })).statusCode
      ).not.toBe(200);
    expect((await decide(t, t.lena.id, id, { decision: "approve" })).statusCode).not.toBe(200);
    // The run waits for an answer: nothing is sent back for changes.
    expect(
      (await decide(t, t.kai.id, id, { decision: "request_changes", comment: "x" })).statusCode
    ).toBe(422);
    expect(written(t)).toEqual([]);

    // Two clicks at once: one decision counts.
    const answers = await Promise.all([
      decide(t, t.kai.id, id, { decision: "approve" }),
      decide(t, t.kai.id, id, { decision: "reject" })
    ]);
    const won = answers.findIndex((answer) => answer.statusCode === 200);
    expect(answers.filter((answer) => answer.statusCode === 200)).toHaveLength(1);
    const decision = won === 0 ? "approved" : "rejected";
    // The worker takes the step up with the decision and dies before it ends the step.
    await dies(t, 2);
    expect((await stepOf(t, runId, "decide"))?.status).toBe("running");
    const done = await t.finish(runId, undefined, 400);
    expect(done).toMatchObject({ status: "done" });
    expect(JSON.parse(required(done.outputPreview).text)).toEqual({ decision });
    expect(written(t)).toEqual([won === 0 ? "open_account" : "send_back"]);
    const [output] = await withTestSql(
      (sql) =>
        sql<{ output: unknown }[]>`
        select output from workflow_step_runs where run_id = ${runId} and step_id = 'decide'`
    );
    expect(output?.output).toMatchObject({
      value: { decision, decidedBy: t.kai.id, comment: null }
    });
    expect((await decide(t, t.kai.id, id, { decision: "approve" })).statusCode).toBe(409);
  });

  it("asks the one person named, takes the rejection path with one click, and keeps nothing asked once the run's values go", async () => {
    const { t, clock } = await ready();
    await publish(t, workflow({ to: { user: { value: t.kai.id } } }));
    const runId = await run(t);
    await untilAsked(t, runId);
    expect(await inbox(t, t.admin.id)).toEqual([]);
    const id = required((await inbox(t, t.kai.id))[0]).id;
    expect((await decide(t, t.admin.id, id, { decision: "approve" })).statusCode).not.toBe(200);
    expect(
      (await decide(t, t.kai.id, id, { decision: "reject", comment: "Adresse fehlt" })).statusCode
    ).toBe(200);
    expect((await t.finish(runId)).status).toBe("done");
    expect(written(t)).toEqual(["send_back"]);

    clock.offsetMs = 400 * 24 * 60 * 60 * 1_000;
    await t.workflows.pruneRunData();
    const request = required(
      await t.stores.approvals.getApprovalRequest({ clientInstanceId, requestId: id })
    );
    expect(JSON.stringify(request)).not.toMatch(/Muster GmbH|Stimmen die|Adresse fehlt/u);
    expect(request.payload).toMatchObject({ workflowRunId: runId, step: { key: "decide" } });
  });

  it("fails at the step after 7 days without a decision and ends the request, but not before", async () => {
    const { t, clock } = await ready();
    await publish(t, workflow({ to: { user: { value: t.kai.id } } }));
    clock.offsetMs = -WORKFLOW_APPROVAL_EXPIRES_AFTER_MS + 60 * 60 * 1_000;
    const early = await run(t);
    await untilAsked(t, early);
    clock.offsetMs = -WORKFLOW_APPROVAL_EXPIRES_AFTER_MS - 60 * 60 * 1_000;
    const late = await run(t);
    await untilAsked(t, late);
    clock.offsetMs = 0;
    const earlyId = await requestOf(early);
    const lateId = await requestOf(late);
    const failed = await t.finish(late);
    expect(failed).toMatchObject({ status: "failed", error: { code: "approval_expired" } });
    expect((await stepOf(t, late, "decide"))?.status).toBe("failed");
    expect((await decide(t, t.kai.id, lateId, { decision: "approve" })).statusCode).toBe(409);
    expect((await inbox(t, t.kai.id)).filter(({ status }) => status === "pending")).toMatchObject([
      { id: earlyId }
    ]);
    // A decision made in time counts, though the time has passed when the worker comes.
    expect((await decide(t, t.kai.id, earlyId, { decision: "approve" })).statusCode).toBe(200);
    clock.offsetMs = 2 * 60 * 60 * 1_000;
    expect((await t.finish(early)).status).toBe("done");
    expect(written(t)).toEqual(["open_account"]);
  });

  it("takes the item back when the run is cancelled", async () => {
    const { t } = await ready();
    await publish(t, workflow({ to: { user: { value: t.kai.id } } }));
    const runId = await run(t);
    await untilAsked(t, runId);
    const id = await requestOf(runId);
    await t.expectOk(t.root.id, "workflows.cancel_run", { params: { runId } });
    expect((await decide(t, t.kai.id, id, { decision: "approve" })).statusCode).toBe(409);
    await t.worker().runDue();
    expect(written(t)).toEqual([]);
  });

  it("asks and tells a person an earlier step names only where they may see the subject", async () => {
    const seeing = new Set<string>();
    const { t, place } = await ready((id, { userId }) =>
      seeing.has(userId) && id === "r-1"
        ? { title: "Datensatz", text: "Text", page: "/records/r-1" }
        : undefined
    );
    place.workspaceId = await t.sharedWorkspace("Team");
    for (const user of [t.kai, t.lena])
      await t.stores.workspaces.addMembership({
        clientInstanceId,
        collaborationWorkspaceId: asCollaborationWorkspaceId(place.workspaceId),
        userId: asUserId(user.id),
        role: "member"
      });
    seeing.add(t.kai.id);
    const about = { module: "workflows", type: "record", id: ref("start", "input.record") };
    await publish(
      t,
      workflow({ to: { user: ref("start", "input.responsible") }, about }, [
        {
          id: "tell",
          name: "Hinweis",
          type: "notify",
          to: { users: [ref("start", "input.team")] },
          about,
          channels: ["inbox"],
          title: { value: "Neuer Datensatz" },
          text: { value: "Bitte ansehen" }
        }
      ])
    );
    const input = { record: "r-1", team: [t.kai.id, t.lena.id], responsible: t.kai.id };
    const seen = await run(t, input);
    await untilAsked(t, seen);
    expect(await inbox(t, t.kai.id)).toHaveLength(1);
    const notices = async (userId: string) => (await inbox(t, userId, "notice")).length;
    expect([await notices(t.kai.id), await notices(t.lena.id)]).toEqual([1, 0]);
    expect(JSON.parse(required((await stepOf(t, seen, "tell"))?.outputPreview).text)).toMatchObject(
      { addressees: 1, leftOut: 1 }
    );

    // Kai loses sight of it while he is asked: for as long, the item does not exist for him.
    const asked = { params: { requestId: await requestOf(seen) } };
    const membership = {
      clientInstanceId,
      collaborationWorkspaceId: asCollaborationWorkspaceId(place.workspaceId),
      userId: asUserId(t.kai.id)
    };
    const pending = async () => {
      const counted = await t.expectOk(t.kai.id, "approval_requests.count_pending");
      return z.object({ count: z.number() }).parse(counted.json()).count;
    };
    expect(await pending()).toBe(2);
    for (const [lose, regain] of [
      [
        () => t.stores.workspaces.removeMembership(membership),
        () => t.stores.workspaces.addMembership({ ...membership, role: "member" as const })
      ],
      [() => seeing.delete(t.kai.id), () => seeing.add(t.kai.id)]
    ] as const) {
      await lose();
      expect(await inbox(t, t.kai.id)).toEqual([]);
      expect(await pending()).toBe(1);
      expect((await t.call(t.kai.id, "approval_requests.get", asked)).statusCode).toBe(404);
      const refused = await decide(t, t.kai.id, asked.params.requestId, { decision: "approve" });
      expect(refused.statusCode).toBe(404);
      await regain();
    }
    expect(await inbox(t, t.kai.id)).toMatchObject([{ status: "pending" }]);
    expect(
      (await decide(t, t.kai.id, asked.params.requestId, { decision: "approve" })).statusCode
    ).toBe(200);

    // Lena is responsible and may not see it; the failure says neither who nor which record.
    const unseen = await run(t, { ...input, responsible: t.lena.id });
    const failed = await t.finish(unseen);
    expect(failed).toMatchObject({ status: "failed", error: { code: "approval_nobody_to_ask" } });
    expect(JSON.stringify(failed.error)).not.toMatch(new RegExp(`${t.lena.id}|Lena|r-1`, "u"));
    expect(await inbox(t, t.lena.id)).toEqual([]);
  });

  it("asks the person a row of a scoped Data Store names only within their own scope", async () => {
    const { t } = await ready();
    await scopedStore(t);
    const assetId = await t.assetId("data_store", "orders");
    for (const user of [t.kai, t.lena])
      await t.stores.access.createGrant({
        clientInstanceId,
        holderKind: "user",
        holderId: user.id,
        action: "data_store.read",
        effect: "allow",
        scopeKind: "asset",
        scopeId: assetId,
        grantedBy: asUserId(t.admin.id)
      });
    await t.stores.access.setScopeAssignment({
      clientInstanceId,
      dimension: "region",
      holderKind: "user",
      holderId: t.kai.id,
      effect: "allow",
      values: ["north"]
    });
    await publish(
      t,
      workflow({
        to: { user: ref("start", "input.responsible") },
        about: { dataStore: "orders", scope: { region: ref("start", "input.region") } }
      })
    );
    await untilAsked(t, await run(t, { responsible: t.kai.id, region: "north" }));
    expect(await inbox(t, t.kai.id)).toHaveLength(1);
    // Kai has another region, Lena reads the store and has none.
    for (const input of [
      { responsible: t.kai.id, region: "south" },
      { responsible: t.lena.id, region: "north" }
    ])
      expect(await t.finish(await run(t, input))).toMatchObject({
        status: "failed",
        error: { code: "approval_nobody_to_ask" }
      });
    expect(await inbox(t, t.kai.id)).toHaveLength(1);
    expect(await inbox(t, t.lena.id)).toEqual([]);
  });

  it("asks the tester in a test run, whoever the step names", async () => {
    const { t } = await ready();
    await publish(t, workflow({ to: { user: { value: t.kai.id } } }));
    const runId = await run(t, {}, true);
    await untilAsked(t, runId);
    expect(await inbox(t, t.kai.id)).toEqual([]);
    const id = required((await inbox(t, t.root.id))[0]).id;
    expect((await decide(t, t.root.id, id, { decision: "reject" })).statusCode).toBe(200);
    expect((await t.finish(runId)).status).toBe("done");
  });

  it("never reuses a decision in a re-run: it asks again, also on a newer version", async () => {
    const { t } = await ready();
    const manifest = workflow({ to: { user: { value: t.root.id } } });
    await publish(t, manifest);
    const first = await run(t);
    await untilAsked(t, first);
    expect(
      (await decide(t, t.root.id, await requestOf(first), { decision: "approve" })).statusCode
    ).toBe(200);
    expect((await t.finish(first)).status).toBe("done");

    const afterDecision = { code: "rerun_after_approval", step: "decide" };
    const refusedAfterIt = async () => {
      expect(await rerunRefusals(t, first)).toEqual({
        start: { code: "rerun_step_not_offered" },
        decide: undefined,
        decided: afterDecision,
        result: afterDecision
      });
      for (const fromStep of ["decided", "result"]) {
        const refused = await rerun(t, first, fromStep);
        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toMatchObject({
          error: { details: { reason: "rerun_after_approval", step: "decide" } }
        });
      }
    };
    await refusedAfterIt();
    // A newer version changes what follows the decision: still nobody goes on without it.
    const decided = Object(manifest.steps[2]);
    const newer = {
      ...manifest,
      steps: manifest.steps.with(2, { ...decided, then: [write("open_other_account")] })
    };
    await publish(t, newer, 1);
    await refusedAfterIt();
    expect(written(t)).toEqual(["open_account"]);

    const again = runSchema.parse((await rerun(t, first, "decide")).json()).id;
    await untilAsked(t, again);
    expect(await requestOf(again)).not.toBe(await requestOf(first));
    expect(written(t)).toEqual(["open_account"]);
  });

  it("offers no re-run after a block or a called Workflow that asks a person", async () => {
    const { t } = await ready();
    const asking = workflow({ to: { user: { value: t.root.id } } });
    const [, decide1, decided] = asking.steps;
    const child = {
      ...asking,
      id: "check",
      steps: asking.steps.with(0, {
        id: "start",
        name: "Start",
        type: "trigger",
        triggers: [{ kind: "parent" }]
      })
    };
    await publish(t, child);
    const call = {
      id: "call",
      name: "Prüfen",
      type: "workflow",
      workflow: "check",
      input: { name: ref("start", "input.name") }
    };
    const gate = {
      id: "gate",
      name: "Groß?",
      type: "condition",
      when: { ...ref("start", "input.name"), op: "equals", value: "Muster GmbH" },
      then: [decide1, decided],
      else: []
    };
    const parent = (steps: unknown[]) => ({
      ...asking,
      steps: [
        asking.steps[0],
        ...steps,
        { id: "result", name: "Ergebnis", type: "output", input: { done: { value: true } } }
      ]
    });
    await t.allow({ kind: "service_principal", id: t.principal.id }, "workflow.use");
    let revision: number | null = null;
    for (const asks of [gate, call]) {
      await publish(t, parent([asks]), revision);
      revision = 1;
      const runId = await run(t);
      const worker = t.worker();
      for (let pass = 0; pass < 40 && (await pendingItems(t)).length === 0; pass++)
        await worker.runDue();
      const id = required((await pendingItems(t))[0]).id;
      expect((await decide(t, t.root.id, id, { decision: "approve" })).statusCode).toBe(200);
      expect((await t.finish(runId)).status).toBe("done");
      expect(await rerunRefusals(t, runId)).toEqual({
        start: { code: "rerun_step_not_offered" },
        [asks.id]: undefined,
        result: { code: "rerun_after_approval", step: asks.id }
      });
      expect((await rerun(t, runId, "result")).statusCode).toBe(409);
    }
  });

  it("refuses a definition whose rejection would change nothing, or that asks an unchecked person", () => {
    const base = workflow({ to: { right: "workflow.use" } });
    const issues = (value: unknown) => {
      const result = parseWorkflowManifest(value);
      return result.ok ? [] : result.issues;
    };
    expect(issues(base)).toEqual([]);
    const [start, decide, , result] = base.steps;
    const unread = { ...base, steps: [start, decide, { ...Object(result), input: {} }] };
    expect(issues(unread)).toMatchObject([{ code: "approval_decision_unused" }]);
    expect(issues(workflow({ to: { user: ref("start", "input.who") } }))).toMatchObject([
      { path: "steps.decide.about" }
    ]);
    expect(issues(workflow({ to: { right: "workflow.enjoy" } }))).toMatchObject([
      { path: "steps.decide.to.right" }
    ]);
  });
});

const pendingItems = async (t: WorkflowFixture) =>
  (await inbox(t, t.root.id)).filter(({ status }) => status === "pending");

const rerun = (t: WorkflowFixture, runId: string, fromStep: string) =>
  t.call(t.root.id, "workflows.rerun", { params: { runId }, payload: { fromStep } });

/** Why the run is not re-run from each step outside its blocks; nothing where it is. */
async function rerunRefusals(t: WorkflowFixture, runId: string) {
  const response = await t.expectOk(t.root.id, "workflows.rerun_steps", { params: { runId } });
  const { items } = z
    .object({ items: z.array(z.object({ step: z.string(), refusal: z.unknown().optional() })) })
    .parse(response.json());
  return Object.fromEntries(items.map(({ step, refusal }) => [step, refusal]));
}

/** The request a run waits for. */
async function requestOf(runId: string): Promise<string> {
  const [step] = await withTestSql(
    (sql) =>
      sql<{ id: string }[]>`
      select approval_request_id as id from workflow_step_runs
      where run_id = ${runId} and step_id = 'decide'`
  );
  return required(step).id;
}

/** A published Data Store whose rows lie in a region, as its record says it stands. */
async function scopedStore(t: WorkflowFixture): Promise<void> {
  const name = "orders";
  await applyAtCurrentRevisions(t.stores.configAssets, {
    clientInstanceId,
    mutations: [
      {
        type: "upsert",
        kind: "data_store",
        name,
        config: { name, tables: { orders: { scope: { region: "region" } } } }
      }
    ]
  });
  const address = { clientInstanceId, kind: "data_store", name, revision: 1 };
  const stored = required(await t.stores.configAssets.getConfigAssetRevision(address));
  const id = await t.assetId("data_store", name);
  await t.stores.configAssets.publishConfigAssetRevision({
    ...address,
    assetId: id,
    revisionId: stored.id
  });
  const now = new Date().toISOString();
  await t.stores.dataStores.putDataStore({
    id,
    clientInstanceId,
    name,
    status: "ready",
    location: { host: "127.0.0.1", port: 5432, database: name },
    roles: { app: `${name}_app`, migration: `${name}_migration` },
    level: 0,
    migrations: [],
    targetRevision: 1,
    sizeLimitBytes: 1_000_000,
    conditions: [],
    createdAt: now,
    updatedAt: now
  });
}
