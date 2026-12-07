import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  asAgentRunId,
  asCollaborationWorkspaceId,
  asConversationId,
  asUserId,
  PERSONAL_WORKSPACES_KEY,
  USAGE_BREAKDOWN_DIMENSIONS,
  USAGE_UNOWNED_WORKSPACE_KEYS,
  type ClientInstanceId,
  type ModelAttribution,
  type ModelSystemPurpose,
  type ModelUsageTotals,
  type UsageRateCardConfig
} from "@work-shape/catalyst-core";
import { ModelUsageGovernance } from "@work-shape/catalyst-usage-governance";
import { required } from "./support/assertions";
import { usePostgresSuite } from "./support/postgres-suite";
import { ensureTestUser } from "./support/test-store";

// LU-3: the daily sums carry the workspace, the App and the Workflow, every Personal Workspace
// as one key, and the Breakdown of each dimension sums to the same total (limits spec, check 13).
const rateCard: UsageRateCardConfig = {
  id: "customer",
  version: "2026-10",
  currency: "EUR",
  models: [
    {
      providerId: "azure-eu",
      model: "gpt-main",
      uncachedInputPricePerMillionTokens: 2,
      cachedInputPricePerMillionTokens: 0.5,
      outputPricePerMillionTokens: 8
    }
  ]
};

const cost = (totals: Pick<ModelUsageTotals, "settledCost">) =>
  totals.settledCost.uncachedInputCostMicros +
  totals.settledCost.cachedInputCostMicros +
  totals.settledCost.outputCostMicros +
  totals.settledCost.webSearchCostMicros;

