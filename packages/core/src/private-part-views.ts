import { asMessageId } from "./ids";
import { MESSAGE_METADATA_VERSION, readAssistantFinalMetadata } from "./message-metadata";
import {
  readsPartInFull,
  type ConversationPrivatePart,
  type PrivatePartReader
} from "./private-parts";
import type { AgentRuntimeEvent, RunObservation } from "./agent-runtime";
import type { ChatMessage } from "./conversation";
import type { JsonObject } from "./json";

// The reader view of a chat's private parts (SPC-3): what each reader gets of a part's messages
// and run events. Every path that reads a chat's messages or run events goes through it.

/** The event types of a shared part everyone reads: its text and its displays. */
const SHARED_TEXT_EVENTS: ReadonlySet<AgentRuntimeEvent["type"]> = new Set([
  "message_delta",
  "message_completed",
  "message_held",
  "message_released",
  "message_withheld"
]);

/** A display a run shows: a shared part shows it to everyone, rendered without scripts. */
const DISPLAY_TOOL_NAME = "show_view";

/**
 * The run events that never belong to a part, though the run writes them in it: the sender's own
 * steered messages and the queue (they typed them into the shared chat), and the run's end.
 */
export const OUTSIDE_PRIVATE_PART_EVENTS: ReadonlySet<AgentRuntimeEvent["type"]> = new Set([
  "follow_up_changed",
  "user_message_steered",
  "run_completed",
  "run_cancelled",
  "run_failed"
]);

/**
 * The messages as the reader reads them. A part's rows reach a reader who reads it in full; of
 * a shared part everyone else reads the run's answer text, without its reasoning, sources or
 * continuation. A model reads a line in place of a part it may not read: another person's
 * pending part, and any discarded one.
 */
export function messagesInView(
  messages: readonly ChatMessage[],
  parts: readonly ConversationPrivatePart[],
  reader: PrivatePartReader | undefined
): ChatMessage[] {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const read: ChatMessage[] = [];
  for (const message of messages) {
    if (message.privatePartId === undefined) {
      read.push(message);
      continue;
    }
    const part = byId.get(message.privatePartId);
    // A row of a part nobody can name is nobody's to read.
    if (!part) continue;
    if (readsPartInFull(part, reader)) {
      read.push(message);
      continue;
    }
    if (part.state !== "shared") continue;
    const answer = sharedAnswerOf(message);
    if (answer) read.push(answer);
  }
  if (reader?.kind !== "model") return read;
  return withPartLines(read, parts, reader);
}

/** A shared part's answer, as everyone reads it: the text of the run's final message. */
function sharedAnswerOf(message: ChatMessage): ChatMessage | undefined {
  const final =
    message.role === "assistant" ? readAssistantFinalMetadata(message.metadata) : undefined;
  if (!final) return undefined;
  const metadata: JsonObject = {
    agentRuntime: {
      version: MESSAGE_METADATA_VERSION,
      kind: "assistant_final",
      runId: final.runId,
      finishStatus: final.finishStatus
    }
  };
  return { ...message, metadata };
}

/** The lines a model reads in place of the parts it may not read, where each part opened. */
function withPartLines(
  read: ChatMessage[],
  parts: readonly ConversationPrivatePart[],
  reader: PrivatePartReader
): ChatMessage[] {
  const lines = parts
    .filter(
      (part) =>
        part.state === "discarded" || (part.state === "pending" && !readsPartInFull(part, reader))
    )
    .map((part): ChatMessage => ({
      id: asMessageId(part.id),
      clientInstanceId: part.clientInstanceId,
      conversationId: part.conversationId,
      role: "assistant",
      text: privatePartLine(part),
      createdAt: part.openedAt
    }));
  if (lines.length === 0) return read;
  const merged = [...read];
  for (const line of lines) {
    const at = merged.findIndex((message) => message.createdAt > line.createdAt);
    merged.splice(at < 0 ? merged.length : at, 0, line);
  }
  return merged;
}

/** What everyone reads in place of a part they may not read, the model included. */
export function privatePartLine(
  part: Pick<ConversationPrivatePart, "state" | "ownerDisplayLabel">
): string {
  const name = part.ownerDisplayLabel ?? "a person";
  return part.state === "discarded"
    ? `An answer from ${name}'s own data was not shared.`
    : `An answer from ${name}'s own data, not shared yet.`;
}

/**
 * The events of runs as the reader reads them. Everyone but a reader who reads the part in full
 * gets a `private_part` event in place of each of its events, so the sequence stays whole, and
 * the same for an event outside it that names one of its calls. Of a shared part everyone reads
 * its text and its displays. The end of a run with a part names no error text.
 */
export function observationsInView(
  observations: readonly RunObservation[],
  parts: readonly ConversationPrivatePart[],
  reader: PrivatePartReader | undefined
): RunObservation[] {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const byRun = new Map(parts.map((part) => [part.runId, part]));
  // The calls of a part, by the events of the part that name them.
  const privateCalls = new Map<string, string>();
  for (const observation of observations) {
    const callId = toolCallIdOf(observation.payload);
    if (observation.privatePartId !== undefined && callId !== undefined) {
      privateCalls.set(callId, observation.privatePartId);
    }
  }
  return observations.map((observation) => {
    const partId =
      observation.privatePartId ??
      privateCalls.get(toolCallIdOf(observation.payload) ?? "") ??
      undefined;
    if (partId === undefined) {
      const part = byRun.get(observation.runId);
      return part && !readsPartInFull(part, reader) ? withoutErrorText(observation) : observation;
    }
    const part = byId.get(partId);
    if (part && readsPartInFull(part, reader)) return observation;
    if (part?.state === "shared" && observation.privatePartId !== undefined) {
      const shown = sharedEventOf(observation.payload);
      if (shown) return { ...observation, payload: shown };
    }
    return placeholderOf(observation, partId);
  });
}

function sharedEventOf(event: AgentRuntimeEvent): AgentRuntimeEvent | undefined {
  if (event.type === "message_completed") {
    const final = readAssistantFinalMetadata(event.message.metadata);
    return {
      ...event,
      message: {
        id: event.message.id,
        role: event.message.role,
        text: event.message.text,
        ...(final
          ? {
              metadata: {
                agentRuntime: {
                  version: MESSAGE_METADATA_VERSION,
                  kind: "assistant_final",
                  runId: final.runId,
                  finishStatus: final.finishStatus
                }
              }
            }
          : {})
      }
    };
  }
  if (SHARED_TEXT_EVENTS.has(event.type)) return event;
  if (
    (event.type === "tool_call_started" ||
      event.type === "tool_call_completed" ||
      event.type === "tool_call_failed") &&
    event.toolName === DISPLAY_TOOL_NAME
  ) {
    return event;
  }
  return undefined;
}

function placeholderOf(observation: RunObservation, partId: string): RunObservation {
  return {
    ...observation,
    type: "private_part",
    payload: {
      type: "private_part",
      runId: observation.runId,
      sequence: observation.sequence,
      createdAt: observation.payload.createdAt,
      partId
    }
  };
}

function withoutErrorText(observation: RunObservation): RunObservation {
  const event = observation.payload;
  if (event.type !== "run_failed") return observation;
  return {
    ...observation,
    payload: { ...event, error: { ...event.error, message: "The run failed." } }
  };
}

function toolCallIdOf(event: AgentRuntimeEvent): string | undefined {
  return "toolCallId" in event && typeof event.toolCallId === "string"
    ? event.toolCallId
    : undefined;
}
