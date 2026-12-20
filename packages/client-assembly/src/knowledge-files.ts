import { createUploadFileContent } from "@work-shape/catalyst-capability-sdk";
import {
  requireConversationAccess,
  seesAttachment,
  type ChatAttachmentService
} from "@work-shape/catalyst-server";
import type { WorkspaceCommandService } from "@work-shape/catalyst-tool-execution";
import {
  asAgentRunId,
  asConversationId,
  asManagedFileId,
  connectionCallError,
  getSubjectUserId,
  isAppError,
  isAuthenticatedServicePrincipal,
  type AgentRun,
  type AuthenticatedIdentity,
  type ClientInstanceId,
  type ConnectionConversationAttachments,
  type ConnectionConversationFiles,
  type Conversation,
  type ConversationAttachment,
  type ConnectionWorkspaceFiles,
  type KnowledgeFiles,
  type ObjectStorage,
  type OpenedConversationFile,
  type PlatformStores
} from "@work-shape/catalyst-core";

/**
 * The thread of a Workflow agent step: a run thread with no root chat. Its execution workspace
 * is the one the step has with `workspace: true`, and no call creates one in it.
 */
function isWorkflowStepThread(conversation: Pick<Conversation, "kind" | "parentConversationId">) {
  return conversation.kind === "run_thread" && !conversation.parentConversationId;
}

/**
 * The run of a call made in a Workflow agent step's thread, where `actor` is the one the step
 * calls as: the run's principal, or in a test run the person testing. `getConversation` reads
 * no step's thread, so the step is known by the run of the call, which only the agent's runtime
 * names. Nothing for any other run, thread or actor.
 */
async function stepRunOfCall(
  { clientInstanceId, stores }: { clientInstanceId: ClientInstanceId; stores: PlatformStores },
  actor: AuthenticatedIdentity,
  ref: { conversationId: string; agentRunId: string }
): Promise<AgentRun | undefined> {
  const run = await stores.agentRuns.getAgentRun({
    clientInstanceId,
    runId: asAgentRunId(ref.agentRunId)
  });
  if (!run?.workflowStepRunId || run.conversationId !== ref.conversationId) return undefined;
  const callsAs = isAuthenticatedServicePrincipal(actor)
    ? run.principalId === actor.id
    : run.ownerUserId === getSubjectUserId(actor);
  return callsAs ? run : undefined;
}

interface ConversationFileParts {
  clientInstanceId: ClientInstanceId;
  stores: PlatformStores;
  attachments:
    Pick<ChatAttachmentService, "readConversationFile" | "streamConversationFile"> | undefined;
}

/**
 * An attachment of a Conversation by its file, where `opens` lets it be opened: read as
 * `conversations.files.get_content` reads it, through the attachment service that stores it.
 */
async function openAttachment(
  { clientInstanceId, stores, attachments }: ConversationFileParts,
  ref: { conversationId: string; fileId: string },
  opens: (attachment: ConversationAttachment) => Promise<boolean> | boolean,
  /** A file kept `unsupported` too, which a Connection files or attaches and nothing reads. */
  unsupported: boolean
) {
  if (!attachments) return undefined;
  const conversationId = asConversationId(ref.conversationId);
  const attachment = await stores.files.findConversationAttachmentByFile({
    clientInstanceId,
    conversationId,
    fileId: asManagedFileId(ref.fileId)
  });
  if (
    !attachment ||
    (attachment.status !== "ready" && !(unsupported && attachment.status === "unsupported")) ||
    !(await opens(attachment))
  ) {
    return undefined;
  }
  const streamFile = attachments.streamConversationFile?.bind(attachments);
  return {
    filename: attachment.filename,
    ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
    byteSize: attachment.byteSize,
    async read() {
      const file = await attachments.readConversationFile({
        conversationId,
        fileId: ref.fileId
      });
      return file.bytes;
    },
    // Read in pieces where the attachment service can: a file a Connection files elsewhere.
    ...(streamFile
      ? {
          async *stream() {
            yield* (await streamFile({ conversationId, fileId: ref.fileId })).stream();
          }
        }
      : {})
  };
}

/**
 * A file of a Conversation as `actor` may open it now. A service principal is no person and
 * opens none.
 */
async function openConversationFile(
  input: ConversationFileParts,
  actor: AuthenticatedIdentity,
  ref: { conversationId: string; fileId: string },
  unsupported = false
) {
  if (!input.attachments || isAuthenticatedServicePrincipal(actor)) return undefined;
  const { clientInstanceId, stores } = input;
  try {
    await requireConversationAccess(
      { clientInstanceId, stores },
      asConversationId(ref.conversationId),
      actor
    );
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") return undefined;
    throw error;
  }
  // Another person's draft attachment, not sent yet, is theirs alone.
  return openAttachment(
    input,
    ref,
    (attachment) => seesAttachment({ clientInstanceId, stores }, attachment, actor),
    unsupported
  );
}

