import { describe, expect, it } from "vitest";
import {
  asAgentRunId,
  asConversationId,
  asToolCallId,
  createAssistantFinalMetadata,
  createAssistantToolCallsMetadata,
  createToolResultMetadata,
  type AgentRuntimeEvent
} from "@work-shape/catalyst-core";
import {
  as,
  clientInstanceId,
  createFixture,
  createRun,
  operationName,
  readingRoutes,
  reasonOf,
  required,
  share,
  type Via
} from "./support/chat-share-server";
import type { TestInstance, TestStore } from "./support/test-instance";
import { withTestSql } from "./support/test-sql";

// SPC-3a: what a turn read from its sender's own Connection in a chat others read is that
// sender's alone until they share or discard it. No read path shows it to another member, nor
// to the sender through a key or an embedding host.

/** A word of the part's tool result: the person's own data, never shared. */
const MAILBOX = "zebracodeword";
/** A word of the part's answer: shown to everyone once the sender shares it. */
const ANSWER = "quokkaverdict";

/**
 * A finished turn of `owner` with a private part: a call of their own Connection, its result
 * and the answer, stored as the run writes them, and the run's events.
 */
async function turnWithPart(
  app: TestInstance<TestStore>,
  conversationId: string,
  owner: string
): Promise<{ runId: string; partId: string }> {
  const runId = asAgentRunId(await createRun(app, conversationId, owner, "running"));
  const conversation = asConversationId(conversationId);
  const part = await app.stores.conversations.openPrivatePart({
    clientInstanceId,
    conversationId: conversation,
    runId,
    ownerUserId: owner
  });
  const toolCall = {
    toolCallId: asToolCallId("call_mail"),
    toolName: "mail.read",
    input: { q: MAILBOX }
  };
  await app.stores.conversations.appendMessage({
    clientInstanceId,
    conversationId: conversation,
    role: "assistant",
    text: "",
    metadata: createAssistantToolCallsMetadata({ runId, toolCalls: [toolCall] })
  });
  await app.stores.conversations.appendMessage({
    clientInstanceId,
    conversationId: conversation,
    role: "tool",
    text: MAILBOX,
    metadata: createToolResultMetadata({
      runId,
      toolCall,
      result: { status: "success", output: { body: MAILBOX } },
      modelOutput: { text: MAILBOX }
    })
  });
  const answer = await app.stores.conversations.appendAssistantMessage({
    clientInstanceId,
    conversationId: conversation,
    text: ANSWER,
    metadata: createAssistantFinalMetadata({ runId })
  });
  const at = new Date().toISOString();
  const events: AgentRuntimeEvent[] = [
    { type: "tool_call_started", runId, sequence: 1, createdAt: at, ...toolCall },
    {
      type: "tool_call_completed",
      runId,
      sequence: 2,
      createdAt: at,
      toolCallId: toolCall.toolCallId,
      toolName: toolCall.toolName,
      result: { status: "success", output: { body: MAILBOX } },
      modelOutput: MAILBOX
    },
    { type: "message_delta", runId, sequence: 3, createdAt: at, delta: ANSWER },
    {
      type: "message_completed",
      runId,
      sequence: 4,
      createdAt: at,
      message: {
        id: answer.id,
        role: "assistant",
        text: answer.text,
        metadata: answer.metadata
      }
    },
    { type: "run_completed", runId, sequence: 5, createdAt: at }
  ];
  for (const event of events) {
    await app.stores.agentRuns.appendRunObservation({
      clientInstanceId,
      runId,
      conversationId: conversation,
      ownerUserId: owner,
      event
    });
  }
  await app.stores.agentRuns.updateAgentRunStatus({
    clientInstanceId,
    runId,
    status: "completed",
    updatedAt: at,
    completedAt: at,
    lastSequence: events.length
  });
  return { runId, partId: part.id };
}

/** Everything a reader gets back on every reading route of the chat, as one text. */
async function everythingRead(
  app: TestInstance<TestStore>,
  conversationId: string,
  runId: string,
  actor: string,
  via: Via = "session"
): Promise<string> {
  const routes = readingRoutes(runId);
  routes["conversations.messages.search"] = { query: { query: MAILBOX } };
  const answers: string[] = [];
  for (const [name, input] of Object.entries(routes)) {
    const response = await app.call(
      operationName(name),
      { ...input, params: { ...input.params, conversationId } },
      as(actor, via)
    );
    answers.push(`${name}: ${response.body}`);
  }
  if (via !== "session") return answers.join("\n");
  // Their runs' model input, a tool result read by id included.
  const userId = await userIdOf(app, actor);
  const modelInput = await app.stores.conversations.listMessages({
    clientInstanceId,
    conversationId: asConversationId(conversationId),
    reader: { kind: "model", userId }
  });
  answers.push(`model input: ${JSON.stringify(modelInput)}`);
  return answers.join("\n");
}

