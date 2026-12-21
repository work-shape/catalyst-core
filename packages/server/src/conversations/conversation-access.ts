import {
  AppError,
  asUserId,
  callerPresence,
  getSubjectUserId,
  inProjectAudience,
  isAppError,
  isAuthenticatedServicePrincipal,
  isPersonInOwnSession,
  personalApiKeyIdOf,
  type AuthenticatedIdentity,
  type AuthenticatedUser,
  type CollaborationWorkspace,
  type Conversation,
  type ConversationAttachment,
  type ConversationAttachmentId,
  type ConversationId,
  type DraftAttachment,
  type ManagedArtifactId,
  type ManagedArtifactRecord,
  type ManagedFileId
} from "@work-shape/catalyst-core";
import type { ChatServerOptions } from "../types";
import { requireWorkspaceToWorkIn } from "../workspaces/workspace-access";

const conversationChecked: unique symbol = Symbol("conversation checked");

/**
 * A Conversation whose read check passed for the caller of this call. Only this module makes
 * one, so a path that acts on a conversation and takes it cannot be handed one nobody checked:
 * a raw id or a Conversation read from the store does not compile there.
 */
export type CheckedConversation = Conversation & { readonly [conversationChecked]: true };

/**
 * What a check answers once it passed: nothing else in the server brands a Conversation. The
 * mark is a symbol, so no answer that is serialised carries it.
 */
function checked(conversation: Conversation): CheckedConversation {
  return { ...conversation, [conversationChecked]: true };
}

/**
 * The single read check of a Conversation: it is active, the user reaches its Collaboration
 * Workspace, and a private one is its author's and the people they named. One in a project
 * is read by the project's audience. A holder of a bundle who is no member reaches only their
 * own private ones outside any project. A named person who is no member reads that one chat
 * and nothing else of the workspace (ADR-0034). Every refusal reads as a Conversation that
 * does not exist, so an answer never tells a closed one from one that never was.
 */
export async function requireConversationAccess(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversationId: ConversationId,
  user: AuthenticatedUser
): Promise<CheckedConversation> {
  return (await requireConversationReach(options, conversationId, user)).conversation;
}

/**
 * `requireConversationAccess`, saying how the user reaches the chat: `outside` for a named
 * person who neither is a member of its workspace nor holds a bundle there (CHAT-SHARE-6). Such
 * a reader reaches the workspace only through this conversation, and their turns run with
 * their own rights as a non-member: only the conversation's own paths take this answer.
 */
export async function requireConversationReach(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversationId: ConversationId,
  user: AuthenticatedUser
): Promise<{ conversation: CheckedConversation; outside: boolean }> {
  const reach = await reachOf(options, conversationId, user);
  return { conversation: checked(reach.conversation), outside: reach.outside };
}

