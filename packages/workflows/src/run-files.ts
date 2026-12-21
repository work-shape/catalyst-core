import { randomUUID } from "node:crypto";
import { sha256Hex } from "@work-shape/catalyst-core/sha256";
import {
  AppError,
  ObjectNotFound,
  asManagedFileId,
  isRecord,
  readObjectBytes,
  WORKFLOW_RUN_FILE_MAX_BYTES,
  WORKFLOW_RUN_FILES_MAX_BYTES,
  isWorkflowRunEnded,
  type ClientInstanceId,
  type ConversationId,
  type ManagedFileOwner,
  type ManagedFileRecord,
  type ObjectStorage,
  type PlatformStores,
  type WorkflowFileReference,
  type WorkflowRun,
  type WorkflowRunId
} from "@work-shape/catalyst-core";
import { principalActor } from "./run-identity";
import { WorkflowStepFailure } from "./step-failure";

// The files of a Workflow run: documents a step took in, such as what a person sent with a
// form. Each is a Managed File the run owns, its bytes in the instance's files store below the
// run's own prefix, and step data names it by a reference, never by its bytes. The files go with
// the run's values; until then only the steps of the same run name them.

const DAY_MS = 86_400_000;
const PRUNE_BATCH = 200;

export const runFilesOwner = (runId: string): ManagedFileOwner => ({
  kind: "workflow_run",
  id: runId
});

const runFilesPrefix = (runId: string) => `workflow-runs/${runId}/files/`;

function runFilesFull() {
  return new AppError(
    "CONFLICT",
    `The files of one run hold at most ${WORKFLOW_RUN_FILES_MAX_BYTES} bytes`,
    { reason: "run_files_full" }
  );
}

function referenceOf(run: WorkflowRun, file: ManagedFileRecord): WorkflowFileReference {
  if (
    file.status !== "available" ||
    file.owner?.kind !== "workflow_run" ||
    file.owner.id !== run.id ||
    file.mimeType === undefined
  ) {
    throw new AppError("CONFLICT", "The file is unavailable to this Workflow run", {
      reason: "run_file_unavailable"
    });
  }
  return { $file: file.id, name: file.filename, mimeType: file.mimeType, bytes: file.byteSize };
}

export interface WorkflowRunFiles {
  /** Keeps a file in a run that has not ended and answers its reference. */
  create(input: {
    run: WorkflowRun;
    /** The same key for the same run, bytes and type answers the file already kept. */
    key?: string;
    filename: string;
    mimeType: string;
    content: Uint8Array;
  }): Promise<WorkflowFileReference>;
  /**
   * Refuses a step whose input names a file that is not the run's, or not as it is stored: a
   * step names only files its own run took in.
   */
  check(run: WorkflowRun, references: readonly WorkflowFileReference[]): Promise<void>;
  /**
   * A file of a run with its bytes, for the agent of a step that names it. `undefined` for a
   * file that is no run's or is gone.
   */
  read(fileId: string): Promise<{ file: ManagedFileRecord; bytes: Uint8Array } | undefined>;
  /**
   * Deletes the files of a run whose values are pruned, and what its run threads hold of the
   * copies its agents got. Answers whether nothing of them is left.
   */
  prune(runId: WorkflowRunId, signal?: AbortSignal): Promise<boolean>;
}