/** An attachment as a Connection call takes it. */
function connectionInputFile(
  file: NonNullable<Awaited<ReturnType<typeof openAttachment>>>
): OpenedConversationFile {
  return {
    byteSize: file.byteSize,
    name: file.filename,
    ...(file.mimeType === undefined ? {} : { mediaType: file.mimeType }),
    read: file.read,
    ...(file.stream ? { stream: file.stream } : {})
  };
}

/**
 * The files a person adds to a Knowledge Base: a file of a Conversation they may read. Copies go
 * to the instance's store of files.
 */
export function createKnowledgeFiles(
  input: ConversationFileParts & { objects: ObjectStorage }
): KnowledgeFiles {
  return {
    objects: input.objects,
    open: (actor, ref) => openConversationFile(input, actor, ref)
  };
}

/**
 * The files a Connection operation may take, named by one field: an attachment of the
 * conversation the call is made in, by its fileId, or else a file of its execution workspace, by
 * its path, such as a deck the agent made. A subagent's thread holds no attachments of its own,
 * so it is resolved to its root chat, as every tool that takes a conversation file does, and
 * reads its root's workspace. A person must be allowed to open the root chat now. A Workflow
 * agent step's thread has no root chat: the step reaches the files of its own thread, those of
 * its task and those an operation saved into it, and the workspace of its thread, as its
 * workspace tools do, whoever it calls as. A service principal reaches nothing else.
 */
export function createConnectionConversationFiles(
  input: ConversationFileParts & { workspace?: Pick<WorkspaceCommandService, "openFile"> }
): ConnectionConversationFiles {
  const openWorkspaceFile = async (
    workspace: Pick<WorkspaceCommandService, "openFile">,
    conversationId: string,
    path: string
  ) => {
    const file = await workspace.openFile({
      clientInstanceId: input.clientInstanceId,
      conversationId: asConversationId(conversationId),
      path
    });
    if (!file) return undefined;
    const name = path.split("/").at(-1);
    return {
      byteSize: file.byteSize,
      ...(name ? { name } : {}),
      ...(file.mimeType === undefined ? {} : { mediaType: file.mimeType }),
      read: file.read,
      stream: file.stream
    };
  };
  return {
    async open(actor, ref) {
      const conversation = await input.stores.conversations.getConversation(
        input.clientInstanceId,
        asConversationId(ref.conversationId)
      );
      if (!conversation) {
        // A Workflow agent step's thread, known by the run of the call. A draft there is no
        // file of the step yet.
        if (!(await stepRunOfCall(input, actor, ref))) return undefined;
        const own = await openAttachment(
          input,
          ref,
          (attachment) => attachment.messageId !== undefined,
          true
        );
        if (own) return connectionInputFile(own);
        if (!input.workspace) return undefined;
        return openWorkspaceFile(input.workspace, ref.conversationId, ref.fileId);
      }
      const rootId =
        conversation.kind === "run_thread" ? conversation.parentConversationId : conversation.id;
      if (rootId) {
        const file = await openConversationFile(
          input,
          actor,
          { conversationId: rootId, fileId: ref.fileId },
          true
        );
        if (file) return connectionInputFile(file);
      }
      if (!input.workspace || !rootId || isAuthenticatedServicePrincipal(actor)) return undefined;
      try {
        await requireConversationAccess(input, asConversationId(rootId), actor);
      } catch (error) {
        if (isAppError(error) && error.code === "NOT_FOUND") return undefined;
        throw error;
      }
      return openWorkspaceFile(input.workspace, conversation.id, ref.fileId);
    }
  };
}

/**
 * Where a Connection operation that `producesFiles` saves: the execution workspace of the
 * conversation the agent's call is made in, through the store path `web_download` takes. A
 * subagent's thread saves into its root's workspace. A person's call in a chat creates the
 * workspace where there is none yet. A Workflow agent step's thread uses only the workspace the
 * step has with `workspace: true`, whoever calls: a run's service principal, or in a test run
 * the person testing, so a test run saves where the published Workflow's run would and refuses
 * where it would. The record names the operation as its source.
 */
export function createConnectionWorkspaceFiles(input: {
  clientInstanceId: ClientInstanceId;
  stores: Pick<PlatformStores, "conversations">;
  workspace: Pick<WorkspaceCommandService, "saveFile" | "removeSavedFile">;
}): ConnectionWorkspaceFiles {
  return {
    async save(actor, ref, file) {
      const conversationId = asConversationId(ref.conversationId);
      // `getConversation` reads no Workflow agent step's thread: it, like a conversation that
      // does not exist, is only looked up in the workspace store, which knows its run.
      const conversation = await input.stores.conversations.getConversation(
        input.clientInstanceId,
        conversationId
      );
      const createsWorkspace =
        conversation !== undefined &&
        !isWorkflowStepThread(conversation) &&
        !isAuthenticatedServicePrincipal(actor);
      const saved = await input.workspace.saveFile({
        clientInstanceId: input.clientInstanceId,
        conversationId,
        ...(createsWorkspace ? { ownerUserId: getSubjectUserId(actor) } : {}),
        source: ref.operation,
        name: file.name,
        ...(file.mediaType === undefined ? {} : { mediaType: file.mediaType }),
        bytes: file.bytes,
        ...(file.replaces === undefined ? {} : { replaces: file.replaces })
      });
      if (saved.status === "too_large") throw connectionCallError("output_file_too_large");
      if (saved.status === "unavailable") throw connectionCallError("output_file_unavailable");
      return { path: saved.path, byteSize: saved.byteSize, version: saved.version };
    },
    remove(ref, file) {
      return input.workspace.removeSavedFile({
        clientInstanceId: input.clientInstanceId,
        conversationId: asConversationId(ref.conversationId),
        path: file.path,
        version: file.version
      });
    }
  };
}