async function reachOf(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversationId: ConversationId,
  user: AuthenticatedUser
): Promise<{ conversation: Conversation; outside: boolean }> {
  const conversation = await options.stores.conversations.getConversation(
    options.clientInstanceId,
    conversationId
  );
  if (!conversation || conversation.status !== "active") {
    throw new AppError("NOT_FOUND", "Conversation is not available");
  }
  // A subagent's run thread has no audience of its own: it is read through its root (CR-1).
  // Another run thread, an agent step's, is read through its Workflow run only.
  if (conversation.kind === "run_thread") {
    if (!conversation.parentConversationId) {
      throw new AppError("NOT_FOUND", "Conversation is not available");
    }
    const { outside } = await reachOf(options, conversation.parentConversationId, user);
    return { conversation, outside };
  }
  // A personal key reaches the conversations it created itself and no other (RUN-OUT): not its
  // person's own, not another key's and not one shared with its person. So does every call of a
  // run the key started, the run's tools included. Then its person's own reach is asked too.
  if (callerPresence(user) === "personal_key") {
    const keyId = personalApiKeyIdOf(user);
    if (keyId === undefined || conversation.createdByKeyId !== keyId) {
      throw new AppError("NOT_FOUND", "Conversation is not available");
    }
  }
  const userId = getSubjectUserId(user);
  if (
    conversation.recordRef &&
    (!isPersonInOwnSession(user) || conversation.createdByUserId !== userId)
  ) {
    throw new AppError("NOT_FOUND", "Conversation is not available");
  }
  let member: boolean;
  try {
    ({ member } = await requireWorkspaceToWorkIn(
      options,
      user,
      conversation.collaborationWorkspaceId
    ));
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") {
      // A named person reads the chat, member or not: a private chat outside any project, which
      // only a Shared Workspace's chat can name people on (CHAT-SHARE-6).
      if (
        conversation.kind === "chat" &&
        conversation.visibility === "private" &&
        conversation.projectId === undefined &&
        conversation.people.some((person) => person.userId === userId)
      ) {
        return { conversation, outside: await readsChatFromOutside(options, conversation, user) };
      }
      throw new AppError("NOT_FOUND", "Conversation is not available");
    }
    throw error;
  }
  // In a project the project's audience decides, not the conversation's own visibility, which
  // its writers keep equal to it (PRJ-1). A project is reached through membership alone: a
  // holder of a bundle who is no member reads none of its conversations.
  if (conversation.projectId !== undefined) {
    const project = member
      ? await options.stores.projects.getProject({
          clientInstanceId: options.clientInstanceId,
          projectId: conversation.projectId
        })
      : undefined;
    if (
      !project ||
      project.collaborationWorkspaceId !== conversation.collaborationWorkspaceId ||
      !inProjectAudience(project, getSubjectUserId(user))
    ) {
      throw new AppError("NOT_FOUND", "Conversation is not available");
    }
    return { conversation, outside: false };
  }
  const ownPrivate =
    conversation.visibility === "private" && conversation.createdByUserId === userId;
  // A person its creator named reads it too, and nobody else does (CHAT-SHARE). A holder of a
  // bundle who is no member is named like anyone outside the workspace: their own rights.
  const named = conversation.people.some((person) => person.userId === userId);
  if (conversation.visibility === "private" ? !ownPrivate && !named : !member) {
    throw new AppError("NOT_FOUND", "Conversation is not available");
  }
  return {
    conversation,
    outside: !member && !ownPrivate && (await readsChatFromOutside(options, conversation, user))
  };
}

/**
 * The access check of a write to a Conversation that only a chat Conversation takes: a new
 * message or run, a title, a subject, a move or a deletion. A subagent's run thread is read
 * only; it changes with its root.
 */
export async function requireChatConversationAccess(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversationId: ConversationId,
  user: AuthenticatedUser
): Promise<CheckedConversation> {
  const conversation = await requireConversationAccess(options, conversationId, user);
  if (conversation.kind === "run_thread") {
    throw runThreadIsReadOnly();
  }
  return conversation;
}

/** `requireChatConversationAccess`, saying whether the user reads the chat from outside. */
export async function requireChatConversationReach(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversationId: ConversationId,
  user: AuthenticatedUser
): Promise<{ conversation: CheckedConversation; outside: boolean }> {
  const reach = await requireConversationReach(options, conversationId, user);
  if (reach.conversation.kind === "run_thread") {
    throw runThreadIsReadOnly();
  }
  return reach;
}

/**
 * The workspace of a conversation the caller passed `requireConversationAccess` for. An in-chat
 * path reaches the workspace only through the conversation (CHAT-SHARE-6): it asks no
 * membership, which a named person outside the workspace does not hold.
 */
export async function workspaceOfConversation(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversation: CheckedConversation
): Promise<CollaborationWorkspace> {
  const workspace = await options.stores.workspaces.getWorkspace(
    options.clientInstanceId,
    conversation.collaborationWorkspaceId
  );
  if (!workspace) throw new AppError("NOT_FOUND", "Conversation is not available");
  return workspace;
}

/**
 * The one answer to "does this person read the chat from outside its workspace" (CHAT-SHARE-6,
 * ADR-0034): a person named on it who is no member of its workspace. Holding a Builder or
 * Publisher bundle there does not make them a member: such a person is outside too, the safer
 * answer. Its creator, a member and a service principal are not. A subagent's thread is read as
 * its root chat. Every path that treats an outside reader apart asks this.
 */
