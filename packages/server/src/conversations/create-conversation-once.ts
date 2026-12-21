import { setTimeout as delay } from "node:timers/promises";
import {
  AppError,
  getSubjectUserId,
  type AuthenticatedUser,
  type Conversation,
  type ConversationRecordRef
} from "@work-shape/catalyst-core";
import type { ChatServerOptions } from "../types";
import { requireConversationAccess } from "./conversation-access";
import { withRecordOrigin } from "./record-reader";

/** Reusing a creation key on another record must never reopen the previous chat. */
export function requireSameRecord(
  conversation: Conversation,
  requested?: ConversationRecordRef
): void {
  const saved = conversation.recordRef;
  if (
    saved?.module !== requested?.module ||
    saved?.type !== requested?.type ||
    saved?.id !== requested?.id
  ) {
    throw new AppError("CONFLICT", "The creation key belongs to a different conversation");
  }
}

/** How long a repeat waits for the first call under its key to finish. */
const WAIT_MS = 10_000;
const WAIT_STEP_MS = 100;
/** A claim this old was left by a call that died: the next call under the key takes it over. */
const RECLAIM_PENDING_MS = 5 * 60 * 1000;

/**
 * Creates a conversation once per idempotency key of its creator. A repeat under the key, such
 * as the composer sending the same first message with its files again, is answered with the
 * conversation the first call created, and creates none. A call that failed leaves the key
 * free for the next one.
 */
export async function createConversationOnce(
  options: ChatServerOptions,
  user: AuthenticatedUser,
  idempotencyKey: string,
  create: () => Promise<Conversation>,
  recordRef?: ConversationRecordRef
): Promise<Conversation> {
  const key = {
    clientInstanceId: options.clientInstanceId,
    ownerUserId: getSubjectUserId(user),
    idempotencyKey,
    commandKind: "create_conversation" as const
  };
  const claimInput = {
    ...key,
    reclaimPendingBefore: new Date(Date.now() - RECLAIM_PENDING_MS).toISOString()
  };
  let claim = await options.stores.agentRuns.claimRunStartCommand(claimInput);
  for (let waited = 0; claim.status === "existing"; waited += WAIT_STEP_MS) {
    const { conversationId } = claim.command;
    if (claim.command.status === "completed" && conversationId) {
      const conversation = await requireConversationAccess(options, conversationId, user);
      requireSameRecord(conversation, recordRef);
      return withRecordOrigin(options, user, conversation);
    }
    if (claim.command.status === "failed" || waited >= WAIT_MS) {
      throw new AppError("CONFLICT", "Conversation create is still pending");
    }
    await delay(WAIT_STEP_MS);
    claim = await options.stores.agentRuns.claimRunStartCommand(claimInput);
  }
  const claimedAt = claim.command.updatedAt;
  let conversation: Conversation;
  try {
    conversation = await create();
  } catch (error) {
    await options.stores.agentRuns.releaseRunStartCommand({ ...key, claimedAt });
    throw error;
  }
  await options.stores.agentRuns.completeRunStartCommand({
    ...key,
    claimedAt,
    conversationId: conversation.id,
    updatedAt: new Date().toISOString()
  });
  return conversation;
}
