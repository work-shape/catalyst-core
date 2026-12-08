import { AppError } from "./errors";
import {
  getRuntimeSubjectUserId,
  getSubjectUserId,
  isPersonInOwnSession,
  type AuthenticatedUser,
  type RuntimeCallContext
} from "./identity";
import { PRIVATE_PART_DECISIONS, PRIVATE_PART_STATES } from "@work-shape/catalyst-asset-schemas";
import type { AgentRunId, ClientInstanceId, ConversationId } from "./ids";

// Private parts (SPC-3, connections-and-secrets.md, "Personal Connections in shared chats",
// point 4). In a chat others read, what a run brings back from its sender's own Connections, and
// everything the run produces after it, is shown to that sender alone until they share or
// discard it. Every row of a part carries its id; `messagesInView` and `observationsInView`
// (`private-part-views.ts`) are the one reader view every path that reads a chat goes through.
// A reader without a view reads what everyone reads.

export { PRIVATE_PART_DECISIONS, PRIVATE_PART_STATES };
export type PrivatePartState = (typeof PRIVATE_PART_STATES)[number];
export type PrivatePartDecision = (typeof PRIVATE_PART_DECISIONS)[number];

export interface ConversationPrivatePart {
  id: string;
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  runId: AgentRunId;
  /** The sender, whose turn the run was. */
  ownerUserId: string;
  /** The sender's name as the instance holds it now; missing where the account is gone. */
  ownerDisplayLabel?: string;
  state: PrivatePartState;
  openedAt: string;
  decidedAt?: string;
}

/** A part as every reader of the chat may know it: whose it is and what became of it. */
export interface PrivatePartSummary {
  id: string;
  runId: AgentRunId;
  owner: { userId: string; displayLabel?: string };
  state: PrivatePartState;
  openedAt: string;
  decidedAt?: string;
}

export function privatePartSummaryOf(part: ConversationPrivatePart): PrivatePartSummary {
  return {
    id: part.id,
    runId: part.runId,
    owner: {
      userId: part.ownerUserId,
      ...(part.ownerDisplayLabel === undefined ? {} : { displayLabel: part.ownerDisplayLabel })
    },
    state: part.state,
    openedAt: part.openedAt,
    ...(part.decidedAt === undefined ? {} : { decidedAt: part.decidedAt })
  };
}

/**
 * Who reads. A person sees their own pending and shared parts in full only in their own
 * session, never through a key or an embedding host. A run's model input (`model`) holds its
 * person's own pending parts in full; every shared part, theirs too, only as its answer text.
 */
export type PrivatePartReader =
  { kind: "person"; userId: string; firstParty: boolean } | { kind: "model"; userId: string };

/** The reader view of a person calling a route: the identity's own session decides. */
export function privatePartReaderOf(identity: AuthenticatedUser): PrivatePartReader {
  return {
    kind: "person",
    userId: getSubjectUserId(identity),
    firstParty: isPersonInOwnSession(identity)
  };
}

/** The view a run's model input is built from: its own person's (SPC-3, point 5). */
export function modelReaderOf(context: RuntimeCallContext): PrivatePartReader {
  return { kind: "model", userId: getRuntimeSubjectUserId(context) };
}

/** Whether the reader sees every row of the part, its calls and results included. */
export function readsPartInFull(
  part: ConversationPrivatePart,
  reader: PrivatePartReader | undefined
) {
  if (!reader || reader.userId !== part.ownerUserId) return false;
  if (reader.kind === "model") return part.state === "pending";
  return reader.firstParty && part.state !== "discarded";
}

/** The refusal of what a private part may not do: write where other readers read. */
export function privatePartError(what: string): AppError {
  return new AppError(
    "FORBIDDEN",
    `${what} cannot run while the answer holds the person's own data, which only they see. Do it in their own chat, or after they share the answer.`,
    { reason: "private_part" },
    { exposeMessage: true }
  );
}

/** The refusal of a second decision on one part, or of a decision that is not the sender's. */
export function privatePartDecidedError(): AppError {
  return new AppError(
    "CONFLICT",
    "This answer was shared or discarded already",
    { reason: "private_part_decided" },
    { exposeMessage: true }
  );
}
