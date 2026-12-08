import { agentRunProjectionSchema } from "@work-shape/catalyst-api-contract";
import { describe, expect, it } from "vitest";
import {
  asAgentRunId,
  asClientInstanceId,
  asConversationId,
  asMessageId,
  asToolCallId,
  createAssistantFinalMetadata,
  createAssistantToolCallsMetadata,
  messagesInView,
  observationsInView,
  privatePartSummaryOf,
  projectAgentRun,
  type AgentRun,
  type AgentRuntimeEvent,
  type ChatMessage,
  type ConversationPrivatePart,
  type PrivatePartReader,
  type RunObservation
} from "@work-shape/catalyst-core";
import { privatePartOf, toUiMessages } from "./support/chat-ui";

// A run's private part in the thread (SPC-3b): the sender, in their own session, gets a frame
// around what the run brought back from their own Connection, with the decision at its end.
// Everyone else gets one line where the part begins and nothing of it, before and after the
// sender decides. Each reader's thread is built from the server's own reader view.

const runId = asAgentRunId("run_1");
const clientInstanceId = asClientInstanceId("client_1");
const conversationId = asConversationId("conv_1");
const at = (second: number) => `2026-12-08T10:00:${String(second).padStart(2, "0")}.000Z`;
const SECRET = "Invoice 4711 from the sender's mailbox";

const sender: PrivatePartReader = { kind: "person", userId: "user_kai", firstParty: true };
const other: PrivatePartReader = { kind: "person", userId: "user_lena", firstParty: true };

function part(state: ConversationPrivatePart["state"]): ConversationPrivatePart {
  return {
    id: "part_1",
    clientInstanceId,
    conversationId,
    runId,
    ownerUserId: "user_kai",
    ownerDisplayLabel: "Kai Example",
    state,
    openedAt: at(2)
  };
}

/** The run said it would look, read the mailbox, and answered from it. */
const events: Array<{ event: AgentRuntimeEvent; private: boolean }> = [
  {
    private: false,
    event: { type: "message_delta", runId, sequence: 1, createdAt: at(1), delta: "Let me look." }
  },
  {
    private: true,
    event: {
      type: "tool_call_started",
      runId,
      sequence: 2,
      createdAt: at(2),
      toolCallId: asToolCallId("call_1"),
      toolName: "mail.search",
      input: { query: "invoice" }
    }
  },
  {
    private: true,
    event: {
      type: "tool_call_completed",
      runId,
      sequence: 3,
      createdAt: at(3),
      toolCallId: asToolCallId("call_1"),
      toolName: "mail.search",
      result: { status: "success", output: { subject: SECRET } },
      modelOutput: SECRET
    }
  },
  {
    private: true,
    event: { type: "message_delta", runId, sequence: 4, createdAt: at(4), delta: SECRET }
  }
];

const run: AgentRun = {
  id: runId,
  clientInstanceId,
  conversationId,
  ownerUserId: "user_kai",
  inputMessageId: asMessageId("msg_ask"),
  agentName: "assistant",
  status: "running",
  startedAt: at(0),
  updatedAt: at(4),
  lastSequence: 0,
  correlationId: "correlation_1"
};

function projectionFor(reader: PrivatePartReader, state: ConversationPrivatePart["state"]) {
  const observations = events.map(({ event, private: inPart }): RunObservation => ({
    clientInstanceId,
    runId,
    conversationId,
    ownerUserId: "user_kai",
    sequence: event.sequence,
    type: event.type,
    payload: event,
    createdAt: event.createdAt,
    ...(inPart ? { privatePartId: "part_1" } : {})
  }));
  return agentRunProjectionSchema.parse(
    projectAgentRun(run, observationsInView(observations, [part(state)], reader))
  );
}

