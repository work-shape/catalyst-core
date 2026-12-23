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
import { useWorkspaceDraftController, type StagedFile } from "../workspace/workspace-drafts";
import { keepsPromise, type SendPromise } from "../assistant/send-promise";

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
   * Makes the conversation the files of a first message go to, as it was promised, without
   * opening it. A repeat under the same idempotency key answers the conversation made first.
   */
  createConversationForFiles(
    files: File[],
    idempotencyKey: string,
    promise: SendPromise
  ): Promise<{ id: string }>;
  onError(message: string): void;
}

export interface DraftAttachmentController {
  draftAttachments: DraftAttachment[];
  visibleUploadingAttachments: LocalUploadingAttachment[];
  sendBlockedReason?: string;
  onFilesSelected(files: File[]): void;
  /**
   * The first message of a new conversation is sent: makes the conversation, uploads the files
   * waiting in the composer and answers it once they are ready and it is still what `promise`
   * says; without such files it answers nothing. The conversation belongs to the one message
   * sent under `idempotencyKey`: a repeat of it joins or goes on, any other makes its own.
   */
  sendStagedFiles(idempotencyKey: string, promise: SendPromise): Promise<string | undefined>;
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
// A first message waits this long for its files; then the person decides whether to wait on.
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
  const {
    whole,
    filesNow,
    changeFiles: setStagedFiles,
    changeUpload,
    forgetUpload
  } = useWorkspaceDraftController();
  const stagedFiles = whole({ conversationId: undefined }).files;
  const ended = useRef(false);
  useEffect(() => {
    ended.current = false;
    return () => {
      ended.current = true;
    };
  }, []);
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

  function sendStagedFiles(
    idempotencyKey: string,
    promise: SendPromise
  ): Promise<string | undefined> {
    const { key, send } = filesNow().upload;
    if (key === idempotencyKey && send) return send;
    const sending = uploadStagedFiles(idempotencyKey, promise).finally(() => {
      if (filesNow().upload.send === sending) changeUpload({ send: undefined });
    });
    changeUpload({ send: sending });
    return sending;
  }

