import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ApiError,
  listAll,
  type ApiClient,
  type DraftAttachment
} from "@work-shape/catalyst-api-client";
import { invalidateProjectFiles } from "../../shared/api/project-files";
import { useTranslation, type TranslationContextValue } from "../../shared/i18n";
import { projectUploadRefusalText, unpackZipIntoProject } from "../projects/project-zip-upload";
import type { LocalUploadingAttachment } from "../assistant/assistant-composer";
import { useInstance } from "../../shared/api/instance";
import {
  useWorkspaceDraftController,
  type CreatedConversation
} from "../workspace/workspace-drafts";
import { useWorkspaceStay } from "../workspace/workspace-stay";

export interface DraftAttachmentControllerInput {
  enabled: boolean;
  selectedConversationId: string | undefined;
  /** The project the open conversation belongs to: a .zip handed to it is unpacked there. */
  projectId?: string;
  /**
   * The words of the interface's language, where the hook runs above the provider that holds it,
   * as the workspace's chat model does.
   */
  translation?: TranslationContextValue;
  agentName?: string;
  /** The open workspace; files waiting for a first message belong to it. */
  collaborationWorkspaceId: string | undefined;
  isAuthenticated: boolean;
  /**
   * Makes the conversation the files of a first message go to, without opening it. A repeat
   * under the same idempotency key answers the conversation the first call made.
   */
  createConversationForFiles(files: File[], idempotencyKey?: string): Promise<CreatedConversation>;
  /** Opens a conversation whose files could not be got ready, so they can be retried there. */
  showConversationForFiles(conversation: CreatedConversation): void;
  /** The last draft attachment of the conversation was removed and no upload is in flight. */
  onDraftAttachmentsEmptied?(conversationId: string): void;
  onError(message: string): void;
}

export interface DraftAttachmentController {
  draftAttachments: DraftAttachment[];
  visibleUploadingAttachments: LocalUploadingAttachment[];
  sendBlockedReason?: string;
  onFilesSelected(files: File[]): void;
  /**
   * The first message of a new conversation is sent: makes the conversation, uploads the files
   * waiting in the composer and answers once they are ready. Without such files it answers the
   * conversation an earlier send made, until `clearConversationUploads` acknowledges its message,
   * and otherwise nothing. The conversation is made under `idempotencyKey`, the key of the
   * message's draft, so a repeated send of the draft finds the conversation the first made. A
   * send while one is on its way answers with that one and sends nothing again.
   */
  sendStagedFiles(idempotencyKey?: string): Promise<string | undefined>;
  onRemoveDraftAttachment(attachmentId: string): void;
  onRetryDraftAttachment(attachmentId: string): void;
  clearConversationUploads(conversationId: string): void;
}

/** `file` is held while its upload goes or failed, so a failed one can be sent again. */
type LocalUploadingConversationAttachment = LocalUploadingAttachment & {
  conversationId: string;
  file?: File;
};
const MAX_CONCURRENT_UPLOADS = 2;
// The line about an unpacked .zip stays this long where its upload was.
const UNPACKED_NOTE_MS = 6000;
const UPLOAD_ATTEMPTS = 3;
const GATEWAY_FAILURE_STATUSES = [0, 502, 503, 504];
// A dropped folder can run into the instance's limit on changing calls. Each file waits as
// long as the API says and goes on, a bounded number of times.
const RATE_LIMIT_WAITS = 5;
const DRAFT_ATTACHMENT_POLL_MS = 1000;
// A first message waits this long for its files; then their conversation opens with them.
const DRAFT_ATTACHMENT_SETTLE_POLLS = 600;

