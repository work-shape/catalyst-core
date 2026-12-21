import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { asUserId, type CollaborationWorkspaceId } from "@work-shape/catalyst-core";
import { executeInboxConfirmedOperation } from "@work-shape/catalyst-tool-execution";
import {
  agent,
  clientInstanceId,
  setupAccessInstance,
  type AccessInstance
} from "./support/access-instance";
import { guardedEvents } from "./support/guardrails";
import { getTestJobs, getTestOperationCalls } from "./support/test-instance";

// A CLI publish of a workspace agent's draft that waits in its person's Inbox: the person's
// Allow, then an approver's approval, make the draft live (OP-4b, WS-PUB-1b).

/** How the CLI signs in, and what `--yes` adds. */
const UNATTENDED_KEY = { "x-test-key": "personal", "catalyst-unattended": "1" };

const waitingSchema = z.object({
  id: z.string(),
  status: z.literal("pending_confirmation"),
  approvalRequestId: z.string()
});
const requestSchema = z.looseObject({
  id: z.string(),
  kind: z.string(),
  status: z.string(),
  applyResult: z.looseObject({}).optional(),
  payload: z.looseObject({}).optional(),
  preview: z.looseObject({}).optional()
});

const instances: AccessInstance[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((t) => t.instance.close()));
});

async function setup() {
  const t = await setupAccessInstance({
    storedAssetSource: true,
    furtherToolNames: ["read_skill"],
    server: (stores) => ({
      operations: { events: guardedEvents(stores, {}, { shipped: "publish-approval-on" }).events }
    })
  });
  instances.push(t);
  const team = await t.sharedWorkspace("Team");
  await t.stores.workspaces.addMembership({
    clientInstanceId,
    collaborationWorkspaceId: team,
    userId: asUserId(t.kai.id),
    role: "member"
  });
  for (const bundle of ["builder", "publisher"])
    await t.grant(t.kai.id, bundle, { workspaceId: team });
  const live = (name: string) =>
    t.stores.configAssets.getConfigAsset({ clientInstanceId, kind: "agent", name });
  const create = (userId: string, name: string, workspaceId: CollaborationWorkspaceId) =>
    t.expectOk(userId, "assets.put", {
      params: { kind: "agent", name },
      payload: { config: agent(name), expectedRevision: null, workspaceId }
    });
  const push = async (userId: string, name: string, overrides: Record<string, unknown>) => {
    const asset = await live(name);
    if (!asset) throw new Error(`No agent '${name}'`);
    // A write over a draft names the draft it read.
    const draft = await t.stores.agentProposals.get({ clientInstanceId, agentId: asset.id });
    const response = await t.call(userId, "assets.put", {
      params: { kind: "agent", name },
      payload: {
        config: { ...(draft?.config ?? asset.config), ...overrides },
        expectedRevision: asset.revision,
        ...(draft ? { expectedDraftRevision: draft.revision } : {}),
        workspaceId: team
      }
    });
    expect(response.statusCode, response.body).toBe(200);
  };
  const publishYes = (userId: string, name: string, revision: number) =>
    t.call(userId, "assets.publish", {
      params: { kind: "agent", name },
      payload: { revision, workspaceId: team },
      headers: UNATTENDED_KEY
    });
  const decide = async (userId: string, requestId: string) => {
    const response = await t.call(userId, "approval_requests.decide", {
      params: { requestId },
      payload: { decision: "approve" }
    });
    await getTestJobs(t.instance).runDue();
    return response;
  };
  const request = async (userId: string, requestId: string) =>
    requestSchema.parse(
      (await t.expectOk(userId, "approval_requests.get", { params: { requestId } })).json()
    );
  const run = (runId: string) => t.stores.operationRuns.get({ clientInstanceId, id: runId });
  return { t, team, live, create, push, publishYes, decide, request, run };
}