  async function uploadStagedFiles(key: string, promise: SendPromise): Promise<string | undefined> {
    // Another message: what was made for the one before is not for it.
    if (filesNow().upload.key !== key) dropUpload(key);
    const { files: staged, upload } = filesNow();
    if (staged.length === 0) return undefined;
    /** Another message took this one's place in the draft meanwhile. */
    const replaced = () => filesNow().upload.key !== key;
    const show = (next: (file: StagedFile) => Partial<StagedFile>) => {
      if (replaced()) return;
      setStagedFiles((current) =>
        current.map(({ error: _error, ...file }) => ({ ...file, status: "staged", ...next(file) }))
      );
    };
    /** Nothing goes out: text and files stay in the composer, the conversation made does not. */
    const giveUp = async (
      conversationId: string,
      reason: string,
      failed: ReadonlyMap<string, string | undefined> = new Map()
    ) => {
      show(({ id }) => {
        const error = failed.get(id);
        return failed.has(id)
          ? { status: "failed", ...(error === undefined ? {} : { error }) }
          : {};
      });
      if (!replaced()) forgetUpload();
      await discardConversation(conversationId, uploadedIds);
      throw new Error(reason);
    };

    show(() => ({ status: "uploading" }));
    let conversationId = upload.conversationId;
    if (conversationId === undefined) {
      const made = await input
        .createConversationForFiles(
          staged.map(({ file }) => file),
          key,
          promise
        )
        .catch((error: unknown) => {
          show(() => ({}));
          throw error;
        });
      conversationId = made.id;
      if (!replaced()) changeUpload({ conversationId });
    }
    const params = { conversationId };
    const waiting = staged.filter((file) => file.uploadedAs === undefined);
    const uploads = await Promise.allSettled(
      waiting.map(({ file }) =>
        uploadLimiter.current(() =>
          uploadFileWithRetry(file, (readFile) =>
            client.conversations.draft_attachments.upload({
              params,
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
    uploads.forEach((result, index) => {
      const file = waiting[index];
      if (!file) return;
      if (result.status === "fulfilled") {
        uploaded.set(file.id, result.value.attachment.id);
      } else {
        refusal ??= uploadErrorMessage(result.reason, file.filename, t);
        refused.set(file.id, uploadFailureReason(result.reason));
      }
    });
    const uploadedIds = [...(upload.attachmentIds ?? []), ...uploaded.values()];
    if (!replaced()) changeUpload({ attachmentIds: uploadedIds });
    if (refusal !== undefined) return giveUp(conversationId, refusal, refused);
    // They stay in the draft until its message was taken, so a send that fails shows them.
    const attachments = await settledDraftAttachments(client, conversationId, ended).finally(() =>
      show((file) => ({ uploadedAs: uploaded.get(file.id) ?? file.uploadedAs }))
    );
    queryClient.setQueryData(keys.draftAttachments(conversationId), attachments);
    const blocked = getSendBlockedReason(attachments, []);
    if (blocked) {
      const failed = new Map<string, undefined>();
      for (const { id, status } of attachments) {
        if (status !== "failed" && status !== "unsupported") continue;
        const file = filesNow().files.find(({ uploadedAs }) => uploadedAs === id);
        if (file) failed.set(file.id, undefined);
      }
      // Still processed after the longest wait: the same message goes on waiting when sent again.
      if (hasProcessingDraftAttachments(attachments) && failed.size === 0) throw new Error(blocked);
      return giveUp(conversationId, blocked, failed);
    }
    // Directly before the run starts: the conversation as it is by now, and the draft as well.
    const { conversation } = await client.conversations.thread.get({ params });
    const draft = filesNow();
    const shown = new Set(draft.files.flatMap(({ uploadedAs }) => uploadedAs ?? []));
    if (
      replaced() ||
      (draft.startsPrivate && !promise.onlyMe) ||
      !keepsPromise(promise, conversation, { shown, attached: attachments })
    ) {
      return giveUp(conversationId, t("sendNotAsShown"));
    }
    return conversationId;
  }

  /** The next send, of the message `key` where it is known, uploads the files anew. */
  function dropUpload(key?: string) {
    const { conversationId, attachmentIds = [], send } = filesNow().upload;
    forgetUpload(key);
    // A send still on its way finds that it was replaced, and discards what it made itself.
    if (conversationId && !send) {
      discardConversation(conversationId, attachmentIds).catch(() => undefined);
    }
  }

  /**
   * Deletes a conversation made for files whose message was not sent to it, with the files this
   * draft uploaded. The instance keeps one that holds a message or another file, such as one the
   * person added to it in another tab.
   */
  async function discardConversation(
    conversationId: string,
    attachmentIds: readonly string[]
  ): Promise<void> {
    const params = { conversationId };
    try {
      const { draft_attachments: drafts } = client.conversations;
      const left = await listAll((paging) => drafts.list({ params, query: paging }));
      for (const { id } of left) {
        if (!attachmentIds.includes(id)) continue;
        await drafts.delete({ params: { conversationId, attachmentId: id } });
      }
      await client.conversations.delete({ params, query: { discardEmpty: "true" } });
      await queryClient.invalidateQueries({ queryKey: keys.conversationsScope() });
    } catch {
      // Not empty after all, or not reached: the person reads why nothing was sent.
    }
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
      const { files, upload } = filesNow();
      const uploaded = files.some((file) => file.id === attachmentId && file.uploadedAs);
      setStagedFiles((current) => withoutDraftAttachment(current, attachmentId));
      // It is in the conversation made for the message, which so is not this message's any
      // more. A send on its way finds the file gone, and sends nothing.
      if (uploaded && !upload.send) dropUpload();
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
    // Called once the conversation's message was submitted: the files that went are no draft.
    if (filesNow().upload.conversationId === conversationId) {
      changeUpload({ key: undefined, conversationId: undefined });
      setStagedFiles((current) => current.filter((file) => file.uploadedAs === undefined));
    }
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