export async function readsChatFromOutside(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversation: Conversation,
  actor: AuthenticatedIdentity
): Promise<boolean> {
  if (isAuthenticatedServicePrincipal(actor)) return false;
  const root =
    conversation.kind === "run_thread" && conversation.parentConversationId
      ? await options.stores.conversations.getConversation(
          options.clientInstanceId,
          conversation.parentConversationId
        )
      : conversation;
  if (!root) return false;
  const userId = getSubjectUserId(actor);
  if (root.createdByUserId === userId) return false;
  if (!root.people.some((person) => person.userId === userId)) return false;
  const membership = await options.stores.workspaces.getMembership({
    clientInstanceId: options.clientInstanceId,
    collaborationWorkspaceId: root.collaborationWorkspaceId,
    userId: asUserId(userId)
  });
  return membership === undefined;
}

/**
 * Whether `user` sees an attachment of a conversation they read. One sent with a message, or
 * queued with one, follows that message. A draft, not sent yet, is its uploader's alone,
 * whoever else reads the chat.
 */
export async function seesAttachment(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  attachment: Pick<ConversationAttachment, "id" | "conversationId">,
  user: AuthenticatedUser
): Promise<boolean> {
  const draft = (
    await options.stores.files.listDraftAttachments({
      clientInstanceId: options.clientInstanceId,
      conversationId: attachment.conversationId
    })
  ).find((candidate) => candidate.id === attachment.id);
  return draft === undefined || draft.ownerUserId === getSubjectUserId(user);
}

/** The draft attachments among `attachments` that `user` uploaded: another reader's are theirs. */
export function ownDraftAttachments(
  attachments: readonly DraftAttachment[],
  user: AuthenticatedUser
): DraftAttachment[] {
  const userId = getSubjectUserId(user);
  return attachments.filter((attachment) => attachment.ownerUserId === userId);
}

/**
 * Refuses an attachment of a checked conversation, by its id, that `user` does not see: another
 * person's draft reads as one that does not exist. What is left, the attachment handler checks.
 */
export async function requireAttachmentSeen(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversation: CheckedConversation,
  attachmentId: ConversationAttachmentId,
  user: AuthenticatedUser
): Promise<void> {
  const attachment = await options.stores.files.getConversationAttachment({
    clientInstanceId: options.clientInstanceId,
    conversationId: conversation.id,
    attachmentId
  });
  if (attachment && !(await seesAttachment(options, attachment, user))) {
    throw new AppError("NOT_FOUND", "Draft attachment is not available");
  }
}

/**
 * Refuses a file of a checked conversation that belongs to another person's draft attachment,
 * as `conversations.files.get_content` and every other reader of a conversation's file by its
 * id read it. A file of no attachment is left to the reader's own checks.
 */
export async function requireFileSeen(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversation: CheckedConversation,
  fileId: ManagedFileId,
  user: AuthenticatedUser
): Promise<void> {
  const attachment = await options.stores.files.findConversationAttachmentByFile({
    clientInstanceId: options.clientInstanceId,
    conversationId: conversation.id,
    fileId
  });
  if (attachment && !(await seesAttachment(options, attachment, user))) {
    throw new AppError("NOT_FOUND", "Attachment is not available in this conversation");
  }
}

/**
 * A managed artifact of a checked conversation, read by the conversation and its id: one of
 * another conversation reads as one that does not exist.
 */
export async function conversationArtifact(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversation: CheckedConversation,
  artifactId: ManagedArtifactId
): Promise<ManagedArtifactRecord> {
  const artifact = await options.stores.files.getManagedArtifact({
    clientInstanceId: options.clientInstanceId,
    conversationId: conversation.id,
    artifactId
  });
  if (!artifact) {
    throw new AppError("NOT_FOUND", "Managed artifact is not available in this conversation");
  }
  return artifact;
}

/**
 * An attachment sent in a checked conversation, read by the conversation and its id. A draft
 * one, not yet sent with a message, and one of another conversation read as none.
 */
export async function sentConversationAttachment(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  conversation: CheckedConversation,
  attachmentId: ConversationAttachmentId
): Promise<ConversationAttachment> {
  const attachment = await options.stores.files.getConversationAttachment({
    clientInstanceId: options.clientInstanceId,
    conversationId: conversation.id,
    attachmentId
  });
  if (!attachment?.messageId) {
    throw new AppError("NOT_FOUND", "Attachment is not available in this conversation");
  }
  return attachment;
}

/** The refusal of a write to a run thread. An agent reads it too, so it says what it refuses. */
export function runThreadIsReadOnly(): AppError {
  return new AppError(
    "CONFLICT",
    "A subagent's thread is read only",
    { reason: "run_thread" },
    { exposeMessage: true }
  );
}