describe("usage breakdown", () => {
  const db = usePostgresSuite("usagebreakdown");

  const governance = () =>
    new ModelUsageGovernance({
      store: db.store.usage,
      costs: { customer: rateCard },
      budget: {},
      safeguards: {}
    });

  const record = (
    clientInstanceId: ClientInstanceId,
    attribution: ModelAttribution,
    tokens = 1_000
  ) =>
    governance().recordModelUsage({
      clientInstanceId,
      attribution,
      providerId: "azure-eu",
      model: "gpt-main",
      correlationId: `corr_${randomUUID()}`,
      inputTokens: tokens,
      cachedInputTokens: 0,
      outputTokens: tokens,
      totalTokens: tokens * 2,
      source: "provider_reported"
    });

  const agentCall = (
    agentName: string,
    userId: string | undefined,
    workspaceId: string | undefined,
    extra: { operationRunId?: string } = {}
  ): ModelAttribution => ({
    kind: "agent_run",
    conversationId: asConversationId(`conv_${randomUUID()}`),
    runId: asAgentRunId(`run_${randomUUID()}`),
    agentName,
    ...(userId === undefined ? {} : { userId }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...extra
  });

  const systemCall = (
    purpose: ModelSystemPurpose,
    userId?: string,
    workspaceId?: string
  ): ModelAttribution => ({
    kind: "system",
    purpose,
    ...(userId === undefined ? {} : { userId }),
    ...(workspaceId === undefined ? {} : { workspaceId })
  });

  /**
   * Two people, one shared workspace and their two Personal Workspaces, a Workflow Run and an
   * App action: one call of each origin.
   */
  async function arrange(label: string) {
    const clientInstanceId = db.clientInstance(label);
    const anna = `${clientInstanceId}_anna`;
    const ben = `${clientInstanceId}_ben`;
    for (const id of [anna, ben]) await ensureTestUser(clientInstanceId, id);
    const shared = await db.store.workspaces.createWorkspace({
      clientInstanceId,
      kind: "shared",
      name: `team-${randomUUID().slice(0, 6)}`,
      creatorUserId: asUserId(anna)
    });
    const annaPersonal = await db.store.workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: asUserId(anna)
    });
    const benPersonal = await db.store.workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: asUserId(ben)
    });
    const workflowRunId = `wfrun_${randomUUID()}`;
    const appOperationRunId = `oprun_${randomUUID()}`;
    await db.sql`
      insert into workflow_runs (id, client_instance_id, workflow, definition_revision_id, mode,
        trigger, status, definition, input, principal_id, principal_name, principal_label,
        started_by, deadline_at, correlation_id, created_at, depth, root_run_id)
      values (${workflowRunId}, ${clientInstanceId}, 'weekly-digest', 'rev', 'live', 'schedule',
        'done', '{}', '{}', 'sp', 'sp', 'sp', '{}', now(), 'c', now(), 0, ${workflowRunId})`;
    await db.sql`
      insert into operation_runs (id, client_instance_id, operation, effect, actor_kind, actor_id,
        actor, origin_kind, origin, input_hash, status, correlation_id, created_at, updated_at,
        collaboration_workspace_id)
      values (${appOperationRunId}, ${clientInstanceId}, 'apps.action.run', 'changing', 'user',
        ${anna}, '{"kind": "user", "id": "usr", "label": "User"}', 'app',
        ${db.sql.json({ kind: "app", appName: "quote-desk", appRevisionId: "rev", actionName: "draft", pageSessionId: "ps" })},
        'hash', 'done', 'corr', now(), now(), ${shared.id})`;

    await record(clientInstanceId, agentCall("writer", anna, shared.id));
    await record(clientInstanceId, agentCall("writer", ben, shared.id), 2_000);
    await record(clientInstanceId, agentCall("writer", anna, annaPersonal.id));
    await record(clientInstanceId, agentCall("reader", ben, benPersonal.id), 3_000);
    await record(clientInstanceId, systemCall("conversation_title", anna, shared.id));
    await record(clientInstanceId, {
      kind: "workflow_step",
      workflowRunId,
      conversationId: asConversationId(`conv_${randomUUID()}`),
      runId: asAgentRunId(`run_${randomUUID()}`),
      agentName: "digest_writer"
    });
    await record(
      clientInstanceId,
      agentCall("quoter", anna, shared.id, { operationRunId: appOperationRunId })
    );
    await record(clientInstanceId, systemCall("knowledge_embedding", anna, shared.id));
    return { clientInstanceId, anna, ben, shared: shared.id as string };
  }

  const today = () => new Date().toISOString().slice(0, 10);
  const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  const breakdown = (
    clientInstanceId: ClientInstanceId,
    groupBy: Parameters<typeof db.store.usage.summarizeModelUsageBreakdown>[0]["groupBy"],
    filter?: Parameters<typeof db.store.usage.summarizeModelUsageBreakdown>[0]["filter"]
  ) =>
    db.store.usage.summarizeModelUsageBreakdown({
      clientInstanceId,
      from: today(),
      to: tomorrow(),
      groupBy,
      ...(filter === undefined ? {} : { filter })
    });

  // Fails without the change: the sums had no workspace, App or Workflow to group by.
  it("keys a shared workspace, every Personal Workspace as one, the App and the Workflow", async () => {
    const { clientInstanceId, shared } = await arrange("keys");

    const byWorkspace = await breakdown(clientInstanceId, "workspace");
    expect(new Map(byWorkspace.map((row) => [row.key, row.modelCallCount]))).toEqual(
      new Map([
        [USAGE_UNOWNED_WORKSPACE_KEYS.workflows, 1],
        [PERSONAL_WORKSPACES_KEY, 2],
        [shared, 5]
      ])
    );
    expect((await breakdown(clientInstanceId, "workflow")).map((row) => row.key)).toEqual([
      "",
      "weekly-digest"
    ]);
    expect((await breakdown(clientInstanceId, "app")).map((row) => row.key)).toEqual([
      "",
      "quote-desk"
    ]);
    expect(
      (await breakdown(clientInstanceId, "origin")).map((row) => [row.key, row.modelCallCount])
    ).toEqual([
      ["app", 1],
      ["conversation", 4],
      ["knowledge_base", 1],
      ["system", 1],
      ["workflow", 1]
    ]);
    // A Workflow's agent step names its agent; a call no agent made, what it was made for.
    expect((await breakdown(clientInstanceId, "agent")).map((row) => row.key)).toEqual([
      "digest_writer",
      ":purpose:conversation_title",
      ":purpose:knowledge_embedding",
      "quoter",
      "reader",
      "writer"
    ]);
    // A row opens the same table narrowed to it.
    expect(
      (await breakdown(clientInstanceId, "agent", { workspace: shared })).map((row) => [
        row.key,
        row.modelCallCount
      ])
    ).toEqual([
      [":purpose:conversation_title", 1],
      [":purpose:knowledge_embedding", 1],
      ["quoter", 1],
      ["writer", 2]
    ]);
  });

  // Fails without LU-5: a model call made inside an operation a Workflow step ran, such as a
  // search that embeds its query, carried no Workflow, so its cost stood under "no Workflow".
  it("names the Workflow of a model call that an operation step made", async () => {
    const clientInstanceId = db.clientInstance("opstep");
    const workflowRunId = `wfrun_${randomUUID()}`;
    const operationRunId = `oprun_${randomUUID()}`;
    await db.sql`
      insert into workflow_runs (id, client_instance_id, workflow, definition_revision_id, mode,
        trigger, status, definition, input, principal_id, principal_name, principal_label,
        started_by, deadline_at, correlation_id, created_at, depth, root_run_id)
      values (${workflowRunId}, ${clientInstanceId}, 'nightly-sync', 'rev', 'live', 'schedule',
        'done', '{}', '{}', 'sp', 'sp', 'sp', '{}', now(), 'c', now(), 0, ${workflowRunId})`;
    await db.sql`
      insert into operation_runs (id, client_instance_id, operation, effect, actor_kind, actor_id,
        actor, origin_kind, origin, input_hash, status, correlation_id, created_at, updated_at)
      values (${operationRunId}, ${clientInstanceId}, 'knowledge.search', 'reading', 'service_principal',
        'sp', '{"kind": "service", "id": "sp", "label": "Workflow"}', 'workflow',
        ${db.sql.json({ kind: "workflow", workflowRunId })},
        'hash', 'done', 'corr', now(), now())`;
    await record(clientInstanceId, agentCall("searcher", undefined, undefined, { operationRunId }));

    expect(
      (await breakdown(clientInstanceId, "workflow")).map((row) => [row.key, row.modelCallCount])
    ).toEqual([["nightly-sync", 1]]);
    expect(
      (await breakdown(clientInstanceId, "origin")).map((row) => [row.key, row.modelCallCount])
    ).toEqual([["workflow", 1]]);
  });

  // Fails without the change: indexing, a Workflow and a guardrail check that no workspace owns
  // stood under one unattributed row with what nobody can name.
  it("groups usage no workspace owns by what it was for, and leaves only the unknown unattributed", async () => {
    const clientInstanceId = db.clientInstance("unowned");
    const workflowRunId = `wfrun_${randomUUID()}`;
    await db.sql`
      insert into workflow_runs (id, client_instance_id, workflow, definition_revision_id, mode,
        trigger, status, definition, input, principal_id, principal_name, principal_label,
        started_by, deadline_at, correlation_id, created_at, depth, root_run_id)
      values (${workflowRunId}, ${clientInstanceId}, 'weekly-digest', 'rev', 'live', 'schedule',
        'done', '{}', '{}', 'sp', 'sp', 'sp', '{}', now(), 'c', now(), 0, ${workflowRunId})`;
    await record(clientInstanceId, systemCall("knowledge_page_reading"));
    await record(clientInstanceId, systemCall("knowledge_embedding"));
    await record(clientInstanceId, {
      kind: "workflow_step",
      workflowRunId,
      conversationId: asConversationId(`conv_${randomUUID()}`),
      runId: asAgentRunId(`run_${randomUUID()}`),
      agentName: "digest_writer"
    });
    await record(clientInstanceId, systemCall("guardrail_judge"));
    await record(clientInstanceId, systemCall("conversation_title"));

    const byWorkspace = await breakdown(clientInstanceId, "workspace");
    expect(new Map(byWorkspace.map((row) => [row.key, row.modelCallCount]))).toEqual(
      new Map([
        ["", 1],
        [USAGE_UNOWNED_WORKSPACE_KEYS.guardrailChecks, 1],
        [USAGE_UNOWNED_WORKSPACE_KEYS.knowledgeBases, 2],
        [USAGE_UNOWNED_WORKSPACE_KEYS.workflows, 1]
      ])
    );
    // A named row opens the same table narrowed to it.
    expect(
      (
        await breakdown(clientInstanceId, "agent", {
          workspace: USAGE_UNOWNED_WORKSPACE_KEYS.knowledgeBases
        })
      ).map((row) => row.key)
    ).toEqual([":purpose:knowledge_embedding", ":purpose:knowledge_page_reading"]);
  });

  // Fails without the change: the call of a Workflow's step named no workspace, as its
  // conversation names none.
  it("records the workspace that owns the Workflow of a step's call", async () => {
    const clientInstanceId = db.clientInstance("wfowner");
    const anna = `${clientInstanceId}_anna`;
    await ensureTestUser(clientInstanceId, anna);
    const shared = await db.store.workspaces.createWorkspace({
      clientInstanceId,
      kind: "shared",
      name: `team-${randomUUID().slice(0, 6)}`,
      creatorUserId: asUserId(anna)
    });
    const workflowRunId = `wfrun_${randomUUID()}`;
    await db.sql`
      insert into config_assets (id, client_instance_id, kind, name, scope_kind, scope_id, status,
        active_revision_id, created_at, updated_at)
      values (${`asset_${randomUUID()}`}, ${clientInstanceId}, 'workflow', 'team-digest',
        'workspace', ${shared.id}, 'active', 'rev', now(), now())`;
    await db.sql`
      insert into workflow_runs (id, client_instance_id, workflow, definition_revision_id, mode,
        trigger, status, definition, input, principal_id, principal_name, principal_label,
        started_by, deadline_at, correlation_id, created_at, depth, root_run_id)
      values (${workflowRunId}, ${clientInstanceId}, 'team-digest', 'rev', 'live', 'schedule',
        'done', '{}', '{}', 'sp', 'sp', 'sp', '{}', now(), 'c', now(), 0, ${workflowRunId})`;
    try {
      await record(clientInstanceId, {
        kind: "workflow_step",
        workflowRunId,
        conversationId: asConversationId(`conv_${randomUUID()}`),
        runId: asAgentRunId(`run_${randomUUID()}`),
        agentName: "digest_writer"
      });

      const [event] = await db.sql<{ workspace: string | null }[]>`
        select collaboration_workspace_id as workspace from model_usage_events
        where client_instance_id = ${clientInstanceId}`;
      expect(event?.workspace).toBe(shared.id);
      expect(
        (await breakdown(clientInstanceId, "workspace")).map((row) => [row.key, row.modelCallCount])
      ).toEqual([[shared.id, 1]]);
    } finally {
      await db.sql`delete from config_assets where client_instance_id = ${clientInstanceId}`;
    }
  });

  it("sums to the same total by every dimension (check 13)", async () => {
    const { clientInstanceId } = await arrange("totals");
    const days = await breakdown(clientInstanceId, "day");
    const total = days.reduce((sum, day) => sum + cost(day), 0);
    expect(total).toBeGreaterThan(0);
    const [whole] = await breakdown(clientInstanceId, "all");
    expect(whole && [cost(whole), whole.modelCallCount]).toEqual([total, 8]);
    for (const dimension of USAGE_BREAKDOWN_DIMENSIONS) {
      const rows = await breakdown(clientInstanceId, dimension);
      expect(rows.reduce((sum, row) => sum + cost(row), 0)).toBe(total);
      expect(rows.reduce((sum, row) => sum + row.modelCallCount, 0)).toBe(8);
    }
  });

  // The deploy step: rows a process of the previous release wrote under the empty keys, or no
  // sums at all, are put back under their keys by the reconciliation with scope `all`.
  it("re-keys the sums from the events with the reconciliation of everything", async () => {
    const { clientInstanceId, shared } = await arrange("rekey");
    const before = await breakdown(clientInstanceId, "workspace");
    await db.sql`delete from model_usage_daily_rollups where client_instance_id = ${clientInstanceId}`;
    expect(await breakdown(clientInstanceId, "workspace")).toEqual([]);

    await db.store.usage.reconcileModelUsage({ clientInstanceId, scope: "all" });

    expect(await breakdown(clientInstanceId, "workspace")).toEqual(before);
    expect(before.map((row) => row.key)).toContain(shared);
  });

  // An owner's figures per member come from the workspace's events: what a member did in
  // another workspace is not among them.
  it("sums a shared workspace's members from its events alone", async () => {
    const { clientInstanceId, shared, anna, ben } = await arrange("members");
    const start = new Date();
    start.setUTCDate(1);
    start.setUTCHours(0, 0, 0, 0);
    const members = await db.store.usage.summarizeWorkspaceMemberUsage({
      clientInstanceId,
      collaborationWorkspaceId: asCollaborationWorkspaceId(shared),
      from: start.toISOString(),
      to: new Date(Date.now() + 86_400_000).toISOString()
    });
    expect(members.map((member) => [member.userId, member.modelCallCount])).toEqual(
      [
        [anna, 4],
        [ben, 1]
      ].sort(([a], [b]) => String(a).localeCompare(String(b)))
    );
    const [sharedRow] = await breakdown(clientInstanceId, "day", { workspace: shared });
    expect(members.reduce((sum, member) => sum + cost(member), 0)).toBe(cost(required(sharedRow)));
  });

  it("lists each person's own month from their spend counter, without the product's calls", async () => {
    const { clientInstanceId, anna, ben } = await arrange("people");
    const spend = await db.store.usage.listUserMonthSpend({
      clientInstanceId,
      month: today().slice(0, 7)
    });
    // Anna's title and ingestion are not hers; her three agent calls are.
    expect(spend.map((person) => [person.userId, person.modelCallCount])).toEqual(
      [
        [anna, 3],
        [ben, 2]
      ].sort(([a], [b]) => String(a).localeCompare(String(b)))
    );
  });

  it("counts the activity of a period, of the instance and of one workspace", async () => {
    const { clientInstanceId, shared } = await arrange("activity");
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    const instance = await db.store.usage.countUsageActivity({ clientInstanceId, from, to });
    expect(instance).toEqual({
      activeUsers: 0,
      conversations: 0,
      agentRuns: 0,
      appActionRuns: 1,
      workflowRuns: 1
    });
    const workspace = await db.store.usage.countUsageActivity({
      clientInstanceId,
      from,
      to,
      collaborationWorkspaceId: asCollaborationWorkspaceId(shared)
    });
    expect(workspace).toEqual({
      activeUsers: 2,
      conversations: 3,
      agentRuns: 3,
      appActionRuns: 1,
      workflowRuns: 0
    });
  });
});