export function useDraftAttachmentController(
  input: DraftAttachmentControllerInput
): DraftAttachmentController {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const provided = useTranslation();
  const { t, locale } = input.translation ?? provided;
  const uploadLimiter = useRef(createConcurrencyLimiter(MAX_CONCURRENT_UPLOADS));
  const [localUploadingAttachments, setLocalUploadingAttachments] = useState<
    LocalUploadingConversationAttachment[]
  >([]);
  // Files picked before the first message wait here: a conversation is made only when it is sent.
  // They and their upload belong to the draft of that new chat, until its message was taken:
  // another destination has its own, and the person finds these again with the text.
  const stay = useWorkspaceStay();
  const {
    whole,
    filesNow,
    changeFiles: setStagedFiles,
    changeUpload
  } = useWorkspaceDraftController();
  const stagedFiles = whole({ conversationId: undefined }).files;
  const ended = useRef(false);
  useEffect(() => {
    ended.current = false;
    return () => {
      ended.current = true;
    };
  }, []);
  // The start page is left for a conversation: a later start page makes its own, even where
  // the message's submission was never acknowledged here.
  useEffect(() => {
    const { conversation, left } = filesNow().upload;
    if (input.selectedConversationId && conversation && !left) changeUpload({ left: true });
  }, [changeUpload, filesNow, input.selectedConversationId]);
  // Removal settles after later renders, so it reads the uploads and callback of that moment.
  const latest = useRef({ input, localUploadingAttachments });
  latest.current = { input, localUploadingAttachments };
  const draftAttachmentsQuery = useQuery({
    queryKey: keys.draftAttachments(input.selectedConversationId),
    queryFn: () =>
      listAll((paging) =>
        client.conversations.draft_attachments.list({
          params: { conversationId: input.selectedConversationId ?? "" },
          query: paging
        })
      ),
    enabled: input.enabled && input.isAuthenticated && Boolean(input.selectedConversationId),
    ...draftAttachmentPolling
  });
  const draftAttachments = input.selectedConversationId ? (draftAttachmentsQuery.data ?? []) : [];
  const visibleUploadingAttachments = input.selectedConversationId
    ? localUploadingAttachments.filter(
        (attachment) => attachment.conversationId === input.selectedConversationId
      )
    : stagedFiles.map(({ file: _file, uploadedAs: _uploadedAs, ...attachment }) => attachment);
  const visibleLocalAttachments = visibleUploadingAttachments.map(
    ({ file: _file, ...attachment }: LocalUploadingAttachment & { file?: File }) => attachment
  );

  function onFilesSelected(files: File[]) {
    if (!input.enabled) {
      return;
    }
    void uploadFiles(files);
  }

  async function uploadFiles(files: File[]): Promise<void> {
    const selectedFiles = files.filter((file) => file.size > 0);
    if (selectedFiles.length === 0) {
      return;
    }
    const conversationId = input.selectedConversationId;
    if (!conversationId) {
      stageFiles(selectedFiles);
      return;
    }
    // In a chat of a project a .zip is a folder of the project, not a file of the message.
    const projectId = input.projectId;
    const archives = projectId ? selectedFiles.filter(isZipFile) : [];
    if (projectId) {
      for (const archive of archives) {
        unpackZip(conversationId, projectId, archive).catch(() => undefined);
      }
    }
    try {
      const acceptedFiles = selectedFiles.filter(
        (file) =>
          !archives.includes(file) &&
          shouldUploadFile(file, draftAttachments, localUploadingAttachments)
      );
      for (const file of acceptedFiles) {
        void startUpload(conversationId, file);
      }
    } catch (error) {
      input.onError(error instanceof ApiError ? error.message : "File upload failed");
    }
  }

  /**
   * Unpacks a .zip into a folder of the conversation's project. It shows as an upload while it
   * is read, so the message waits for it; nothing of it is attached to the message.
   */
  async function unpackZip(conversationId: string, projectId: string, zip: File): Promise<void> {
    const localId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}:${zip.name}`;
    setLocalUploadingAttachments((current) => [
      ...current,
      {
        id: localId,
        conversationId,
        filename: zip.name,
        byteSize: zip.size,
        mimeType: zip.type || undefined,
        status: "uploading"
      }
    ]);
    let unpackedId: string | undefined;
    try {
      const outcome = await unpackZipIntoProject({
        client,
        projectId,
        zip,
        heldMessage: t("projectFiles.held"),
        confirmReplace: (paths) =>
          window.confirm(t("projectFiles.zipReplace", { count: paths.length }))
      });
      if (outcome.status === "refused") {
        input.onError(projectUploadRefusalText(outcome.refusal, t, locale));
      } else if (outcome.status === "unpacked") {
        // The upload's chip says where the files went for a moment, then goes.
        setLocalUploadingAttachments((current) =>
          current.map((attachment) =>
            attachment.id === localId
              ? {
                  ...attachment,
                  status: "unpacked",
                  note: t(
                    outcome.files === 1
                      ? "projectFiles.zipUnpackedOne"
                      : "projectFiles.zipUnpacked",
                    { count: outcome.files, folder: outcome.folder }
                  )
                }
              : attachment
          )
        );
        unpackedId = localId;
      }
    } catch (error) {
      input.onError(
        error instanceof ApiError && error.message
          ? `${zip.name}: ${error.message}`
          : t("projectFiles.zipFailed", { name: zip.name })
      );
    } finally {
      invalidateProjectFiles(queryClient, keys, projectId);
      if (unpackedId === undefined) {
        setLocalUploadingAttachments((current) =>
          current.filter((attachment) => attachment.id !== localId)
        );
      } else {
        setTimeout(() => {
          setLocalUploadingAttachments((current) =>
            current.filter((attachment) => attachment.id !== localId)
          );
        }, UNPACKED_NOTE_MS);
      }
    }
  }

  function stageFiles(files: File[]) {
    const accepted = files.filter((file) => shouldUploadFile(file, [], stagedFiles));
    setStagedFiles((current) => [
      ...current,
      ...accepted.map((file) => ({
        id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}:${file.name}`,
        file,
        filename: file.name,
        byteSize: file.size,
        mimeType: file.type || undefined,
        status: "staged" as const
      }))
    ]);
  }

  function sendStagedFiles(idempotencyKey?: string): Promise<string | undefined> {
    const sending =
      filesNow().upload.send ??
      uploadStagedFiles(idempotencyKey).finally(() => changeUpload({ send: undefined }));
    changeUpload({ send: sending });
    return sending;
  }

  async function uploadStagedFiles(idempotencyKey?: string): Promise<string | undefined> {
    const { files: staged, upload, startsPrivate } = filesNow();
    const sameMessage = idempotencyKey !== undefined && upload.key === idempotencyKey;
    const made =
      upload.startsPrivate === startsPrivate && (!upload.left || sameMessage)
        ? upload.conversation
        : undefined;
    if (staged.length === 0) {
      // A failed send's conversation takes the message, also once its files were all taken out.
      return made?.id;
    }
    // A refused file stays in the composer as failed, saying why where the API said.
    const restage = (
      uploaded: ReadonlyMap<string, string> = new Map(),
      refused: ReadonlyMap<string, string | undefined> = new Map()
    ) =>
      setStagedFiles((current) =>
        current.map(({ error: _error, ...file }) => {
          const failed = refused.has(file.id);
          const reason = refused.get(file.id);
          return {
            ...file,
            status: failed ? "failed" : "staged",
            ...(reason === undefined ? {} : { error: reason }),
            uploadedAs: uploaded.get(file.id) ?? file.uploadedAs
          };
        })
      );
    // What an earlier send uploaded is in its conversation, not in one made now.
    setStagedFiles((current) =>
      current.map((file) => ({
        ...file,
        status: "uploading",
        uploadedAs: made && file.uploadedAs
      }))
    );
    const conversation =
      made ??
      (await input
        .createConversationForFiles(
          staged.map((stagedFile) => stagedFile.file),
          idempotencyKey
        )
        .catch((error: unknown) => {
          restage();
          throw error;
        }));
    // Read again after the wait: a conversation made before the open workspace was known, or
    // while the person opened a conversation, takes only this message sent again.
    // What the person opens after this stay is beside another draft.
    const now = latest.current.input;
    changeUpload({
      conversation,
      key: idempotencyKey,
      startsPrivate,
      left:
        !stay.isOver() &&
        (now.collaborationWorkspaceId !== input.collaborationWorkspaceId ||
          now.selectedConversationId !== undefined)
    });
    const queryKey = keys.draftAttachments(conversation.id);
    const waiting = staged.filter((stagedFile) => !made || stagedFile.uploadedAs === undefined);
    const uploads = await Promise.allSettled(
      waiting.map(({ file }) =>
        uploadLimiter.current(() =>
          uploadFileWithRetry(file, (readFile) =>
            client.conversations.draft_attachments.upload({
              params: { conversationId: conversation.id },
              query: { agentName: input.agentName },
              file: readFile
            })
          )
        )
      )
    );
    const uploaded = new Map<string, string>();
    const refused = new Map<string, string | undefined>();
    let refusal: string | undefined;
    uploads.forEach((upload, index) => {
      const stagedFile = waiting[index];
      if (!stagedFile) return;
      if (upload.status === "fulfilled") {
        uploaded.set(stagedFile.id, upload.value.attachment.id);
      } else {
        refusal ??= uploadErrorMessage(upload.reason, stagedFile.filename, t);
        refused.set(stagedFile.id, uploadFailureReason(upload.reason));
      }
    });
    if (refusal !== undefined) {
      // A refused upload leaves nothing to retry in the conversation: the files stay here. A
      // conversation that took none of them is discarded, so no row named after a refused file
      // is left behind, and the next send makes a new one; one that took a file is kept for it.
      if (
        uploaded.size === 0 &&
        (!made || staged.every((stagedFile) => stagedFile.uploadedAs === undefined))
      ) {
        await discardEmptyConversation(conversation.id);
      }
      restage(uploaded, refused);
      throw new Error(refusal);
    }
    const attachments = await settledDraftAttachments(client, conversation.id, ended).catch(
      (error: unknown) => {
        restage(uploaded);
        throw error;
      }
    );
    queryClient.setQueryData(queryKey, attachments);
    const blocked = getSendBlockedReason(attachments, []);
    // They stay in the draft until its message was taken, so a send that fails shows them.
    restage(uploaded);
    if (blocked) {
      // Its conversation opens over nothing the person does elsewhere: the next send from the
      // draft opens it.
      if (stay.isOver()) throw new Error(blocked);
      // The files are the conversation's now: it opens, and they are retried or removed there.
      letGoOf(conversation.id);
      queryClient.invalidateQueries({ queryKey }).catch(() => undefined);
      latest.current.input.showConversationForFiles(conversation);
      throw new Error(blocked);
    }
    return conversation.id;
  }

  /**
   * The conversation and what was uploaded to it are no part of the draft any more: its next
   * message makes a conversation of its own, with what was picked since.
   */
  function letGoOf(conversationId: string) {
    if (filesNow().upload.conversation?.id !== conversationId) return;
    changeUpload({ conversation: undefined, key: undefined, left: false });
    setStagedFiles((current) => current.filter((file) => file.uploadedAs === undefined));
  }

  /**
   * Deletes a conversation made for files none of which it took. The instance deletes it only
   * while it holds no message and no file of the person's, and keeps it otherwise.
   */
  async function discardEmptyConversation(conversationId: string): Promise<void> {
    letGoOf(conversationId);
    await client.conversations
      .delete({ params: { conversationId }, query: { discardEmpty: "true" } })
      .then(
        () =>
          queryClient.invalidateQueries({
            queryKey: keys.conversationsScope()
          }),
        // Not empty after all, or not reached: the refusal of the file is what the person reads.
        () => undefined
      );
  }

  async function startUpload(
    conversationId: string,
    file: File,
    localId: string = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}:${file.name}`
  ): Promise<void> {
    const localAttachment: LocalUploadingConversationAttachment = {
      id: localId,
      conversationId,
      filename: file.name,
      byteSize: file.size,
      mimeType: file.type || undefined,
      status: "uploading",
      file
    };
    setLocalUploadingAttachments((currentAttachments) => [
      ...currentAttachments.filter((attachment) => attachment.id !== localId),
      localAttachment
    ]);
    let failure: { error: string | undefined } | undefined;
    await uploadLimiter
      .current(() =>
        uploadFileWithRetry(file, (readFile) =>
          client.conversations.draft_attachments.upload({
            params: { conversationId },
            query: { agentName: input.agentName },
            file: readFile
          })
        )
      )
      .then((response) => {
        queryClient.setQueryData(keys.draftAttachments(conversationId), response.attachments);
        void queryClient.invalidateQueries({
          queryKey: keys.draftAttachments(conversationId)
        });
        void queryClient.invalidateQueries({
          queryKey: keys.conversationsScope()
        });
      })
      .catch((error) => {
        input.onError(uploadErrorMessage(error, file.name, t));
        failure = { error: uploadFailureReason(error) };
      })
      .finally(() => {
        // A failed file stays in the composer, to be retried or removed; the message waits.
        setLocalUploadingAttachments((currentAttachments) =>
          failure === undefined
            ? currentAttachments.filter((attachment) => attachment.id !== localId)
            : currentAttachments.map((attachment) =>
                attachment.id === localId
                  ? {
                      ...attachment,
                      status: "failed" as const,
                      ...(failure?.error === undefined ? {} : { error: failure.error })
                    }
                  : attachment
              )
        );
      });
  }

  function onRemoveDraftAttachment(attachmentId: string) {
    const conversationId = input.selectedConversationId;
    if (
      conversationId &&
      localUploadingAttachments.some(
        (attachment) => attachment.id === attachmentId && attachment.status === "failed"
      )
    ) {
      setLocalUploadingAttachments((current) =>
        current.filter((attachment) => attachment.id !== attachmentId)
      );
      return;
    }
    if (!conversationId) {
      const uploadedAs = stagedFiles.find((file) => file.id === attachmentId)?.uploadedAs;
      const madeFor = filesNow().upload.conversation;
      setStagedFiles((current) => withoutDraftAttachment(current, attachmentId));
      // A file a failed send already uploaded leaves the conversation made for it as well.
      if (uploadedAs && madeFor) {
        client.conversations.draft_attachments
          .delete({ params: { conversationId: madeFor.id, attachmentId: uploadedAs } })
          .catch((error: unknown) =>
            input.onError(error instanceof ApiError ? error.message : "Remove failed")
          );
      }
      return;
    }
    const queryKey = keys.draftAttachments(conversationId);
    void client.conversations.draft_attachments
      .delete({ params: { conversationId, attachmentId } })
      .then(() => {
        const remaining = withoutDraftAttachment(
          queryClient.getQueryData<DraftAttachment[]>(queryKey) ?? [],
          attachmentId
        );
        queryClient.setQueryData(queryKey, remaining);
        void queryClient.invalidateQueries({ queryKey });
        // The conversation leaves the rail with its last draft attachment.
        void queryClient.invalidateQueries({
          queryKey: keys.conversationsScope()
        });
        const uploading = latest.current.localUploadingAttachments.some(
          (attachment) => attachment.conversationId === conversationId
        );
        if (remaining.length === 0 && !uploading) {
          latest.current.input.onDraftAttachmentsEmptied?.(conversationId);
        }
      })
      .catch((error) => input.onError(error instanceof ApiError ? error.message : "Remove failed"));
  }

  function onRetryDraftAttachment(attachmentId: string) {
    const failedLocal = localUploadingAttachments.find(
      (attachment) => attachment.id === attachmentId && attachment.status === "failed"
    );
    if (failedLocal?.file && input.selectedConversationId) {
      startUpload(input.selectedConversationId, failedLocal.file, failedLocal.id).catch(
        () => undefined
      );
      return;
    }
    if (!input.selectedConversationId) {
      // A refused file of a new conversation waits again, and goes with the next send.
      setStagedFiles((current) =>
        current.map((file) => {
          if (file.id !== attachmentId || file.status !== "failed") return file;
          const { error: _error, ...waiting } = file;
          return { ...waiting, status: "staged" as const };
        })
      );
      return;
    }
    void client.conversations.draft_attachments
      .retry({ params: { conversationId: input.selectedConversationId, attachmentId } })
      .then((response) => {
        queryClient.setQueryData(
          keys.draftAttachments(input.selectedConversationId),
          response.attachments
        );
      })
      .catch((error) => input.onError(error instanceof ApiError ? error.message : "Retry failed"));
  }

  function clearConversationUploads(conversationId: string) {
    // Called once the conversation's message was submitted: the start page lets it go.
    letGoOf(conversationId);
    setLocalUploadingAttachments((currentAttachments) =>
      currentAttachments.filter((attachment) => attachment.conversationId !== conversationId)
    );
  }

  return {
    draftAttachments,
    visibleUploadingAttachments: visibleLocalAttachments,
    sendBlockedReason: getSendBlockedReason(
      draftAttachments,
      visibleLocalAttachments.filter(
        (attachment) => attachment.status === "uploading" || attachment.status === "failed"
      )
    ),
    onFilesSelected,
    sendStagedFiles,
    onRemoveDraftAttachment,
    onRetryDraftAttachment,
    clearConversationUploads
  };
}

/**
 * How the list of draft attachments is kept current. A message cannot be sent while one of its
 * files is processed, so the list is read once a second until none is, also while the page is
 * hidden: a tab in the background would otherwise show "Queued" until somebody looked at it
 * again. It is read once more when the page comes back, whatever its age.
 */
export const draftAttachmentPolling = {
  refetchInterval: (query: { state: { data: DraftAttachment[] | undefined } }) =>
    hasProcessingDraftAttachments(query.state.data ?? []) ? DRAFT_ATTACHMENT_POLL_MS : false,
  refetchIntervalInBackground: true,
  refetchOnWindowFocus: "always"
} as const;

function withoutDraftAttachment<Attachment extends { id: string }>(
  attachments: readonly Attachment[],
  attachmentId: string
): Attachment[] {
  return attachments.filter((attachment) => attachment.id !== attachmentId);
}

class UnreadableFileError extends Error {}

/**
 * Reads the file into memory before the request opens, then retries failures that are not an
 * answer from the API. A browser that cannot read a file promptly (a cloud-synced folder that
 * still has to download it) otherwise opens the request and stalls its body until the reverse
 * proxy gives up. Retrying is safe: the API deduplicates uploads by checksum. An upload the API
 * refused for the rate limit waits the time the API names and is sent again.
 */
export async function uploadFileWithRetry<T>(
  file: File,
  upload: (readFile: File) => Promise<T>,
  retryDelayMs = 1000,
  wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
): Promise<T> {
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new UnreadableFileError(file.name);
  }
  const readFile = new File([bytes], file.name, {
    type: file.type,
    lastModified: file.lastModified
  });
  let rateLimitWaits = 0;
  for (let attempt = 1; ;) {
    try {
      return await upload(readFile);
    } catch (error) {
      const retryAfterSeconds = error instanceof ApiError ? error.retryAfterSeconds : undefined;
      if (retryAfterSeconds !== undefined && rateLimitWaits < RATE_LIMIT_WAITS) {
        rateLimitWaits += 1;
        await wait(retryAfterSeconds * 1000);
        continue;
      }
      if (attempt >= UPLOAD_ATTEMPTS || !isTransientUploadError(error)) {
        throw error;
      }
      await wait(attempt * retryDelayMs);
      attempt += 1;
    }
  }
}

function isTransientUploadError(error: unknown): boolean {
  return !(error instanceof ApiError) || GATEWAY_FAILURE_STATUSES.includes(error.status);
}

export function uploadErrorMessage(
  error: unknown,
  filename: string,
  t: TranslationContextValue["t"]
): string {
  if (error instanceof UnreadableFileError) {
    return t("attachmentUploadUnreadable", { filename });
  }
  if (isTransientUploadError(error)) {
    return t("attachmentUploadFailed", { filename });
  }
  return `${filename}: ${(error as ApiError).message}`;
}

/** What the chip of a failed file says: the API's refusal, or nothing beyond "failed". */
function uploadFailureReason(error: unknown): string | undefined {
  return error instanceof ApiError && !isTransientUploadError(error) && error.message
    ? error.message
    : undefined;
}

function createConcurrencyLimiter(maxConcurrency: number) {
  let activeCount = 0;
  const pending: Array<() => void> = [];

  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (activeCount >= maxConcurrency) {
      await new Promise<void>((resolve) => pending.push(resolve));
    }
    activeCount += 1;
    try {
      return await task();
    } finally {
      activeCount -= 1;
      pending.shift()?.();
    }
  };
}

/**
 * The draft attachments of a conversation once none of them is still processed, or as they
 * stand after a bounded wait. Stops when the page that waits is gone.
 */
async function settledDraftAttachments(
  client: ApiClient,
  conversationId: string,
  ended: { readonly current: boolean }
): Promise<DraftAttachment[]> {
  for (let poll = 1; ; poll += 1) {
    if (ended.current) {
      throw new Error("The page that sent the files is gone.");
    }
    const attachments = await listAll((paging) =>
      client.conversations.draft_attachments.list({ params: { conversationId }, query: paging })
    );
    if (!hasProcessingDraftAttachments(attachments) || poll >= DRAFT_ATTACHMENT_SETTLE_POLLS) {
      return attachments;
    }
    await new Promise((resolve) => setTimeout(resolve, DRAFT_ATTACHMENT_POLL_MS));
  }
}

function hasProcessingDraftAttachments(attachments: DraftAttachment[]): boolean {
  return attachments.some(
    (attachment) => attachment.status === "queued" || attachment.status === "preprocessing"
  );
}

function getSendBlockedReason(
  draftAttachments: DraftAttachment[],
  localUploadingAttachments: LocalUploadingAttachment[]
): string | undefined {
  if (localUploadingAttachments.some((attachment) => attachment.status === "uploading")) {
    return "Wait for file upload to finish before sending.";
  }
  if (
    draftAttachments.some((attachment) => attachment.status === "failed") ||
    localUploadingAttachments.some((attachment) => attachment.status === "failed")
  ) {
    return "Remove or retry failed file attachments before sending.";
  }
  if (draftAttachments.some((attachment) => attachment.status === "unsupported")) {
    return "Remove unsupported file attachments before sending.";
  }
  if (
    draftAttachments.some(
      (attachment) => attachment.status === "queued" || attachment.status === "preprocessing"
    )
  ) {
    return "Wait for file processing to finish before sending.";
  }
  return undefined;
}

function isZipFile(file: File): boolean {
  return /\.zip$/iu.test(file.name);
}

function shouldUploadFile(
  file: File,
  draftAttachments: DraftAttachment[],
  localUploadingAttachments: readonly LocalUploadingAttachment[]
): boolean {
  const duplicateExists =
    draftAttachments.some(
      (attachment) => attachment.filename === file.name && attachment.byteSize === file.size
    ) ||
    localUploadingAttachments.some(
      (attachment) => attachment.filename === file.name && attachment.byteSize === file.size
    );
  if (!duplicateExists) {
    return true;
  }
  return window.confirm(`You already uploaded a file named "${file.name}". Upload it again?`);
}
