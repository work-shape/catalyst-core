import { Readable } from "node:stream";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { createHash } from "node:crypto";
import {
  AppError,
  asConversationAttachmentId,
  getSubjectUserId,
  mayUseOwnInChat,
  type ActorAccess,
  type AuthenticatedUser,
  type ConversationId,
  type JsonObject,
  type LocaleCode
} from "@work-shape/catalyst-core";
import { startAttachmentPreviewAtUpload } from "../conversations/attachment-preview";
import { ConversationWorkflow } from "../conversations/conversation-service";
import {
  ownDraftAttachments,
  readsChatFromOutside,
  requireAttachmentSeen,
  type CheckedConversation
} from "../conversations/conversation-access";
import { readMultipartFile, stageMultipartFile } from "../http/multipart-upload";
import type { Route } from "../http/route";
import { conversationIdParam, requirePathParam, resolveRequestLocale } from "./request-context";
import { getWorkspaceAssetSnapshot, ownAgents } from "../workspaces/agent-availability";
import { ProjectFileService } from "../projects/project-files";
import type { ChatServerOptions } from "../types";

export function registerDraftAttachmentRoutes(route: Route, options: ChatServerOptions): void {
  const conversations = new ConversationWorkflow(options);

  // A draft attachment is its uploader's alone, whoever else reads the chat: every path here
  // lists, retries and removes only the caller's own.
  route(apiOperations["conversations.draft_attachments.list"], async ({ user, params }) => {
    const conversationId = conversationIdParam(params);
    await conversations.requireConversationAccess(conversationId, user);
    return listed(await ownDrafts(options, conversationId, user));
  });

  route(
    apiOperations["conversations.draft_attachments.upload"],
    async ({ user, access, params, query, request }) => {
      const conversationId = conversationIdParam(params);
      await conversations.requireConversationAccess(conversationId, user);
      const file = await readMultipartFile(request);
      if (!file) {
        throw new AppError("VALIDATION_FAILED", "A file upload is required");
      }
      const staged = await stageMultipartFile(file.file);
      try {
        if (file.file.truncated) {
          throw new AppError("VALIDATION_FAILED", "File exceeds the configured upload size limit");
        }
        // Receiving the body can take minutes. Check again before any bytes are stored, so that
        // a Conversation deleted in the meantime does not receive objects nothing cleans up.
        const conversation = await conversations.requireConversationAccess(conversationId, user);
        const projectFiles = new ProjectFileService(options);
        // Refuse a full folder early. Until the message is stored the draft stays private.
        if (!(await projectFiles.roomFor(conversation, staged.content.byteSize))) {
          throw new AppError(
            "VALIDATION_FAILED",
            "The project's folder has no room for this file",
            { reason: "project_files_full" },
            { exposeMessage: true }
          );
        }
        const workspaceToolsAvailable = await workspaceToolsFor(
          options,
          conversations,
          user,
          access,
          conversation,
          query.agentName
        );
        const service = attachments(options);
        const { attachment, outcome } = await service.uploadDraftAttachment({
          conversationId,
          workspaceToolsAvailable,
          locale: resolveRequestLocale(options, request),
          ownerUserId: getSubjectUserId(user),
          filename: file.filename,
          mimeType: file.mimetype,
          content: staged.content
        });
        // Only this route receives device uploads, so the draft it returns is marked whatever the
        // outcome: the same bytes attached again after removing them come back as the earlier
        // draft, reactivated without its mark. A draft made by "Add from project" is marked only
        // when its bytes come from the device too.
        if (conversation.projectId && attachment.messageId === undefined) {
          await options.stores.files.markDraftProjectUpload({
            clientInstanceId: options.clientInstanceId,
            conversationId,
            ownerUserId: getSubjectUserId(user),
            attachmentId: attachment.id,
            projectId: conversation.projectId
          });
        }
        // Bytes already sent in this chat come back as that sent attachment, and no send claims
        // it again. They are no draft anyone can withdraw, so they land now, as they always did.
        const projectFile =
          conversation.projectId !== undefined && attachment.messageId !== undefined
            ? await projectFiles.landUpload(conversation, user, {
                filename: file.filename,
                ...(file.mimetype ? { mimeType: file.mimetype } : {}),
                bytes: await readAll(staged.content.openStream())
              })
            : undefined;
        // The render takes up to minutes; it starts now and the upload does not wait for it.
        startAttachmentPreviewAtUpload(options, attachment);
        return {
          attachment: withoutNullError(attachment),
          attachments: listed(await ownDrafts(options, conversationId, user)),
          outcome,
          ...(projectFile ? { projectFile } : {})
        };
      } finally {
        await staged.cleanup();
      }
    }
  );

  route(apiOperations["conversations.draft_attachments.retry"], async ({ user, params }) => {
    const conversationId = conversationIdParam(params);
    const conversation = await conversations.requireConversationAccess(conversationId, user);
    const attachmentId = attachmentIdParam(params);
    await requireAttachmentSeen(
      options,
      conversation,
      asConversationAttachmentId(attachmentId),
      user
    );
    const attachment = await attachments(options).retryDraftAttachment({
      conversationId,
      attachmentId
    });
    return {
      attachment: withoutNullError(attachment),
      attachments: listed(await ownDrafts(options, conversationId, user))
    };
  });

  route(apiOperations["conversations.draft_attachments.delete"], async ({ user, params }) => {
    const conversationId = conversationIdParam(params);
    const conversation = await conversations.requireConversationAccess(conversationId, user);
    const attachmentId = attachmentIdParam(params);
    await requireAttachmentSeen(
      options,
      conversation,
      asConversationAttachmentId(attachmentId),
      user
    );
    return withoutNullError(
      await attachments(options).deleteDraftAttachment({ conversationId, attachmentId })
    );
  });
}

