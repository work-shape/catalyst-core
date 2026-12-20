import {
  isAppError,
  readObjectBytes,
  type ClientInstanceId,
  type ConversationId,
  type ExecutionWorkspace
} from "@work-shape/catalyst-core";
import { normalizeWorkspaceFilePath, workspacePathFromFilename } from "../workspace-tool-results";
import type { WorkspaceToolDependencies } from "./dependencies";
import {
  checkPathFitsWorkspace,
  checkWorkspaceRoom,
  resolveTextFilePath,
  storeTextFile
} from "./stored-text-file";
import { freePath, withExtension } from "./web-download";
import { oneSaveAtATime } from "./workspace-saves";

// One file the platform saves into a conversation's execution workspace for a call that is no
// workspace tool, such as a Connection operation that downloads: the store path web_download
// takes, addressed by the conversation instead of a tool request.

export type SavedWorkspaceFile =
  /** `version` names what this save wrote at `path`, for `removeSavedWorkspaceFile`. */
  | { status: "saved"; path: string; byteSize: number; version: string }
  /** Over the room the workspace has left. Nothing was kept. */
  | { status: "too_large" }
  /** No workspace to save in, or no path the name can take. Nothing was kept. */
  | { status: "unavailable" };

export interface SaveWorkspaceFileInput {
  clientInstanceId: ClientInstanceId;
  /** A subagent's thread saves into its root's workspace, as its workspace tools do. */
  conversationId: ConversationId;
  /**
   * The person a missing workspace is created for. Without one only a workspace that exists is
   * used: a service principal's call, and any call in a Workflow agent step's thread, whose
   * workspace is the step's with `workspace: true`.
   */
  ownerUserId?: string;
  /** What the file's record names as its source. */
  source: string;
  name: string;
  mediaType?: string;
  bytes: Uint8Array;
  /** A path saved before, which this save replaces. Without it the name takes a free path. */
  replaces?: string;
}

const OCTET_STREAM = "application/octet-stream";
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/u;

export async function saveWorkspaceFile(
  deps: WorkspaceToolDependencies,
  input: SaveWorkspaceFileInput
): Promise<SavedWorkspaceFile> {
  const { fileStore } = deps;
  if (!fileStore) return { status: "unavailable" };
  const workspace = await workspaceOf(deps, input);
  if (!workspace) return { status: "unavailable" };
  return oneSaveAtATime(workspace.id, () =>
    saveInto(deps, { ...deps, fileStore }, workspace, input)
  );
}

async function saveInto(
  deps: WorkspaceToolDependencies,
  stores: Parameters<typeof storeTextFile>[0],
  workspace: ExecutionWorkspace,
  input: SaveWorkspaceFileInput
): Promise<SavedWorkspaceFile> {
  const files = await deps.store.executionWorkspaces.listWorkspaceFiles({
    clientInstanceId: input.clientInstanceId,
    workspaceId: workspace.id
  });
  const mediaType = mediaTypeOf(input.mediaType);
  // Like a name a server gives in web_download: it never replaces a file, such as an imported
  // attachment of the same name, and takes the next free name instead.
  const target = resolveTextFilePath(
    input.replaces ??
      freePath(files, withExtension(workspacePathFromFilename(input.name, "download"), mediaType)),
    deps.limits
  );
  if (target.status === "failed") return { status: "unavailable" };
  if (checkPathFitsWorkspace(files, target.value).status === "failed") {
    return { status: "unavailable" };
  }
  const room = checkWorkspaceRoom(deps, files, target.value, input.bytes.byteLength);
  if (room.status === "failed") return { status: "too_large" };
  const stored = await storeTextFile(
    stores,
    { clientInstanceId: input.clientInstanceId },
    {
      toolName: input.source,
      workspace: {
        handle: { kind: "execution_workspace", id: workspace.id },
        conversationId: workspace.conversationId
      },
      path: target.value,
      ifAbsent: input.replaces === undefined,
      bytes: input.bytes,
      // A replaced file keeps nothing of what it was.
      existing: undefined,
      mimeType: mediaType
    }
  );
  return {
    status: "saved",
    path: stored.path,
    byteSize: stored.byteSize,
    version: stored.objectKey
  };
}

