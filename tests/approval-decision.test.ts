import { withTestModelGateway, type FakeModelProvider } from "./support/model-gateway";
import { accessOf, callerOf } from "./support/access";
import postgres from "postgres";
import { fileTestDatabaseUrl } from "./support/test-database";
import { createTestInstance } from "./support/test-instance";
import { describe, expect, it } from "vitest";
import {
  StoreBackedAuditRecorder,
  asAgentRunId,
  asClientInstanceId,
  asConversationId,
  asToolCallId,
  approvalDecisionNote,
  approvalRevisionOwner,
  createApprovalDecisionMessage,
  readApprovalDecisionMetadata,
  readAgentRuntimeMessageMetadata,
  type ApprovalRequest,
  type ApprovalRequestStatus,
  type AuthenticatedUser,
  type ModelProviderConfig
} from "@work-shape/catalyst-core";
import { createStaticConfigAssetSource } from "./support/static-config-asset-source";
import { ApprovalRequestWorkflow } from "@work-shape/catalyst-server";
import { LocalAgentRuntime } from "@work-shape/catalyst-agent-runtime";
import { ToolRegistry } from "@work-shape/catalyst-tool-execution";
import { ModelUsageGovernance } from "@work-shape/catalyst-usage-governance";
import { messageSchema } from "@work-shape/catalyst-api-contract";
import { modelContentWords } from "@work-shape/catalyst-model-provider";
import {
  dropCurrentSubmittedMessage,
  projectAgentVisibleHistory,
  selectRecentCompleteHistory
} from "../packages/agent-runtime/src/model-context-projection";

const clientInstanceId = asClientInstanceId("decision-test");
const owner: AuthenticatedUser = {
  id: "owner",
  externalUserId: "owner",
  displayLabel: "Owner",
  roles: ["user"],
  permissionRefs: [],
  clientInstanceId,
  authSource: "test"
};
const reviewer: AuthenticatedUser = {
  ...owner,
  id: "reviewer",
  displayLabel: "Reviewer",
  permissions: ["agent_skills.approve"]
};
const context = { clientInstanceId, correlationId: "decision-test", user: owner };
const usage = {
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  source: "not_reported" as const,
  webSearchCallCount: 0
};

async function fixture() {
  const store = (await createTestInstance()).stores;
  const conversation = await store.createConversationForTesting({
    clientInstanceId,
    createdByUserId: owner.id,
    createdByExternalUserId: owner.externalUserId,
    title: "Decisions",
    retainedUntil: "2030-01-01T00:00:00.000Z"
  });
  const handler = {
    kind: "skill_change",
    requiredPermission: "agent_skills.approve" as const,
    validate: (payload: ApprovalRequest["payload"]) => payload,
    preview: async () => ({}),
    isStale: async () => false,
    apply: async () => ({ secret: "PRIVATE_APPLY_RESULT" }),
    revert: async () => ({})
  };
  const workflow = new ApprovalRequestWorkflow({
    clientInstanceId,
    store: store.approvals,
    handlers: new Map([[handler.kind, handler]]),
    auditRecorder: new StoreBackedAuditRecorder({ clientInstanceId, store: store.audit }),
    onDecided: (request) => store.approvals.appendApprovalDecision(request)
  });
  const create = () =>
    workflow.createRequest(owner, context, {
      kind: handler.kind,
      summary: "Check all pages",
      payload: { skillText: "PRIVATE_SKILL_TEXT" },
      origin: {
        conversationId: conversation.id,
        agentRunId: asAgentRunId("origin-run"),
        toolCallId: asToolCallId("origin-call"),
        agentName: "agent"
      }
    });
  const messages = () =>
    store.conversations.listMessages({ clientInstanceId, conversationId: conversation.id });
  return { store, conversation, workflow, handler, create, messages };
}

