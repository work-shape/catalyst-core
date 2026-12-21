import { describe, expect, it } from "vitest";
import {
  asAgentRunId,
  asConversationId,
  asToolCallId,
  createPlatformId,
  type ApprovalRequest,
  type ConversationId
} from "@work-shape/catalyst-core";
import { fixture } from "./support/operation-approval";
import { withTestSql } from "./support/test-sql";

// What is written into a Workflow run whose values are already pruned: a held call that was
// approved before the prune and runs after it, and a request decided after it. The call runs as
// any other; what it answered and what the decider wrote stay out, as the prune removed them.
// Who decided, when and what came of it stay.

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** A Workflow run thread and the prune of the run's values. */
async function runThread(f: Fixture, status: "done" | "running" = "done") {
  const runId = createPlatformId<"WorkflowRunId">("wfrun");
  const threadId = asConversationId(createPlatformId("conv"));
  await withTestSql(async (sql) => {
    await sql`insert into workflow_runs (id, client_instance_id, workflow, definition_revision_id,
        mode, trigger, status, input, principal_id, principal_name, principal_label, started_by,
        deadline_at, correlation_id, created_at, finished_at)
      values (${runId}, ${f.clientInstanceId}, 'deploys', 'rev_wf', 'live', 'manual', ${status},
        '{}'::jsonb, 'sp_deploys', 'deploys', 'Deploys',
        ${sql.json({ kind: "user", id: "requester", label: "Requester" })},
        now() + interval '1 day', 'corr', now() - interval '40 days',
        case when ${status} = 'done' then now() - interval '40 days' end)`;
    await sql`insert into conversations (id, client_instance_id, kind, workflow_run_id, visibility,
        title, status, created_at, updated_at, retained_until)
      values (${threadId}, ${f.clientInstanceId}, 'run_thread', ${runId}, 'private', 'Deploy',
        'active', now(), now(), now() + interval '30 days')`;
  });
  return {
    threadId,
    whileRunLocked: <T>(work: () => Promise<T>, onWait?: (pid: number) => Promise<void>) =>
      withTestSql((sql) =>
        sql.begin(async (tx) => {
          if (status === "running") {
            await tx`select id from workflow_runs where id = ${runId} for update`;
          } else {
            await tx`update workflow_runs set data_pruned_at = now() where id = ${runId}`;
          }
          const write = work();
          const pid = await waitForLock(write, "write");
          if (pid !== undefined) await onWait?.(pid);
          if (status === "done") {
            // The prune must still be free to update the agent and then its call.
            // Keep the wait intact here so a racing confirmation can still be decided.
            await tx`update agent_runs set resume_state = resume_state
              where conversation_id = ${threadId}`;
            await tx`update operation_runs set decision = decision - 'comment'
              where conversation_id = ${threadId}`;
          }
          return { write, waited: pid !== undefined };
        })
      ),
    /** A call linked to the run by its thread alone. */
    holds: (operationRunId: string) =>
      withTestSql(
        (sql) =>
          sql`update operation_runs set conversation_id = ${threadId} where id = ${operationRunId}`
      ),
    /** A step of the run made the call: origin `workflow`, in no thread. */
    stepHolds: (operationRunId: string) =>
      withTestSql(
        (sql) =>
          sql`update operation_runs set origin_kind = 'workflow',
            origin = ${sql.json({ kind: "workflow", workflowRunId: runId, stepRunId: "wfstep_1" })}
            where id = ${operationRunId}`
      ),
    prune: () =>
      f.app.stores.workflowRuns.markRunDataPruned({
        clientInstanceId: f.clientInstanceId,
        id: runId,
        prunedAt: new Date().toISOString()
      })
  };
}