describe("a CLI publish of a workspace agent's draft, confirmed in the Inbox", () => {
  it("still refuses closed reach after both Inbox confirmation and workspace approval", async () => {
    const { t, team, live, create, push, publishYes, decide, run } = await setup();
    await create(t.admin.id, "closed", team);
    await push(t.kai.id, "closed", { toolNames: ["known.tool"] });
    const waiting = waitingSchema.parse((await publishYes(t.kai.id, "closed", 1)).json());
    await decide(t.kai.id, waiting.approvalRequestId);
    const held = await run(waiting.id);
    expect(held?.status).toBe("pending_approval");
    await decide(t.admin.id, held?.approvalRequestId ?? "");
    expect(await run(waiting.id)).toMatchObject({
      status: "failed",
      error: {
        code: "FORBIDDEN",
        message: expect.stringContaining("The agent 'closed' reads data")
      }
    });
    expect(await live("closed")).toMatchObject({ revision: 1 });
  });

  it("goes live after the owner's Allow and an approver's approval", async () => {
    const { t, team, live, create, push, publishYes, decide, request, run } = await setup();
    await create(t.admin.id, "helper", team);
    await push(t.kai.id, "helper", { instructions: "Draft.", toolNames: ["read_skill"] });

    const filed = await publishYes(t.kai.id, "helper", 1);
    expect(filed.statusCode, filed.body).toBe(202);
    const waiting = waitingSchema.parse(filed.json());

    expect((await decide(t.kai.id, waiting.approvalRequestId)).statusCode).toBe(200);
    const held = await run(waiting.id);
    expect(held).toMatchObject({ status: "pending_approval" });
    const heldRequestId = held?.approvalRequestId ?? "";
    expect(heldRequestId).not.toBe(waiting.approvalRequestId);
    expect(await request(t.admin.id, heldRequestId)).toMatchObject({
      kind: "agent_publish",
      status: "pending"
    });

    const approved = await decide(t.admin.id, heldRequestId);
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await request(t.admin.id, heldRequestId)).toMatchObject({
      status: "approved",
      applyResult: { execution: "done" }
    });
    expect(await live("helper")).toMatchObject({ revision: 2, config: { instructions: "Draft." } });
  });
});

