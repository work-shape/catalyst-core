import {
  AppError,
  getSubjectUserId,
  isPersonInOwnSession,
  privatePartSummaryOf,
  type AuthenticatedUser,
  type ConversationId,
  type PrivatePartDecision,
  type PrivatePartSummary
} from "@work-shape/catalyst-core";
import type { ResolvedChatServerOptions } from "../types";
import { requireChatConversationAccess } from "./conversation-access";

// Share and Discard of a private part (SPC-3, connections-and-secrets.md, "Personal Connections
// in shared chats", point 4): only its sender, once, in their own session. No agent tool, key
// or embedding host decides one. The audit names the part, never its content.

/**
 * Shares or discards the caller's own pending part. Another person's part answers as missing;
 * a second decision answers `private_part_decided`; a part whose run still runs is refused.
 */
export async function decidePrivatePart(
  options: ResolvedChatServerOptions,
  user: AuthenticatedUser,
  context: { correlationId: string },
  input: { conversationId: ConversationId; partId: string; decision: PrivatePartDecision }
): Promise<{ part: PrivatePartSummary }> {
  const conversation = await requireChatConversationAccess(options, input.conversationId, user);
  if (!isPersonInOwnSession(user)) {
    throw new AppError(
      "FORBIDDEN",
      "Only the person whose answer it is shares or discards it, signed in themself",
      { reason: "private_part" },
      { exposeMessage: true }
    );
  }
  const part = await options.stores.conversations.decidePrivatePart({
    clientInstanceId: options.clientInstanceId,
    conversationId: conversation.id,
    partId: input.partId,
    userId: getSubjectUserId(user),
    decision: input.decision
  });
  await options.auditRecorder
    .bind({ actor: user, correlationId: context.correlationId })
    .record(
      input.decision === "share"
        ? "conversation.private_part_shared"
        : "conversation.private_part_discarded",
      {
        subject: conversation.id,
        payload: {
          workspaceId: conversation.collaborationWorkspaceId,
          runId: part.runId,
          partId: part.id
        }
      }
    );
  return { part: privatePartSummaryOf(part) };
}