const base = { clientInstanceId, conversationId };
const ask: ChatMessage = {
  ...base,
  id: asMessageId("msg_ask"),
  role: "user",
  text: "Find the invoice in my mail",
  createdAt: at(0)
};
const next: ChatMessage = {
  ...base,
  id: asMessageId("msg_next"),
  role: "user",
  text: "Thanks",
  createdAt: at(9)
};
const stored: ChatMessage[] = [
  ask,
  {
    ...base,
    id: asMessageId("msg_step"),
    role: "assistant",
    text: "Let me look.",
    createdAt: at(2),
    privatePartId: "part_1",
    metadata: createAssistantToolCallsMetadata({
      runId,
      toolCalls: [{ toolCallId: "call_1", toolName: "mail.search", input: { query: "invoice" } }]
    })
  },
  {
    ...base,
    id: asMessageId("msg_final"),
    role: "assistant",
    text: SECRET,
    createdAt: at(4),
    privatePartId: "part_1",
    metadata: createAssistantFinalMetadata({ runId })
  },
  next
];

function view(reader: PrivatePartReader, state: ConversationPrivatePart["state"]) {
  return {
    parts: [privatePartSummaryOf(part(state))],
    viewerId: reader.userId,
    ownSession: true
  };
}

/** The thread's rows: whose turn, and how a private part reaches the viewer. */
function rows(messages: ReturnType<typeof toUiMessages>) {
  return messages.map((message) => {
    const shown = privatePartOf(message);
    if (message.role === "system") return shown ? `line ${shown.show}` : "apart";
    return [message.role, shown ? `${shown.show}${shown.last ? ":last" : ""}` : "open"].join(" ");
  });
}

function threadOf(reader: PrivatePartReader, state: ConversationPrivatePart["state"]) {
  const messages = messagesInView(
    state === "discarded" ? [ask, next] : stored,
    [part(state)],
    reader
  );
  const hasAnswer = messages.some((message) => message.id === "msg_final");
  return toUiMessages(
    messages,
    undefined,
    hasAnswer ? { [runId]: { ...projectionFor(reader, state), status: "completed" } } : {},
    view(reader, state)
  );
}

describe("a private part in the thread", () => {
  it("frames the sender's own pending part from where it begins, live and once the run ended", () => {
    const live = toUiMessages(
      [ask],
      { run: { id: runId, status: "running" }, projection: projectionFor(sender, "pending") },
      {},
      // The thread has not named the part yet: it is the live run's sender's.
      {
        parts: [],
        viewerId: "user_kai",
        ownSession: true,
        activeRunSender: { userId: "user_kai" }
      }
    );
    expect(rows(live)).toEqual(["user open", "assistant open", "apart", "assistant frame:last"]);

    const ended = threadOf(sender, "pending");
    expect(rows(ended)).toEqual([
      "user open",
      "assistant open",
      "apart",
      "assistant frame:last",
      "user open"
    ]);
    expect(JSON.stringify(ended[1])).not.toContain(SECRET);
    expect(JSON.stringify(ended[3])).toContain(SECRET);
  });

  it("shows everyone else one line in its place and nothing of it", () => {
    const live = toUiMessages(
      [ask],
      { run: { id: runId, status: "running" }, projection: projectionFor(other, "pending") },
      {},
      {
        parts: [],
        viewerId: "user_lena",
        ownSession: true,
        activeRunSender: { userId: "user_kai" }
      }
    );
    expect(rows(live)).toEqual(["user open", "assistant open", "line pending"]);

    for (const state of ["pending", "discarded"] as const) {
      const thread = threadOf(other, state);
      expect(rows(thread)).toEqual(["user open", `line ${state}`, "user open"]);
      expect(JSON.stringify(thread)).not.toContain(SECRET);
    }
    // A shared part is its answer under the line that says whose data it is from.
    const shared = threadOf(other, "shared");
    expect(rows(shared)).toEqual([
      "user open",
      "assistant open",
      "apart",
      "assistant shared",
      "user open"
    ]);
    expect(JSON.stringify(shared)).not.toContain("mail.search");
    // And only there: the answer before the line is what the run said before its part.
    expect(JSON.stringify(shared[1])).not.toContain(SECRET);
  });

  it("gives the sender the line too, through an embedding host and once discarded", () => {
    const embedded = toUiMessages(
      messagesInView(stored, [part("pending")], { ...sender, firstParty: false }),
      undefined,
      {},
      { ...view(sender, "pending"), ownSession: false }
    );
    expect(rows(embedded)).toEqual(["user open", "line pending", "user open"]);
    expect(rows(threadOf(sender, "discarded"))).toEqual([
      "user open",
      "line discarded",
      "user open"
    ]);
  });
});