// The owner's Allow of their CLI publish is the approval where the owner,
// signed in, may decide the approval it would file; otherwise it files that approval.
describe("an owner's Allow that is the approval", () => {
  it("publishes at once for a holder of agent.approve on the workspace, with no agent_publish item", async () => {
    const { t, team, live, create, push, publishYes, decide, request, run } = await setup();
    await t.grant(t.kai.id, "agent.approve", { workspaceId: team });
    await create(t.admin.id, "approver-own", team);
    await push(t.kai.id, "approver-own", { instructions: "Draft.", toolNames: ["read_skill"] });
    const before = await t.stores.approvals.countApprovalRequests({
      clientInstanceId,
      kinds: ["agent_publish"]
    });
    const waiting = waitingSchema.parse((await publishYes(t.kai.id, "approver-own", 1)).json());
    // The card says nothing of a second person: the Allow is the approval.
    expect((await request(t.kai.id, waiting.approvalRequestId)).preview).not.toHaveProperty(
      "approvalFollows"
    );

    expect((await decide(t.kai.id, waiting.approvalRequestId)).statusCode).toBe(200);
    expect(await live("approver-own")).toMatchObject({ revision: 2 });
    expect(await run(waiting.id)).toMatchObject({
      status: "done",
      decision: {
        mode: "approved",
        reason: "approved_by_caller",
        by: t.kai.id,
        byLabel: t.kai.displayLabel
      }
    });
    expect(
      await t.stores.approvals.countApprovalRequests({ clientInstanceId, kinds: ["agent_publish"] })
    ).toBe(before);
    expect(await request(t.kai.id, waiting.approvalRequestId)).toMatchObject({
      status: "approved",
      applyResult: { execution: "done" }
    });
  });

  it("files the approval for a person who may not approve, and the card says so first", async () => {
    const { t, team, live, create, push, publishYes, decide, request, run } = await setup();
    await create(t.admin.id, "builder-own", team);
    await push(t.kai.id, "builder-own", { instructions: "Draft.", toolNames: ["known.tool"] });
    const waiting = waitingSchema.parse((await publishYes(t.kai.id, "builder-own", 1)).json());
    expect((await request(t.kai.id, waiting.approvalRequestId)).preview).toMatchObject({
      approvalFollows: true
    });
    await decide(t.kai.id, waiting.approvalRequestId);
    expect(await run(waiting.id)).toMatchObject({ status: "pending_approval" });
    expect(await live("builder-own")).toMatchObject({ revision: 1 });
  });

  it("asks the rights the owner holds when confirming: one taken away since filing files the approval", async () => {
    const { t, team, live, create, push, publishYes, decide, run } = await setup();
    const grantId = await t.grant(t.kai.id, "agent.approve", { workspaceId: team });
    await create(t.admin.id, "lost-right", team);
    await push(t.kai.id, "lost-right", { instructions: "Draft.", toolNames: ["known.tool"] });
    const waiting = waitingSchema.parse((await publishYes(t.kai.id, "lost-right", 1)).json());
    await t.stores.access.deleteGrant({ clientInstanceId, grantId });

    await decide(t.kai.id, waiting.approvalRequestId);
    expect(await run(waiting.id)).toMatchObject({ status: "pending_approval" });
    expect(await live("lost-right")).toMatchObject({ revision: 1 });
  });

  it("refuses a confirmation recorded by anybody but the person the call acts for", async () => {
    const { t, team, live, create, push, publishYes, decide, run } = await setup();
    await t.grant(t.kai.id, "agent.approve", { workspaceId: team });
    await create(t.admin.id, "someone-else", team);
    await push(t.kai.id, "someone-else", { instructions: "Draft.", toolNames: ["known.tool"] });
    const waiting = waitingSchema.parse((await publishYes(t.kai.id, "someone-else", 1)).json());
    // Nobody else reaches the item.
    expect((await decide(t.admin.id, waiting.approvalRequestId)).statusCode).toBe(404);

    // A decision written for another person, as no route writes it, runs nothing.
    const stored = await t.stores.approvals.getApprovalRequest({
      clientInstanceId,
      requestId: waiting.approvalRequestId
    });
    const held = await run(waiting.id);
    if (!stored || !held) throw new Error("The confirmation is not stored");
    await t.stores.operationRuns.approveWaiting({
      clientInstanceId,
      id: held.id,
      decision: {
        mode: "confirmed",
        by: t.admin.id,
        byLabel: t.admin.displayLabel,
        at: new Date().toISOString()
      }
    });
    const calls = await getTestOperationCalls(t.instance);
    const end = await executeInboxConfirmedOperation(
      {
        runId: held.id,
        call: {
          operation: held.operation,
          effect: held.effect,
          input: stored.payload.input,
          actor: { ...t.kai, externalUserId: t.kai.id, authSource: "test" },
          origin: held.origin,
          ...(held.workspaceId ? { workspaceId: held.workspaceId } : {}),
          correlationId: held.correlationId
        }
      },
      calls.deps,
      { requestId: waiting.approvalRequestId }
    );
    expect(end).toMatchObject({ execution: "refused", error: { code: "FORBIDDEN" } });
    expect(await run(waiting.id)).toMatchObject({ status: "denied" });
    expect(await live("someone-else")).toMatchObject({ revision: 1 });
  });
});