async function agentCall(f: Fixture, threadId: ConversationId, kind: "approval" | "confirmation") {
  const held = await f.hold();
  const agentRunId = createPlatformId("run");
  const input = createPlatformId("msg");
  const owner = await f.userId("Requester");
  const origin = {
    kind: "agent",
    agentRunId,
    agentName: "deployer",
    toolCallId: "call_1",
    toolName: "deploy",
    conversationId: threadId
  };
  await withTestSql(async (sql) => {
    await sql`insert into messages (id, client_instance_id, conversation_id, role, text, created_at, metadata)
      values (${input}, ${f.clientInstanceId}, ${threadId}, 'user', 'deploy', now(), '{}'::jsonb)`;
    await sql`insert into agent_runs (id, client_instance_id, conversation_id, owner_user_id,
        input_message_id, agent_name, status, started_at, updated_at, correlation_id)
      values (${agentRunId}, ${f.clientInstanceId}, ${threadId}, ${owner}, ${input},
        'deployer', 'running', now(), now(), 'corr')`;
    await sql`update operation_runs set conversation_id = ${threadId}, origin_kind = 'agent',
      origin = ${sql.json(origin)} where id = ${held.runId}`;
    if (kind === "approval") {
      await sql`update approval_requests set origin = ${sql.json(origin)}::jsonb - 'kind' - 'toolName'
        where id = ${held.requestId}`;
    } else {
      await sql`update operation_runs set status = 'pending_confirmation', approval_request_id = null
        where id = ${held.runId}`;
      await sql`update agent_runs set status = 'waiting_for_decision',
        resume_state = ${sql.json({ waiting: [{ operationRunId: held.runId, toolCallId: origin.toolCallId }] })}
        where id = ${agentRunId}`;
    }
  });
  return { ...held, agentRunId };
}

const rowsOf = (runId: string, requestId: string) =>
  withTestSql(async (sql) => ({
    call: (await sql`select * from operation_runs where id = ${runId}`)[0],
    request: (await sql`select * from approval_requests where id = ${requestId}`)[0]
  }));

// Match the Workflow run query in this file's database. A second writer must not
// mistake the first writer's wait for its own.
async function waitForLock(write: Promise<unknown>, writer: "write" | "prune", excludePid = 0) {
  const query =
    writer === "prune" ? 'update "workflow_runs" %' : '%"data_pruned_at" from "workflow_runs"%';
  let finished = false;
  const finish = () => {
    finished = true;
  };
  write.then(finish, finish);
  return withTestSql(async (sql) => {
    let blockedPid: number | undefined;
    await expect
      .poll(
        async () => {
          const [row] = await sql<{ pid: number }[]>`select pid from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query like ${query} and pid <> ${excludePid}
              and cardinality(pg_blocking_pids(pid)) > 0`;
          blockedPid = row?.pid;
          return blockedPid !== undefined || finished;
        },
        { timeout: 5000 }
      )
      .toBe(true);
    return blockedPid;
  });
}