/** Keeps a file no attachment handler takes as a draft attachment with status `unsupported`. */
export type KeepUnsupportedConversationFile = (file: {
  conversationId: ReturnType<typeof asConversationId>;
  ownerUserId: string;
  filename: string;
  mimeType?: string;
  bytes: Uint8Array;
}) => Promise<ConversationAttachment>;

/**
 * Where a Connection operation that `producesConversationFiles` saves: the files of the root
 * conversation of the agent's call, through the instance's attachment handlers as a person's
 * upload goes, so they prepare it where they keep their files. A subagent's thread saves into
 * its root chat, and a person must be allowed to open the root chat now. A Workflow agent
 * step's thread saves into itself, for whom the step calls as: its run's principal, or in a
 * test run the person testing. The attachment belongs to the message that started the run in the root
 * conversation, so it is one of the conversation's files at once and never waits in the
 * composer. A type no handler takes is kept as `unsupported` where `keepUnsupported` is given.
 */
export function createConnectionConversationAttachments(input: {
  clientInstanceId: ClientInstanceId;
  stores: PlatformStores;
  attachments: Pick<ChatAttachmentService, "uploadDraftAttachment">;
  keepUnsupported?: KeepUnsupportedConversationFile;
}): ConnectionConversationAttachments {
  const { clientInstanceId, stores } = input;
  const unavailable = () => connectionCallError("output_file_unavailable");
  /**
   * The run of the root conversation a person's call in a chat or a subagent's thread was made
   * under: a subagent's parent. The person must be allowed to open the root chat now.
   */
  const rootRunOf = async (
    conversation: Conversation,
    actor: AuthenticatedIdentity,
    agentRunId: string
  ) => {
    if (isAuthenticatedServicePrincipal(actor)) return undefined;
    const rootId =
      conversation.kind === "run_thread"
        ? (conversation.parentConversationId ?? conversation.id)
        : conversation.id;
    try {
      await requireConversationAccess(
        { clientInstanceId, stores },
        asConversationId(rootId),
        actor
      );
    } catch (error) {
      if (isAppError(error) && error.code === "NOT_FOUND") return undefined;
      throw error;
    }
    let run = await stores.agentRuns.getAgentRun({
      clientInstanceId,
      runId: asAgentRunId(agentRunId)
    });
    if (run?.conversationId !== conversation.id) return undefined;
    while (run && run.conversationId !== rootId && run.parentRunId) {
      run = await stores.agentRuns.getAgentRun({ clientInstanceId, runId: run.parentRunId });
    }
    return run?.conversationId === rootId ? run : undefined;
  };
  return {
    async save(actor, ref, file) {
      const conversation = await stores.conversations.getConversation(
        clientInstanceId,
        asConversationId(ref.conversationId)
      );
      // A Workflow agent step's thread, known by the run of the call, saves into itself.
      const run = conversation
        ? await rootRunOf(conversation, actor, ref.agentRunId)
        : await stepRunOfCall(input, actor, ref);
      const ownerUserId = run?.ownerUserId ?? run?.principalId;
      if (!run || !ownerUserId) throw unavailable();
      const rootId = run.conversationId;
      const mimeType = file.mediaType;
      let attachment: ConversationAttachment;
      try {
        ({ attachment } = await input.attachments.uploadDraftAttachment({
          conversationId: rootId,
          ownerUserId,
          filename: file.name,
          ...(mimeType === undefined ? {} : { mimeType }),
          content: createUploadFileContent(file.bytes)
        }));
      } catch (error) {
        // No handler takes this kind of file, or its bytes are not what its name says.
        if (
          !isAppError(error) ||
          (error.code !== "BAD_REQUEST" && error.code !== "VALIDATION_FAILED")
        ) {
          throw error;
        }
        if (!input.keepUnsupported) throw unavailable();
        attachment = await input.keepUnsupported({
          conversationId: rootId,
          ownerUserId,
          filename: file.name,
          ...(mimeType === undefined ? {} : { mimeType }),
          bytes: file.bytes
        });
      }
      if (attachment.messageId === undefined) {
        attachment =
          (await stores.files.claimDraftAttachmentForMessage({
            clientInstanceId,
            conversationId: rootId,
            attachmentId: attachment.id,
            messageId: run.inputMessageId,
            claimedAt: new Date().toISOString()
          })) ?? attachment;
      }
      return {
        fileId: attachment.fileId,
        name: attachment.filename,
        ...(attachment.mimeType === undefined ? {} : { mediaType: attachment.mimeType }),
        byteSize: attachment.byteSize,
        status: attachment.status
      };
    }
  };
}