// A revision that goes live settles the requests to publish an earlier or the same one: they
// leave To decide at once with the reason, and stay readable where their requester reads them.
describe("requests a revision that went live overtook", () => {
  const listSchema = z.object({ items: z.array(requestSchema) });

  it("settles both CLI confirmations when an admin publishes the draft in the interface", async () => {
    const { t, team, live, create, push, publishYes, request, run } = await setup();
    await create(t.admin.id, "overtaken", team);
    await push(t.kai.id, "overtaken", { instructions: "First.", toolNames: ["known.tool"] });
    const first = waitingSchema.parse((await publishYes(t.kai.id, "overtaken", 1)).json());
    await push(t.kai.id, "overtaken", { instructions: "Second.", toolNames: ["known.tool"] });
    const second = waitingSchema.parse((await publishYes(t.kai.id, "overtaken", 2)).json());

    // An instance admin's own Publish of the draft: the newer revision goes live.
    const published = await t.call(t.admin.id, "assets.publish", {
      params: { kind: "agent", name: "overtaken" },
      payload: { revision: 2, workspaceId: team }
    });
    expect(published.statusCode, published.body).toBe(200);
    expect(await live("overtaken")).toMatchObject({ revision: 2 });

    const toDecide = listSchema.parse(
      (
        await t.expectOk(t.kai.id, "approval_requests.list", { query: { status: "pending" } })
      ).json()
    );
    expect(toDecide.items.map((item) => item.id)).not.toContain(first.approvalRequestId);
    expect(toDecide.items.map((item) => item.id)).not.toContain(second.approvalRequestId);
    expect(await request(t.kai.id, first.approvalRequestId)).toMatchObject({
      status: "superseded",
      applyResult: {
        execution: "refused",
        error: { code: "PUBLISH_OVERTAKEN", liveRevision: 2, alreadyLive: false }
      },
      payload: { inputRemoved: true }
    });
    expect(await request(t.kai.id, second.approvalRequestId)).toMatchObject({
      status: "superseded",
      applyResult: {
        error: { code: "PUBLISH_OVERTAKEN", liveRevision: 2, alreadyLive: true }
      }
    });
    for (const waiting of [first, second])
      expect(await run(waiting.id)).toMatchObject({ status: "denied" });
    // Its requester reads it among their requests, as settled.
    const mine = listSchema.parse(
      (await t.expectOk(t.kai.id, "approval_requests.list_mine")).json()
    );
    expect(
      mine.items.filter((item) =>
        [first.approvalRequestId, second.approvalRequestId].includes(item.id)
      )
    ).toHaveLength(2);
  });

  it("settles the approval filed after an Allow when another revision goes live", async () => {
    const { t, team, live, create, push, publishYes, decide, request, run } = await setup();
    await create(t.admin.id, "held-then-overtaken", team);
    await push(t.kai.id, "held-then-overtaken", {
      instructions: "Kai.",
      toolNames: ["known.tool"]
    });
    const waiting = waitingSchema.parse(
      (await publishYes(t.kai.id, "held-then-overtaken", 1)).json()
    );
    await decide(t.kai.id, waiting.approvalRequestId);
    const heldRequestId = (await run(waiting.id))?.approvalRequestId ?? "";
    expect(await request(t.admin.id, heldRequestId)).toMatchObject({ status: "pending" });

    // The admin writes a draft of their own over Kai's and publishes it.
    await push(t.admin.id, "held-then-overtaken", { instructions: "Admin." });
    const published = await t.call(t.admin.id, "assets.publish", {
      params: { kind: "agent", name: "held-then-overtaken" },
      payload: { revision: 2, workspaceId: team }
    });
    expect(published.statusCode, published.body).toBe(200);
    expect(await live("held-then-overtaken")).toMatchObject({
      revision: 2,
      config: { instructions: "Admin." }
    });

    expect(await request(t.admin.id, heldRequestId)).toMatchObject({
      kind: "agent_publish",
      status: "superseded",
      applyResult: { error: { code: "PUBLISH_OVERTAKEN", alreadyLive: false } }
    });
    const count = z
      .looseObject({ count: z.number() })
      .parse((await t.expectOk(t.admin.id, "approval_requests.count_pending")).json());
    expect(count.count).toBe(0);
    expect(await run(waiting.id)).toMatchObject({ status: "denied" });
  });

  it("leaves a request filed against the live revision as it is now", async () => {
    const { t, team, create, push, publishYes, request } = await setup();
    await create(t.admin.id, "other-agent", team);
    await create(t.admin.id, "still-waits", team);
    await push(t.kai.id, "still-waits", { instructions: "Kai.", toolNames: ["known.tool"] });
    const waiting = waitingSchema.parse((await publishYes(t.kai.id, "still-waits", 1)).json());
    // Another agent goes live: nothing of this request moved.
    await push(t.admin.id, "other-agent", { instructions: "Other." });
    await t.expectOk(t.admin.id, "assets.publish", {
      params: { kind: "agent", name: "other-agent" },
      payload: { revision: 1, workspaceId: team }
    });
    expect(await request(t.kai.id, waiting.approvalRequestId)).toMatchObject({
      status: "pending"
    });
  });
});

describe("a publish of what is live already", () => {
  it("answers at once that nothing is to do, files no request, and still publishes a draft", async () => {
    const { t, team, live, create, push, publishYes } = await setup();
    await create(t.admin.id, "live-only", team);
    const kinds = ["operation_call", "agent_publish"];
    const before = await t.stores.approvals.countApprovalRequests({ clientInstanceId, kinds });
    for (const response of [
      await publishYes(t.kai.id, "live-only", 1),
      await t.call(t.admin.id, "assets.publish", {
        params: { kind: "agent", name: "live-only" },
        payload: { revision: 1, workspaceId: team }
      })
    ]) {
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json()).toMatchObject({
        error: {
          code: "CONFLICT",
          message: expect.stringContaining("is already live") as unknown,
          details: { reason: "already_live", liveRevision: 1 }
        }
      });
    }
    expect(await t.stores.approvals.countApprovalRequests({ clientInstanceId, kinds })).toBe(
      before
    );

    // A draft beside it is no live revision: its publish waits as before.
    await push(t.kai.id, "live-only", { instructions: "Draft.", toolNames: ["known.tool"] });
    expect((await publishYes(t.kai.id, "live-only", 1)).statusCode).toBe(202);
    expect(await live("live-only")).toMatchObject({ revision: 1 });
  });
});