describe("a held call racing the prune of its Workflow run", () => {
  it.each([
    { status: "running", holder: "an engine step" },
    { status: "done", holder: "the prune" }
  ] as const)(
    "waits for $holder, refuses competing decisions immediately and drops comments only after pruning",
    async ({ status }) => {
      const f = await fixture();
      const thread = await runThread(f, status);
      const held =
        status === "running" ? await agentCall(f, thread.threadId, "approval") : await f.hold();
      if (status === "done") await thread.holds(held.runId);
      const decide = () => f.decide("approver", held.requestId, "approve", "Confirmed by phone");

      const { write, waited } = await thread.whileRunLocked(decide, async (pid) => {
        const competing = f.decide("second", held.requestId, "reject");
        expect(await waitForLock(competing, "write", pid)).toBeUndefined();
        const response = await competing;
        expect(response.statusCode).toBe(409);
        expect(response.body).toContain("being decided right now");
      });
      expect((await write).statusCode).toBe(200);
      expect(waited).toBe(true);
      const request = await f.stored(held.requestId);
      if (status === "running") expect(request.decision?.comment).toBe("Confirmed by phone");
      else expect(request.decision).not.toHaveProperty("comment");
    }
  );

  it("steers a waiting confirmation without waiting for the Workflow run", async () => {
    const f = await fixture();
    const thread = await runThread(f, "running");
    const held = await agentCall(f, thread.threadId, "confirmation");
    const authorUserId = await f.userId("Requester");
    const followUpId = createPlatformId("followup");
    await withTestSql(async (sql) => {
      await sql`update agent_runs set authorization_context = '{}'::jsonb where id = ${held.agentRunId}`;
      await sql`insert into conversation_follow_ups (id, client_instance_id, conversation_id,
        author_user_id, text, mode, status, position, agent_name, authorization_context, created_at, updated_at)
        values (${followUpId}, ${f.clientInstanceId}, ${thread.threadId}, ${authorUserId},
          'Leave it', 'queue', 'pending', 1, 'deployer', '{}'::jsonb, now(), now())`;
    });

    const { write, waited } = await thread.whileRunLocked(() =>
      f.app.stores.followUps.steer({
        clientInstanceId: f.clientInstanceId,
        conversationId: thread.threadId,
        followUpId,
        authorUserId
      })
    );
    expect(await write).toMatchObject({ mode: "steer", dispatchedRunId: held.agentRunId });
    expect(waited).toBe(false);
    const call = await f.run(held.runId);
    expect(call).toMatchObject({ status: "denied", denial: { reason: "steered" } });
    expect(call.decision?.comment).toBeUndefined();
  });

  it("declines without waiting for the Workflow run when there is no comment", async () => {
    const f = await fixture();
    const thread = await runThread(f, "running");
    const held = await agentCall(f, thread.threadId, "confirmation");
    const { write, waited } = await thread.whileRunLocked(() =>
      f.app.call("operations.decide", {
        headers: f.as("requester"),
        params: { runId: held.runId },
        payload: { decision: "decline" }
      })
    );
    expect((await write).statusCode).toBe(200);
    expect(waited).toBe(false);
  });

  it.each(["after", "during"])(
    "keeps no reason for a tool call declined %s pruning",
    async (when) => {
      const f = await fixture();
      const thread = await runThread(f);
      if (when === "after") expect(await thread.prune()).toBe(true);
      const held = await agentCall(f, thread.threadId, "confirmation");
      const decide = () =>
        f.app.call("operations.decide", {
          headers: f.as("requester"),
          params: { runId: held.runId },
          payload: { decision: "decline", reason: "Private reason" }
        });
      if (when === "during") {
        const { write, waited } = await thread.whileRunLocked(decide);
        expect((await write).statusCode).toBe(200);
        expect(waited).toBe(true);
      } else expect((await decide()).statusCode).toBe(200);
      const { call } = await rowsOf(held.runId, held.requestId);
      expect(call).toMatchObject({
        status: "denied",
        decision: { mode: "declined" },
        error: { denial: { kind: "declined" } }
      });
      expect(call?.decision).not.toHaveProperty("comment");
      expect(call?.error.denial).not.toHaveProperty("comment");
      const [event] = await withTestSql(
        (sql) => sql`select payload from agent_run_observations where run_id = ${held.agentRunId}`
      );
      expect(event?.payload).toMatchObject({ type: "tool_decision_recorded", outcome: "declined" });
      expect(event?.payload).not.toHaveProperty("reason");
    }
  );

  it.each(["step", "agent"])(
    "waits for the prune before finishing an approved %s call and keeps no answer or comment",
    async (source) => {
      const f = await fixture();
      const run = await runThread(f);
      const held =
        source === "agent" ? await agentCall(f, run.threadId, "approval") : await f.hold();
      if (source === "step") await run.stepHolds(held.runId);
      const ref = { clientInstanceId: f.clientInstanceId, id: (await f.run(held.runId)).id };
      const at = new Date().toISOString();
      const decision = { mode: "approved", by: "approver", at } as const;
      await f.app.stores.operationRuns.resume({ ...ref, startedAt: at, decision });

      const { write, waited } = await run.whileRunLocked(() =>
        f.app.stores.operationRuns.finish({
          ...ref,
          end: {
            status: "done",
            finishedAt: at,
            output: { value: "answer" },
            decision: { ...decision, comment: "Confirmed by phone" }
          }
        })
      );
      expect(await write).toMatchObject({ status: "done" });
      const { call } = await rowsOf(held.runId, held.requestId);
      expect(call).toMatchObject({ status: "done", output: null, decision });
      expect(call?.decision).not.toHaveProperty("comment");
      expect(waited).toBe(true);
    }
  );

  it.each(["thread", "step"])(
    "makes the prune wait for a %s decision and scrub its committed comment",
    async (source) => {
      const f = await fixture();
      const run = await runThread(f);
      const held = await f.hold();
      if (source === "thread") await run.holds(held.runId);
      else await run.stepHolds(held.runId);

      let prune!: Promise<boolean>;
      const decided = await f.app.stores.approvals.transitionPendingApprovalRequest({
        clientInstanceId: f.clientInstanceId,
        requestId: held.requestId,
        resolve: async () => {
          prune = run.prune();
          expect(await waitForLock(prune, "prune")).toBeDefined();
          return {
            status: "approved",
            decision: {
              approved: true,
              decidedBy: "approver",
              decidedByLabel: "Approver",
              decidedAt: new Date().toISOString(),
              comment: "Confirmed by phone"
            }
          };
        }
      });
      expect(decided.decision?.comment).toBe("Confirmed by phone");
      expect(await prune).toBe(true);
      expect((await f.stored(held.requestId)).decision).not.toHaveProperty("comment");
    }
  );
});

