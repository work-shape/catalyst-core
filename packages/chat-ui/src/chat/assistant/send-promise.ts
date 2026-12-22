import type { AreaRecord } from "@work-shape/catalyst-frame";

/**
 * What the composer shows of a message as the person presses send: where it goes and who reads
 * it. A send carries it to the request, and nothing goes out that would not keep it.
 */
export interface SendPromise {
  /** An open conversation, which has its place and its readers. The rest is of a new one. */
  conversationId?: string | undefined;
  /** Undefined while the workspace, and so who reads the message, is not known. */
  collaborationWorkspaceId?: string | undefined;
  /** The workspace is the person's own. */
  personal?: boolean;
  projectId?: string | undefined;
  recordRef?: AreaRecord | undefined;
  /** The composer says that the person alone reads it. */
  onlyMe?: boolean;
}

/**
 * The new conversation as it was promised. The server refuses a private one in a project that
 * others came to read since, so a page that is out of date sends nothing to them.
 */
export function promisedConversation(promise: SendPromise) {
  return {
    ...(promise.collaborationWorkspaceId
      ? { collaborationWorkspaceId: promise.collaborationWorkspaceId }
      : {}),
    ...(promise.projectId ? { projectId: promise.projectId } : {}),
    ...(promise.onlyMe ? { visibility: "private" as const } : {}),
    ...(promise.recordRef ? { recordRef: promise.recordRef } : {})
  };
}

/** The conversation a first message with files is about to go to, as the server has it now. */
export interface MadeConversation {
  id: string;
  collaborationWorkspaceId: string;
  visibility: string;
  projectId?: string | null | undefined;
}

/** Whether that conversation is the promised one and holds no file but those of the message. */
export function keepsPromise(
  promise: SendPromise,
  conversation: MadeConversation,
  files: { shown: ReadonlySet<string>; attached: readonly { id: string }[] }
): boolean {
  return (
    (promise.collaborationWorkspaceId === undefined ||
      promise.collaborationWorkspaceId === conversation.collaborationWorkspaceId) &&
    promise.projectId === (conversation.projectId ?? undefined) &&
    (!promise.onlyMe || conversation.visibility === "private") &&
    files.attached.every(({ id }) => files.shown.has(id))
  );
}

/**
 * Whether a send that had to wait may still go out: to the same place, and to nobody the
 * composer did not speak of when the person asked for it.
 */
export function stillPromised(asked: SendPromise, now: SendPromise): boolean {
  if (asked.conversationId !== undefined || now.conversationId !== undefined) {
    return asked.conversationId === now.conversationId;
  }
  const mine = now.onlyMe === true || now.personal === true;
  return (
    asked.projectId === now.projectId &&
    asked.recordRef?.id === now.recordRef?.id &&
    (asked.collaborationWorkspaceId === now.collaborationWorkspaceId
      ? mine || !asked.onlyMe
      : asked.collaborationWorkspaceId === undefined && mine)
  );
}