// Who holds `agent.approve` only on the agent's workspace, and not on the instance, approves
// their own publish with their own click: the Allow of their CLI call ("an owner's Allow that
// is the approval" above) and their Publish in Studio. The right is asked where the agent is
// when the call runs.
describe("a workspace approver's own publish", () => {
  const agentPublishes = (t: AccessInstance) =>
    t.stores.approvals.countApprovalRequests({ clientInstanceId, kinds: ["agent_publish"] });

  it("goes live on their Publish in Studio, with no agent_publish item", async () => {
    const { t, team, live, create, push } = await setup();
    await t.grant(t.kai.id, "agent.approve", { workspaceId: team });
    await create(t.admin.id, "studio-own", team);
    await push(t.kai.id, "studio-own", { instructions: "Draft.", toolNames: ["known.tool"] });
    const before = await agentPublishes(t);
    const published = await t.call(t.kai.id, "assets.publish", {
      params: { kind: "agent", name: "studio-own" },
      payload: { revision: 1, workspaceId: team }
    });
    expect(published.statusCode, published.body).toBe(200);
    expect(await live("studio-own")).toMatchObject({ revision: 2 });
    expect(await agentPublishes(t)).toBe(before);
  });

  it("files the item for an approver of another workspace only", async () => {
    const { t, live, create, push, publishYes, decide, run: runOf, team } = await setup();
    const other = await t.sharedWorkspace("Other");
    await t.grant(t.kai.id, "agent.approve", { workspaceId: other });
    await create(t.admin.id, "elsewhere", team);
    await push(t.kai.id, "elsewhere", { instructions: "Draft.", toolNames: ["known.tool"] });
    const waiting = waitingSchema.parse((await publishYes(t.kai.id, "elsewhere", 1)).json());
    expect((await decide(t.kai.id, waiting.approvalRequestId)).statusCode).toBe(200);
    expect(await runOf(waiting.id)).toMatchObject({ status: "pending_approval" });
    expect(await live("elsewhere")).toMatchObject({ revision: 1 });
    // Studio as well: the click waits for an approver.
    const clicked = await t.call(t.kai.id, "assets.publish", {
      params: { kind: "agent", name: "elsewhere" },
      payload: { revision: 1, workspaceId: team }
    });
    expect(clicked.statusCode, clicked.body).toBe(202);
  });

  it("approves nothing where the agent moved to a workspace they do not approve in after the Allow", async () => {
    const { t, team, live, create, push, publishYes, run: runOf } = await setup();
    const other = await t.sharedWorkspace("Other");
    await t.grant(t.kai.id, "agent.approve", { workspaceId: team });
    // Kai may still publish where it moves; only the approve right stays behind.
    for (const bundle of ["builder", "publisher"])
      await t.grant(t.kai.id, bundle, { workspaceId: other });
    await create(t.admin.id, "moving", team);
    await push(t.kai.id, "moving", { instructions: "Draft.", toolNames: ["known.tool"] });
    const waiting = waitingSchema.parse((await publishYes(t.kai.id, "moving", 1)).json());
    // The Allow is recorded; before its job runs, the agent moves.
    const allowed = await t.call(t.kai.id, "approval_requests.decide", {
      params: { requestId: waiting.approvalRequestId },
      payload: { decision: "approve" }
    });
    expect(allowed.statusCode, allowed.body).toBe(200);
    const asset = await live("moving");
    if (!asset) throw new Error("No agent 'moving'");
    await t.stores.configAssets.moveConfigAssets({
      clientInstanceId,
      to: { kind: "workspace", workspaceId: other },
      assets: [
        {
          id: asset.id,
          from: { kind: "workspace", workspaceId: team },
          activeRevisionId: asset.activeRevisionId,
          ...(asset.publishedRevisionId ? { publishedRevisionId: asset.publishedRevisionId } : {})
        }
      ]
    });
    await getTestJobs(t.instance).runDue();
    // The call named the agent in the workspace it left: it ends there, nothing published and
    // nothing approved, and the agent's draft waits for a publish where it is now.
    expect(await runOf(waiting.id)).toMatchObject({
      status: "failed",
      error: { code: "NOT_FOUND", unexecuted: true }
    });
    expect(await live("moving")).toMatchObject({ revision: 1 });
    expect(
      await t.stores.approvals.countApprovalRequests({
        clientInstanceId,
        kinds: ["agent_publish"],
        status: "pending"
      })
    ).toBe(0);
  });
});