describe("a held call of a pruned Workflow run", () => {
  it("approved before the prune runs after it and keeps no answer or comment", async () => {
    const f = await fixture();
    const thread = await runThread(f);
    const anna = await f.hold("anna-deploy", "key-anna");
    await thread.holds(anna.runId);
    // A call of no run, approved and run alike: its answer and comment stay.
    const bert = await f.hold("bert-deploy", "key-bert");
    expect(
      (await f.decide("approver", anna.requestId, "approve", "Anna confirmed by phone")).statusCode
    ).toBe(200);
    expect(
      (await f.decide("approver", bert.requestId, "approve", "Bert confirmed by phone")).statusCode
    ).toBe(200);
    // Queued at prune time: the prune leaves the request its input, to run the call from.
    expect(await thread.prune()).toBe(true);
    expect((await f.stored(anna.requestId)).payload.input).toMatchObject({ name: "anna-deploy" });

    await f.runJobs();

    // Both calls ran, as the person who made them.
    expect(f.executed.sort()).toEqual(["requester:anna-deploy", "requester:bert-deploy"]);
    const left = await rowsOf(anna.runId, anna.requestId);
    expect(left.call).toMatchObject({
      status: "done",
      output: null,
      decision: { mode: "approved", by: expect.any(String), at: expect.any(String) }
    });
    expect(left.call?.decision).not.toHaveProperty("comment");
    expect(left.request).toMatchObject({
      status: "approved",
      decision: { approved: true, decidedBy: expect.any(String) },
      apply_result: { runId: anna.runId, requestId: anna.requestId, execution: "done" },
      payload: { runId: anna.runId, inputRemoved: true }
    });
    expect(left.request?.decision).not.toHaveProperty("comment");
    expect(JSON.stringify(left)).not.toMatch(/Anna|anna-deploy/);

    const kept = await rowsOf(bert.runId, bert.requestId);
    expect(kept.call).toMatchObject({
      status: "done",
      output: { value: { name: "bert-deploy" } },
      decision: { comment: "Bert confirmed by phone" }
    });
    expect(kept.request?.decision).toMatchObject({ comment: "Bert confirmed by phone" });
  });

  it("decided after the prune keeps who decided and how it ended, without comment or answer", async () => {
    const f = await fixture();
    const thread = await runThread(f);
    const carla = await f.hold("carla-deploy", "key-carla");
    const dora = await f.hold("dora-deploy", "key-dora");
    const erik = await f.hold("erik-deploy", "key-erik", "requester", { mode: "not-found" });
    for (const held of [carla, dora, erik]) await thread.holds(held.runId);
    // Still open at prune time: each keeps the input its decision needs.
    expect(await thread.prune()).toBe(true);
    expect((await f.stored(dora.requestId)).payload.input).toMatchObject({ name: "dora-deploy" });

    expect((await f.approve("approver", carla.requestId, "Carla confirmed")).statusCode).toBe(200);
    expect(
      (await f.decide("approver", dora.requestId, "reject", "Dora is on leave")).statusCode
    ).toBe(200);
    expect((await f.approve("approver", erik.requestId, "Erik confirmed")).statusCode).toBe(200);

    expect(f.executed.sort()).toEqual(["requester:carla-deploy", "requester:erik-deploy"]);
    const approved = await rowsOf(carla.runId, carla.requestId);
    expect(approved.call).toMatchObject({ status: "done", output: null });
    expect(approved.request).toMatchObject({
      status: "approved",
      apply_result: { execution: "done" },
      payload: { inputRemoved: true }
    });
    const rejected = await rowsOf(dora.runId, dora.requestId);
    expect(rejected.call?.status).toBe("denied");
    expect(rejected.request).toMatchObject({
      status: "rejected",
      decision: { approved: false, decidedBy: expect.any(String) }
    });
    const failed = await rowsOf(erik.runId, erik.requestId);
    expect(failed.call?.status).toBe("failed");
    // A failure keeps its code, not its message.
    expect(failed.request?.apply_result).toEqual({
      runId: erik.runId,
      requestId: erik.requestId,
      execution: "failed",
      error: { code: "NOT_FOUND" }
    });
    for (const rows of [approved, rejected, failed]) {
      expect(rows.call?.decision ?? {}).not.toHaveProperty("comment");
      expect(rows.request?.decision).not.toHaveProperty("comment");
    }
    // A declined call's denial names who declined it, not what they wrote.
    expect(rejected.call?.error).toMatchObject({ denial: { kind: "declined" } });
    expect(JSON.stringify([approved, rejected, failed])).not.toMatch(
      /Carla|Dora|Erik|carla-deploy|dora-deploy|erik-deploy/
    );
  });

  it("of the run's own steps keeps no answer or comment written after the prune", async () => {
    const f = await fixture();
    const run = await runThread(f);
    const gina = await f.hold("gina-deploy", "key-gina");
    const hans = await f.hold("hans-deploy", "key-hans");
    for (const held of [gina, hans]) await run.stepHolds(held.runId);
    expect(
      (await f.decide("approver", gina.requestId, "approve", "Gina confirmed")).statusCode
    ).toBe(200);
    expect(await run.prune()).toBe(true);
    // The queued request lost the comment with the prune; its input stays to run the call.
    expect((await f.stored(gina.requestId)).decision).not.toHaveProperty("comment");

    await f.runJobs();
    expect((await f.decide("approver", hans.requestId, "reject", "Hans is away")).statusCode).toBe(
      200
    );

    expect(f.executed).toEqual(["requester:gina-deploy"]);
    const approved = await rowsOf(gina.runId, gina.requestId);
    expect(approved.call).toMatchObject({ status: "done", output: null });
    expect(approved.request).toMatchObject({
      status: "approved",
      apply_result: { execution: "done" },
      payload: { inputRemoved: true }
    });
    const rejected = await rowsOf(hans.runId, hans.requestId);
    expect(rejected.call?.status).toBe("denied");
    expect(rejected.request?.status).toBe("rejected");
    expect(JSON.stringify([approved, rejected])).not.toMatch(/Gina|Hans|gina-deploy|hans-deploy/);
  });

  it("tells its pruned thread nothing of a decision; a thread of a run not pruned is told", async () => {
    const f = await fixture();
    const pruned = await runThread(f);
    const open = await runThread(f);
    expect(await pruned.prune()).toBe(true);
    const decided = (conversationId: ConversationId): ApprovalRequest => ({
      id: createPlatformId("apr"),
      clientInstanceId: f.clientInstanceId,
      kind: "operation_call",
      summary: "deploy",
      checks: [],
      payload: { inputRemoved: true },
      requestedBy: { id: "requester", displayLabel: "Requester" },
      origin: {
        conversationId,
        agentRunId: asAgentRunId("run_agent"),
        toolCallId: asToolCallId("call_1"),
        agentName: "deployer"
      },
      status: "approved",
      decision: {
        approved: true,
        decidedBy: "approver",
        decidedByLabel: "Approver",
        decidedAt: new Date().toISOString(),
        comment: "Fiona confirmed"
      },
      applyResult: { execution: "done" },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    await f.app.stores.approvals.appendApprovalDecision(decided(pruned.threadId));
    await f.app.stores.approvals.appendApprovalDecision(decided(open.threadId));

    const messages = await withTestSql(
      (sql) => sql`select conversation_id from messages
        where conversation_id in (${pruned.threadId}, ${open.threadId})`
    );
    expect(messages.map((row) => row.conversation_id)).toEqual([open.threadId]);
  });
});