/**
 * Removes a file `saveWorkspaceFile` saved, if its path still holds what that save wrote: a
 * file saved over since, by any writer, stays. In line with the saves of the workspace, so a
 * save still waiting is removed after it is written. Nothing where the conversation has no
 * active workspace. The object stays until the workspace is cleaned up, as with every removal.
 */
export async function removeSavedWorkspaceFile(
  deps: WorkspaceToolDependencies,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    path: string;
    version: string;
  }
): Promise<void> {
  const workspace = await workspaceOf(deps, {
    clientInstanceId: input.clientInstanceId,
    conversationId: input.conversationId
  });
  if (!workspace) return;
  const ref = { clientInstanceId: input.clientInstanceId, workspaceId: workspace.id };
  await oneSaveAtATime(workspace.id, async () => {
    const file = await deps.store.executionWorkspaces.getWorkspaceFile({
      ...ref,
      path: input.path
    });
    if (file?.objectKey !== input.version) return;
    await deps.store.executionWorkspaces.deleteWorkspaceFile({
      ...ref,
      path: input.path,
      deletedAt: deps.now()
    });
  });
}

async function workspaceOf(
  deps: WorkspaceToolDependencies,
  input: Pick<SaveWorkspaceFileInput, "clientInstanceId" | "conversationId" | "ownerUserId">
): Promise<ExecutionWorkspace | undefined> {
  const { clientInstanceId, conversationId, ownerUserId } = input;
  try {
    return ownerUserId === undefined
      ? await deps.store.executionWorkspaces.findExecutionWorkspaceOfActiveConversation({
          clientInstanceId,
          conversationId
        })
      : await deps.store.executionWorkspaces.ensureExecutionWorkspace({
          clientInstanceId,
          conversationId,
          ownerUserId,
          now: deps.now()
        });
  } catch (error) {
    // The conversation is not active, or a subagent's thread has no root.
    if (isAppError(error) && error.code === "NOT_FOUND") return undefined;
    throw error;
  }
}

/** A file of a conversation's execution workspace, as the platform reads it for a call. */
export interface OpenedWorkspaceFile {
  byteSize: number;
  mimeType?: string;
  read(): Promise<Uint8Array>;
  /** The bytes a piece at a time, from the start on each call, never held whole. */
  stream(): AsyncIterable<Uint8Array>;
}

/**
 * Opens a file of the conversation's execution workspace by its path, for a call that is no
 * workspace tool, such as a Connection operation that files it. A subagent's thread reads its
 * root's workspace. Looked up, never created: nothing where the conversation has no workspace,
 * is not active, or has no file at the path.
 */
export async function openWorkspaceFile(
  deps: WorkspaceToolDependencies,
  input: { clientInstanceId: ClientInstanceId; conversationId: ConversationId; path: string }
): Promise<OpenedWorkspaceFile | undefined> {
  const { objectStore } = deps;
  if (!objectStore) return undefined;
  const path = normalizeWorkspaceFilePath(input.path, deps.limits);
  if (path.status === "failed") return undefined;
  const workspace = await workspaceOf(deps, {
    clientInstanceId: input.clientInstanceId,
    conversationId: input.conversationId
  });
  if (!workspace) return undefined;
  const file = await deps.store.executionWorkspaces.getWorkspaceFile({
    clientInstanceId: input.clientInstanceId,
    workspaceId: workspace.id,
    path: path.value
  });
  if (!file) return undefined;
  return {
    byteSize: file.byteSize,
    ...(file.mimeType ? { mimeType: file.mimeType } : {}),
    read: () => readObjectBytes(objectStore, file.objectKey),
    async *stream() {
      yield* (await objectStore.get(file.objectKey)).body;
    }
  };
}

/** The media type without its parameters, or the one of any bytes where it is not one. */
function mediaTypeOf(value: string | undefined): string {
  const mediaType = value?.split(";")[0]?.trim().toLowerCase();
  return mediaType && MEDIA_TYPE.test(mediaType) ? mediaType : OCTET_STREAM;
}