// A request its requester may decide themselves is theirs in To decide: the other holders of
// the right still decide it, and find it when they ask for the requests others may decide.
describe("a request its requester may decide", () => {
  const countSchema = z.looseObject({ count: z.number(), othersOwn: z.number() });
  const listSchema = z.object({ items: z.array(requestSchema.extend({ canDecide: z.boolean() })) });
  const pendingIds = async (
    t: AccessInstance,
    userId: string,
    query: Record<string, string> = { status: "pending" }
  ) =>
    listSchema
      .parse((await t.expectOk(userId, "approval_requests.list", { query })).json())
      .items.map((entry) => [entry.id, entry.canDecide] as const);
  const counted = async (t: AccessInstance, userId: string) =>
    countSchema.parse((await t.expectOk(userId, "approval_requests.count_pending", {})).json());
  // From the CLI: never its caller's own approval, so it waits also for a person who may
  // approve it.
  const publish = (t: AccessInstance, team: string, userId: string, name: string) =>
    t.call(userId, "assets.publish", {
      params: { kind: "agent", name },
      payload: { revision: 1, workspaceId: team },
      headers: { "x-test-key": "personal" }
    });

  it("is listed and counted for the requester alone, and another approver can still decide it", async () => {
    const { t, team, live, create, push, decide, request } = await setup();
    await t.grant(t.kai.id, "agent.approve", { workspaceId: team });
    await create(t.admin.id, "own-call", team);
    await push(t.kai.id, "own-call", { instructions: "Draft.", toolNames: ["read_skill"] });
    const held = await publish(t, team, t.kai.id, "own-call");
    expect(held.statusCode, held.body).toBe(202);
    const requestId = z
      .object({ approvalRequestId: z.string() })
      .parse(held.json()).approvalRequestId;
    expect(await request(t.kai.id, requestId)).toMatchObject({
      kind: "agent_publish",
      requesterDecides: true
    });

    expect(await pendingIds(t, t.kai.id)).toEqual([[requestId, true]]);
    expect(await counted(t, t.kai.id)).toMatchObject({ count: 1, othersOwn: 0 });
    // The admin gets no entry and no badge, but finds it and may decide it.
    expect(await pendingIds(t, t.admin.id)).toEqual([]);
    expect(await counted(t, t.admin.id)).toMatchObject({ count: 0, othersOwn: 1 });
    expect(await pendingIds(t, t.admin.id, { scope: "others_own" })).toEqual([[requestId, true]]);

    const approved = await decide(t.admin.id, requestId);
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await live("own-call")).toMatchObject({ revision: 2 });
    expect(await counted(t, t.admin.id)).toMatchObject({ count: 0, othersOwn: 0 });
    // Decided, it is in the admin's decided list as any other.
    expect((await pendingIds(t, t.admin.id, { scope: "decided" })).map(([id]) => id)).toContain(
      requestId
    );
  });

  it("goes to the approvers as before where the requester may not decide it", async () => {
    const { t, team, create, push, request } = await setup();
    await create(t.admin.id, "their-call", team);
    await push(t.kai.id, "their-call", { instructions: "Draft.", toolNames: ["known.tool"] });
    const held = await publish(t, team, t.kai.id, "their-call");
    expect(held.statusCode, held.body).toBe(202);
    const requestId = z
      .object({ approvalRequestId: z.string() })
      .parse(held.json()).approvalRequestId;
    expect((await request(t.admin.id, requestId)).requesterDecides).toBeUndefined();
    expect(await pendingIds(t, t.admin.id)).toEqual([[requestId, true]]);
    expect(await counted(t, t.admin.id)).toMatchObject({ count: 1, othersOwn: 0 });
    expect(await pendingIds(t, t.admin.id, { scope: "others_own" })).toEqual([]);
  });
});