describe("approval decision history", () => {
  it.each<Exclude<ApprovalRequestStatus, "pending">>([
    "approved",
    "changes_requested",
    "withdrawn",
    "reverted"
  ])("records %s once with the actor and only the public decision fields", async (status) => {
    const f = await fixture();
    const request = await f.create();
    const decided =
      status === "withdrawn"
        ? await f.workflow.withdrawRequest(owner, accessOf(owner), context, request.id)
        : await f.workflow.decideRequest(reviewer, accessOf(reviewer), context, {
            requestId: request.id,
            decision: status === "changes_requested" ? "request_changes" : "approve",
            comment: "Please check the appendix"
          });
    const result =
      status === "reverted"
        ? await f.workflow.revertRequest(
            ...callerOf({ ...reviewer, id: "reverter", displayLabel: "Reverter" }),
            context,
            request.id
          )
        : decided;
    await Promise.all([
      f.store.approvals.appendApprovalDecision(result),
      f.store.approvals.appendApprovalDecision(result)
    ]);
    const messages = await f.messages();
    expect(messages).toHaveLength(status === "reverted" ? 2 : 1);
    const event = readApprovalDecisionMetadata(messages.at(-1)?.metadata);
    expect(event).toMatchObject({
      kind: "approval_decision",
      requestId: request.id,
      requestKind: "skill_change",
      status,
      summary: request.summary,
      decidedByLabel:
        status === "withdrawn" ? "Owner" : status === "reverted" ? "Reverter" : "Reviewer",
      decidedAt: expect.any(String)
    });
    expect(messageSchema.parse(messages.at(-1)).metadata?.agentRuntime).toEqual(event);
    expect(JSON.stringify(messages)).not.toContain("PRIVATE_");
    expect(messages.at(-1)?.text).toContain(
      status === "approved" ? "change is now active" : status
    );
    expect(event?.requestedBy).toBe(owner.id);
    if (status === "changes_requested") {
      expect(messages.at(-1)?.text).toContain("The reviewer has taken over the revision");
      expect(messages.at(-1)?.text).not.toContain("When the user continues");
    }
    if (status === "reverted") {
      expect(event?.comment).toBeUndefined();
    }
  });

  // Fails before the fix: every approved request told the agent "The change is now active",
  // also when the approved call had failed, was cut off, or had not run yet.
  it("tells the agent what became of an approved change that ran after the decision", () => {
    const decided = (
      status: Exclude<ApprovalRequestStatus, "pending">,
      execution?: string
    ): ApprovalRequest => ({
      id: "apr_1",
      clientInstanceId,
      kind: "operation_call",
      summary: "assets.put",
      payload: {},
      requestedBy: { id: owner.id, displayLabel: owner.displayLabel },
      origin: {
        conversationId: asConversationId("conv_1"),
        agentRunId: asAgentRunId("origin-run"),
        toolCallId: asToolCallId("origin-call"),
        agentName: "agent"
      },
      status,
      decision: {
        approved: status === "approved",
        decidedBy: reviewer.id,
        decidedByLabel: reviewer.displayLabel,
        decidedAt: "2026-10-05T09:30:00.000Z"
      },
      checks: [],
      ...(execution ? { applyResult: { execution } } : {}),
      createdAt: "2026-10-05T09:00:00.000Z",
      updatedAt: "2026-10-05T09:30:00.000Z"
    });
    const note = (request: ApprovalRequest) => createApprovalDecisionMessage(request)?.text;

    // Approved and not run yet: the thread is told nothing until the call has ended.
    expect(createApprovalDecisionMessage(decided("approved", "queued"))).toBeUndefined();

    expect(note(decided("approved", "done"))).toContain("The change is now active.");
    const failed = note(decided("approved", "failed"));
    expect(failed).toContain("The approved call ran and failed.");
    expect(failed).not.toContain("now active");
    const interrupted = note(decided("approved", "interrupted"));
    expect(interrupted).toContain("was interrupted while it ran");
    expect(interrupted).not.toContain("now active");
    const refused = note(decided("superseded", "refused"));
    expect(refused).toContain("was not executed: when it should run, it was no longer allowed");
    const expired = note(decided("superseded", "expired"));
    expect(expired).toContain("expired at 2026-10-05T09:30:00.000Z before it was decided");
    // An expiry names nobody who decided it.
    expect(expired).not.toContain("Reviewer");

    // Each outcome is a message of its own, and its metadata says which one.
    const ids = ["done", "failed", "interrupted"].map(
      (execution) => createApprovalDecisionMessage(decided("approved", execution))?.id
    );
    expect(new Set(ids).size).toBe(3);
    expect(
      readApprovalDecisionMetadata(
        createApprovalDecisionMessage(decided("approved", "failed"))?.metadata
      )
    ).toMatchObject({ status: "approved", execution: "failed" });
  });

  it("lets the origin agent revise only a proposal its own requester sent back", async () => {
    const f = await fixture();
    const ownerWhoApproves = { ...owner, permissions: ["agent_skills.approve" as const] };
    const own = await f.workflow.decideRequest(
      ownerWhoApproves,
      accessOf(ownerWhoApproves),
      context,
      {
        requestId: (await f.create()).id,
        decision: "request_changes",
        comment: "Shorter"
      }
    );
    const taken = await f.workflow.decideRequest(reviewer, accessOf(reviewer), context, {
      requestId: (await f.create()).id,
      decision: "request_changes",
      comment: "Without names"
    });
    const notes = (await f.messages()).map((message) => message.text);

    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain(own.id);
    expect(notes[0]).toContain(
      "When the user continues, submit a revised proposal addressing the requested changes."
    );
    expect(notes[0]).not.toContain("taken over");
    expect(notes[1]).toContain(taken.id);
    expect(notes[1]).toContain("The reviewer has taken over the revision");
    expect(notes[1]).toContain(
      "Do NOT submit a revised proposal in this conversation unless the user explicitly asks for one."
    );
    expect(notes[1]).toContain('Comment: "Without names"');
  });

  it("reads a decision stored without its requester as the requester's own revision", () => {
    const stored = {
      version: 1,
      kind: "approval_decision",
      requestId: "apr_old",
      requestKind: "skill_change",
      status: "changes_requested",
      decidedBy: "reviewer",
      decidedByLabel: "Reviewer",
      decidedAt: "2026-10-05T09:00:00.000Z",
      summary: "Check all pages"
    } as const;

    expect(approvalRevisionOwner(stored)).toBe("requester");
    expect(approvalDecisionNote(stored)).toContain("When the user continues");
    expect(approvalRevisionOwner({ ...stored, requestedBy: "owner" })).toBe("reviewer");
    expect(approvalRevisionOwner({ ...stored, requestedBy: "reviewer" })).toBe("requester");
    expect(
      approvalRevisionOwner({ ...stored, status: "rejected", requestedBy: "owner" })
    ).toBeUndefined();
    expect(
      approvalDecisionNote({ ...stored, status: "rejected", requestedBy: "owner" })
    ).not.toMatch(/revised proposal/u);
  });

  it("keeps the event when the post-commit hook fails and rejects a second decision", async () => {
    const f = await fixture();
    const workflow = new ApprovalRequestWorkflow({
      clientInstanceId,
      store: f.store.approvals,
      handlers: new Map([[f.handler.kind, f.handler]]),
      auditRecorder: new StoreBackedAuditRecorder({ clientInstanceId, store: f.store.audit }),
      onDecided: () => {
        throw new Error("Hook failed");
      }
    });
    const request = await f.create();
    await expect(
      workflow.decideRequest(reviewer, accessOf(reviewer), context, {
        requestId: request.id,
        decision: "reject"
      })
    ).rejects.toThrow("Hook failed");
    expect(await f.messages()).toHaveLength(1);
    await expect(
      f.workflow.decideRequest(reviewer, accessOf(reviewer), context, {
        requestId: request.id,
        decision: "approve"
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await f.messages()).toHaveLength(1);
  });

  it("does not create history without an origin or resurrect deleted conversations", async () => {
    const f = await fixture();
    const request = await f.create();
    await f.store.conversations.deleteConversation({
      clientInstanceId,
      conversationId: f.conversation.id,
      deletedAt: new Date().toISOString()
    });
    await f.workflow.decideRequest(reviewer, accessOf(reviewer), context, {
      requestId: request.id,
      decision: "reject"
    });
    await expect(f.messages()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      createApprovalDecisionMessage({ ...request, origin: undefined, status: "approved" })
    ).toBeUndefined();
    expect(createApprovalDecisionMessage(request)).toBeUndefined();
  });

  it("keeps unknown metadata readable and excludes decisions after the run input boundary", async () => {
    const f = await fixture();
    const input = await f.store.conversations.appendMessage({
      clientInstanceId,
      conversationId: f.conversation.id,
      role: "user",
      text: "Continue"
    });
    const request = await f.create();
    await f.workflow.decideRequest(reviewer, accessOf(reviewer), context, {
      requestId: request.id,
      decision: "reject"
    });
    const stored = await f.messages();
    expect(dropCurrentSubmittedMessage(stored, input.text, input.id)).toEqual([]);
    const unknown = {
      ...input,
      metadata: { agentRuntime: { version: 1, kind: "future_event", detail: "safe" } }
    };
    expect(messageSchema.parse(unknown).metadata).toEqual(unknown.metadata);
    expect(readAgentRuntimeMessageMetadata(unknown.metadata)).toBeUndefined();
    const [projected, ...rest] = await projectAgentVisibleHistory([unknown], {
      toolOutput: { maxTokens: 1000 }
    });
    expect(rest).toEqual([]);
    expect(projected?.role).toBe("user");
    expect(modelContentWords(projected?.content ?? "")).toBe(input.text);
  });

  it("keeps every newly delivered decision even when their batch exceeds the history window", async () => {
    const f = await fixture();
    for (let index = 0; index < 4; index += 1) {
      const request = await f.create();
      await f.workflow.decideRequest(reviewer, accessOf(reviewer), context, {
        requestId: request.id,
        decision: "reject"
      });
    }
    expect(selectRecentCompleteHistory(await f.messages(), 2)).toHaveLength(4);
  });

  it.each(["none", "stored", "legacy"] as const)(
    "delivers a decision during tool execution on the next run with %s continuation",
    async (continuationMode) => {
      const f = await fixture();
      const request = await f.create();
      const compact = continuationMode !== "none";
      const providerConfig: ModelProviderConfig = {
        id: "test-provider",
        type: "openai-compatible",
        api: "responses",
        model: "test-model",
        ...(compact ? { contextManagement: { compaction: { compactThresholdTokens: 1000 } } } : {})
      };
      const continuation = {
        providerId: providerConfig.id,
        state: { compactionItem: { type: "compaction", encrypted_content: "opaque" } }
      };
      const calls: Parameters<FakeModelProvider["complete"]>[0][] = [];
      const modelProvider: FakeModelProvider = {
        id: providerConfig.id,
        async complete(input) {
          calls.push(structuredClone(input));
          if (calls.length === 1) {
            return {
              text: "Checking",
              toolCalls: [{ toolCallId: "call", toolName: "check", input: {} }],
              usage
            };
          }
          return {
            text: "Done",
            toolCalls: [],
            usage,
            ...(compact ? { continuation, contextManagement: { compacted: true } } : {})
          };
        }
      };
      const runtime = new LocalAgentRuntime(
        withTestModelGateway({
          assetSource: createStaticConfigAssetSource({
            agents: [
              {
                name: "agent",
                displayName: "Agent",
                instructions: "Help",
                modelProviderId: providerConfig.id,
                toolNames: [],
                skillNames: [],
                initialPrompts: []
              }
            ]
          }),
          modelProviders: [providerConfig],
          defaultModelProvider: providerConfig,
          conversationHistory: f.store.conversations,
          modelProviderContinuationStore: f.store.conversations,
          agentRunStore: f.store.agentRuns,
          runObservationStore: f.store.agentRuns,
          modelProvider,
          toolRegistry: new ToolRegistry({ tools: [] }),
          runTool: async () => {
            expect((await f.messages()).at(-1)?.metadata?.agentRuntime).toMatchObject({
              kind: "assistant_tool_calls"
            });
            await f.workflow.decideRequest(reviewer, accessOf(reviewer), context, {
              requestId: request.id,
              decision: "request_changes",
              comment: "Include the appendix"
            });
            return { status: "success", output: { checked: true } };
          },
          usageGovernance: new ModelUsageGovernance({
            store: f.store.usage,
            budget: {},
            safeguards: {}
          })
        })
      );
      const runTurn = async (text: string) => {
        const input = await f.store.conversations.appendMessage({
          clientInstanceId,
          conversationId: f.conversation.id,
          role: "user",
          text
        });
        const run = await runtime.start(
          {
            agentName: "agent",
            conversationId: f.conversation.id,
            inputMessageId: input.id,
            message: { text }
          },
          context
        );
        for await (const event of runtime.observe(run.runId, context)) {
          expect(event.type).not.toBe("run_failed");
        }
      };
      await runTurn("Check");
      expect(calls).toHaveLength(2);
      expect(JSON.stringify(calls)).not.toContain("approval_decision");
      expect(JSON.stringify(calls)).not.toContain("Include the appendix");
      const stored = await f.messages();
      expect(stored.map((message) => message.role)).toEqual([
        "user",
        "assistant",
        "system",
        "tool",
        "assistant"
      ]);
      const checkpoint = await f.store.conversations.getModelProviderContinuation({
        clientInstanceId,
        conversationId: f.conversation.id,
        providerId: providerConfig.id
      });
      if (compact) {
        expect(checkpoint?.state).toEqual(continuation.state);
        expect(checkpoint?.sourceMessageId).toBe(stored.at(-1)?.id);
      } else {
        expect(checkpoint).toBeUndefined();
      }
      if (continuationMode === "legacy") {
        const final = stored.at(-1);
        if (
          !final?.metadata?.agentRuntime ||
          typeof final.metadata.agentRuntime !== "object" ||
          Array.isArray(final.metadata.agentRuntime)
        ) {
          throw new Error("Expected final metadata");
        }
        final.metadata.agentRuntime.providerContinuation = continuation;
        // A legacy row carries the checkpoint in its message metadata; no store call writes
        // that any more, so the row is arranged in the database.
        const sql = postgres(await fileTestDatabaseUrl(), { max: 1 });
        try {
          await sql`
            update messages
            set metadata = jsonb_set(metadata, '{agentRuntime,providerContinuation}', ${sql.json(continuation)})
            where client_instance_id = ${clientInstanceId} and id = ${final.id}
          `;
        } finally {
          await sql.end();
        }
        // Exercise the legacy metadata checkpoint independently of the dedicated store.
        f.store.conversations.getModelProviderContinuation = async () => undefined;
      }
      const replay = await projectAgentVisibleHistory(stored, { toolOutput: { maxTokens: 1000 } });
      expect(replay.map((message) => message.role)).toEqual([
        "user",
        "assistant",
        "tool",
        "assistant",
        "system"
      ]);
      expect(replay[1]).toMatchObject({ toolCalls: [{ toolCallId: "call" }] });
      expect(replay[2]).toMatchObject({ toolCallId: "call" });
      await runTurn("Revise it");
      expect(calls).toHaveLength(3);
      const following = calls[2];
      expect(following?.continuation).toEqual(compact ? continuation : undefined);
      const notes = following?.messages.filter(
        (message) =>
          typeof message.content === "string" &&
          message.content.includes(`Approval request ${request.id}`)
      );
      expect(notes).toHaveLength(1);
      expect(notes?.[0]?.content).toContain("The reviewer has taken over the revision");
      expect(notes?.[0]?.content).toContain("Include the appendix");
      expect(JSON.stringify(following)).not.toContain("PRIVATE_");
      expect(following?.messages.at(-1)?.role).toBe("user");
      expect(modelContentWords(following?.messages.at(-1)?.content ?? "")).toBe("Revise it");
      if (compact) {
        expect(following?.messages.map((message) => message.role)).toEqual([
          "system",
          "assistant",
          "system",
          "user"
        ]);
        if (continuationMode === "stored") {
          await runTurn("Continue after consuming the note");
          expect(JSON.stringify(calls[3]?.messages)).not.toContain(
            `Approval request ${request.id}`
          );
          expect(calls[3]?.continuation).toEqual(continuation);
        }
      }
    }
  );
});