export function createWorkflowRunFiles(options: {
  clientInstanceId: ClientInstanceId;
  stores: PlatformStores;
  objects: ObjectStorage;
  /**
   * Removes what a run thread holds of its attachments: the copies of the run's files an agent
   * got and what was prepared from them. The attachment handlers own those objects.
   */
  releaseThread?(conversationId: ConversationId): Promise<void>;
  now(): Date;
}): WorkflowRunFiles {
  const { clientInstanceId, stores, objects, now } = options;

  /**
   * Without attachment handlers, the copies in a run thread have nobody else to remove them. The
   * engine knows one store, the files store: where every object of the thread's copies, and of
   * what was prepared from them, lies there, they are deleted and their records marked deleted,
   * as a handler alone would, so the records go with the run's values. Where one lies elsewhere,
   * as in the store of a handler since removed, nothing is deleted: the records stay, named by
   * key, size and sha256, so the bytes can be found. A file another conversation names stays.
   */
  async function releaseWithoutHandler(conversationId: ConversationId) {
    const deletion = await stores.files.listConversationManagedObjectsForDeletion({
      clientInstanceId,
      conversationId
    });
    const objectKeys = [...deletion.fileObjectKeys, ...deletion.artifactObjectKeys];
    for (const objectKey of objectKeys) {
      const here = await objects.head(objectKey).then(
        () => true,
        (error: unknown) => {
          if (error instanceof ObjectNotFound) return false;
          throw error;
        }
      );
      if (!here) return;
    }
    for (const objectKey of objectKeys) await objects.delete(objectKey);
    await stores.files.markConversationManagedObjectsDeleted({
      clientInstanceId,
      conversationId,
      deletedAt: now().toISOString()
    });
  }

  return {
    async create({ run, key, filename, mimeType, content }) {
      if (isWorkflowRunEnded(run.status)) {
        throw new AppError("CONFLICT", "The Workflow run has ended, so it keeps no new file", {
          reason: "run_ended"
        });
      }
      if (content.byteLength === 0 || content.byteLength > WORKFLOW_RUN_FILE_MAX_BYTES) {
        throw new AppError(
          "VALIDATION_FAILED",
          `A file of a run has 1 to ${WORKFLOW_RUN_FILE_MAX_BYTES} bytes`,
          { reason: "file_too_large" }
        );
      }
      const owner = runFilesOwner(run.id);
      const sha256 = sha256Hex(content);
      const hash =
        key === undefined
          ? undefined
          : sha256Hex(JSON.stringify([run.id, key, sha256, mimeType])).slice(0, 32);
      const id = hash && asManagedFileId(`file_${hash}`);
      const kept = () =>
        id && stores.files.getManagedFile({ clientInstanceId, fileId: id, includeDeleted: true });
      const existing = await kept();
      if (existing) return referenceOf(run, existing);
      const held = await stores.files.ownedManagedFileBytes({ clientInstanceId, owner });
      if (held + content.byteLength > WORKFLOW_RUN_FILES_MAX_BYTES) {
        // Another call may have kept this file between the lookup and the count.
        const concurrent = await kept();
        if (concurrent) return referenceOf(run, concurrent);
        throw runFilesFull();
      }
      const objectKey = `${runFilesPrefix(run.id)}${hash ?? randomUUID()}`;
      // The bytes first: a row never names an object that is not there. An object whose row
      // was never written lies below the run's prefix and goes with the run's files.
      await objects.put(objectKey, content, { contentType: mimeType });
      const input = {
        ...(id ? { id } : {}),
        clientInstanceId,
        // A test run's files are its tester's, as its agent acts for the tester.
        ownerUserId:
          run.mode === "test" && run.startedBy.kind === "user"
            ? run.startedBy.id
            : run.principal.id,
        owner,
        ownedBytesMax: WORKFLOW_RUN_FILES_MAX_BYTES,
        filename,
        mimeType,
        byteSize: content.byteLength,
        checksum: sha256,
        objectKey
      };
      const file = await stores.files.createManagedFile(input).catch((error: unknown) => {
        if (
          error instanceof AppError &&
          error.code === "CONFLICT" &&
          isRecord(error.details) &&
          error.details.reason === "owned_bytes_full"
        ) {
          throw runFilesFull();
        }
        throw error;
      });
      const reference = referenceOf(run, file);
      if (file.reused) return reference;
      // Size, digest and type only: a file's name never goes into the audit.
      await stores.audit
        .recorder({
          clientInstanceId,
          recordedActor: principalActor(run),
          correlationId: run.correlationId
        })
        .record("workflow_run.file_kept", {
          subject: run.id,
          payload: { runId: run.id, fileId: file.id, bytes: content.byteLength, sha256, mimeType }
        });
      return reference;
    },

    async check(run, references) {
      if (references.length === 0) return;
      const files = await stores.files.listOwnedManagedFilesById({
        clientInstanceId,
        owner: runFilesOwner(run.id),
        fileIds: references.map((reference) => reference.$file)
      });
      const byId = new Map<string, (typeof files)[number]>(files.map((file) => [file.id, file]));
      for (const reference of references) {
        const file = byId.get(reference.$file);
        if (
          !file ||
          file.status !== "available" ||
          file.byteSize !== reference.bytes ||
          file.mimeType !== reference.mimeType
        ) {
          throw new WorkflowStepFailure(
            "file_reference_invalid",
            "The input names a file that is not one of this run's"
          );
        }
      }
    },

    async read(fileId) {
      const file = await stores.files.getManagedFile({
        clientInstanceId,
        fileId: asManagedFileId(fileId)
      });
      if (!file || file.status !== "available" || file.owner?.kind !== "workflow_run") {
        return undefined;
      }
      return { file, bytes: await readObjectBytes(objects, file.objectKey) };
    },

    async prune(runId, signal) {
      const owner = runFilesOwner(runId);
      for (const conversationId of await stores.childAgentRuns.listWorkflowRunThreadIds({
        clientInstanceId,
        runId
      })) {
        if (signal?.aborted) return false;
        if (options.releaseThread) await options.releaseThread(conversationId);
        else await releaseWithoutHandler(conversationId);
      }
      await objects.deletePrefix(runFilesPrefix(runId));
      for (;;) {
        if (signal?.aborted) return false;
        const files = await stores.files.listOwnedManagedFiles({
          clientInstanceId,
          owner,
          createdAfter: new Date(0).toISOString(),
          createdBefore: new Date(now().getTime() + DAY_MS).toISOString(),
          limit: PRUNE_BATCH
        });
        if (files.length === 0) return true;
        // An object outside the run's prefix, which no file of this release has, goes too.
        for (const file of files) await objects.delete(file.objectKey);
        await stores.files.deleteOwnedManagedFiles({
          clientInstanceId,
          owner,
          fileIds: files.map((file) => file.id)
        });
      }
    }
  };
}