/**
 * Whether the agent chosen for the next message has the workspace tools, so that any file may
 * come along: the server checks the agent in the conversation's workspace, or the caller's own
 * agent ("Nur ich") in a chat only they read.
 */
async function workspaceToolsFor(
  options: ChatServerOptions,
  conversations: ConversationWorkflow,
  user: AuthenticatedUser,
  access: ActorAccess,
  conversation: CheckedConversation,
  agentName: string | undefined
): Promise<boolean> {
  if (agentName === undefined) return false;
  // Through the chat alone: a named person outside its workspace holds no membership there,
  // and their turn runs the first agent open to them where the chat's is not (CHAT-SHARE-6).
  const workspace = await conversations.workspaceOfConversation(conversation);
  const outside = await readsChatFromOutside(options, conversation, user);
  const assets = await getWorkspaceAssetSnapshot(options, workspace, access, { outside });
  const agent =
    assets.agents.find((candidate) => candidate.name === agentName) ??
    (outside
      ? assets.agents.find((candidate) => candidate.name === assets.defaultAgentName)
      : mayUseOwnInChat(user, conversation, workspace)
        ? (await ownAgents(options, { user, access }, agentName))[0]
        : undefined);
  if (!agent) throw new AppError("NOT_FOUND", "The selected agent is not available");
  return (
    options.config.executionWorkspaces?.enabled === true &&
    ["workspace.import_files", "workspace.exec"].every((tool) =>
      (agent.toolNames ?? []).includes(tool)
    )
  );
}

/**
 * A draft attachment of bytes the server holds, such as a project file for "Add from project"
 * (PRJ-2): the same path as an upload from the person's device, after the caller's checks.
 */
export async function addDraftAttachmentFromBytes(
  options: ChatServerOptions,
  input: {
    conversation: CheckedConversation;
    user: AuthenticatedUser;
    access: ActorAccess;
    agentName?: string;
    locale?: LocaleCode;
    filename: string;
    mimeType?: string;
    bytes: Uint8Array;
  }
) {
  const service = attachments(options);
  if (input.bytes.byteLength > service.maxFileBytes) {
    throw new AppError(
      "VALIDATION_FAILED",
      "File exceeds the configured upload size limit",
      { reason: "attachment_too_large" },
      { exposeMessage: true }
    );
  }
  const workspaceToolsAvailable = await workspaceToolsFor(
    options,
    new ConversationWorkflow(options),
    input.user,
    input.access,
    input.conversation,
    input.agentName
  );
  const bytes = input.bytes;
  const { attachment, outcome } = await service.uploadDraftAttachment({
    conversationId: input.conversation.id,
    workspaceToolsAvailable,
    ...(input.locale ? { locale: input.locale } : {}),
    ownerUserId: getSubjectUserId(input.user),
    filename: input.filename,
    ...(input.mimeType ? { mimeType: input.mimeType } : {}),
    content: {
      byteSize: bytes.byteLength,
      checksum: createHash("sha256").update(bytes).digest("hex"),
      headerBytes: bytes.slice(0, 8192),
      // One chunk, already read.
      openStream: () => Readable.from([bytes])
    }
  });
  startAttachmentPreviewAtUpload(options, attachment);
  return {
    attachment: withoutNullError(attachment),
    attachments: listed(await ownDrafts(options, input.conversation.id, input.user)),
    outcome
  };
}

/** The draft attachments of a conversation the caller uploaded: another person's are theirs. */
async function ownDrafts(
  options: ChatServerOptions,
  conversationId: ConversationId,
  user: AuthenticatedUser
) {
  return ownDraftAttachments(await attachments(options).listDraftAttachments(conversationId), user);
}

async function readAll(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function attachments(options: ChatServerOptions) {
  if (!options.attachments) {
    throw new AppError("VALIDATION_FAILED", "Attachment handling is not configured");
  }
  return options.attachments;
}

// The stored record may carry `null` for a cleared error; the contract leaves the field out.
function withoutNullError<Attachment extends { error?: JsonObject | null }>(
  attachment: Attachment
) {
  return { ...attachment, error: attachment.error ?? undefined };
}

function listed<Attachment extends { error?: JsonObject | null }>(attachments: Attachment[]) {
  return attachments.map(withoutNullError);
}

function attachmentIdParam(params: { attachmentId: string }): string {
  return requirePathParam(params.attachmentId, "Missing attachment id");
}