async function userIdOf(app: TestInstance<TestStore>, actor: string): Promise<string> {
  return required((await app.call("me.get", {}, as(actor))).json<{ id?: string }>().id);
}

async function decide(
  app: TestInstance<TestStore>,
  conversationId: string,
  partId: string,
  decision: "share" | "discard",
  actor: string,
  via: Via = "session"
) {
  return app.call(
    decision === "share"
      ? "conversations.private_parts.share"
      : "conversations.private_parts.discard",
    { params: { conversationId, partId } },
    as(actor, via)
  );
}

describe("SPC-3a: private parts in a chat others read", () => {
  it("shows a pending part to its sender alone, on every read path", async () => {
    const { app, ids, conversationId } = await createFixture();
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    const { runId } = await turnWithPart(app, conversationId, ids.creator);

    for (const [actor, via] of [
      ["named", "session"],
      ["creator", "key"],
      ["creator", "embed"]
    ] as const) {
      const read = await everythingRead(app, conversationId, runId, actor, via);
      expect(read.includes(MAILBOX), `${actor} via ${via}`).toBe(false);
      expect(read.includes(ANSWER), `${actor} via ${via}`).toBe(false);
    }
    // Another member's model reads the line in its place.
    expect(await everythingRead(app, conversationId, runId, "named")).toContain(
      "own data, not shared yet"
    );

    // The sender reads it in their own session; search finds it for nobody.
    const own = await app.call(
      "conversations.thread.get",
      { params: { conversationId } },
      as("creator")
    );
    expect(own.body).toContain(MAILBOX);
    const search = await app.call(
      "conversations.messages.search",
      { params: { conversationId }, query: { query: MAILBOX } },
      as("creator")
    );
    expect(search.body.includes(MAILBOX)).toBe(false);
  });

  it("lets only the sender decide, once: a share shows the answer alone, a discard deletes the part", async () => {
    const { app, ids, conversationId } = await createFixture();
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    const shared = await turnWithPart(app, conversationId, ids.creator);

    expect((await decide(app, conversationId, shared.partId, "share", "named")).statusCode).toBe(
      404
    );
    // A key reaches no chat it did not start itself (RUN-OUT), so it reads this one as missing.
    expect(
      (await decide(app, conversationId, shared.partId, "share", "creator", "key")).statusCode
    ).toBe(404);
    expect((await decide(app, conversationId, shared.partId, "share", "creator")).statusCode).toBe(
      200
    );
    const again = await decide(app, conversationId, shared.partId, "discard", "creator");
    expect(again.statusCode).toBe(409);
    expect(reasonOf(again)).toBe("private_part_decided");

    // Everyone reads the answer; the call and what it read stay the sender's.
    const afterShare = await everythingRead(app, conversationId, shared.runId, "named");
    expect(afterShare).toContain(ANSWER);
    expect(afterShare).not.toContain(MAILBOX);
    expect(afterShare).not.toContain("call_mail");

    const discarded = await turnWithPart(app, conversationId, ids.creator);
    expect(
      (await decide(app, conversationId, discarded.partId, "discard", "creator")).statusCode
    ).toBe(200);
    const left = await withTestSql(
      (sql) => sql`
        select (select count(*) from messages where private_part_id = ${discarded.partId})::int as messages,
          (select count(*) from agent_run_observations
            where private_part_id = ${discarded.partId} and type <> 'private_part')::int as events`
    );
    // Its content is gone for everyone, the sender included.
    expect(left[0]).toEqual({ messages: 0, events: 0 });
  });

  it("discards a pending part when its sender stops reading the chat", async () => {
    const { app, ids, conversationId } = await createFixture();
    expect((await share(app, conversationId, ids.named)).statusCode).toBe(200);
    const { partId } = await turnWithPart(app, conversationId, ids.named);

    const removed = await app.call(
      "conversations.remove_person",
      { params: { conversationId, userId: ids.named } },
      as("creator")
    );
    expect(removed.statusCode).toBe(200);
    const parts = await app.stores.conversations.listPrivateParts({
      clientInstanceId,
      conversationId: asConversationId(conversationId)
    });
    expect(parts.find((part) => part.id === partId)?.state).toBe("discarded");
    const rows = await withTestSql(
      (sql) => sql`select count(*)::int as n from messages where private_part_id = ${partId}`
    );
    expect(rows[0]?.n).toBe(0);
  });
});
