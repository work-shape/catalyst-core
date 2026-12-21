import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WORKFLOW_RUN_FILE_MAX_BYTES,
  WORKFLOW_RUN_FILES_MAX_BYTES,
  asConversationId,
  asManagedFileId,
  createPlatformId,
  type ConversationId,
  type WorkflowRun
} from "@work-shape/catalyst-core";
import { createManagedObjectAccess } from "@work-shape/catalyst-capability-sdk";
import { capabilityStoresOf } from "@work-shape/catalyst-client-assembly";
import { createWorkflowRunFiles, runFilesOwner } from "@work-shape/catalyst-workflows";
import { clientInstanceId } from "./support/access-instance";
import { MemoryObjectStorage } from "./support/memory-object-storage";
import { withTestSql } from "./support/test-sql";
import { readyWorkflows, start } from "./support/workflow-runs";
import type { WorkflowFixture } from "./support/workflow-instance";

// The files of a Workflow run on real Postgres: kept below the run's prefix and owned by the
// run, named in step data by a reference only that run's steps may use, and deleted with the
// run's values.

let open: WorkflowFixture | undefined;
afterEach(async () => {
  await open?.instance.close();
  open = undefined;
});

const pdf = new TextEncoder().encode("%PDF-1.7 a signed contract");
const upload = { filename: "contract.pdf", mimeType: "application/pdf", content: pdf };

function managedFileInput(run: WorkflowRun) {
  return {
    id: createPlatformId("file"),
    clientInstanceId,
    ownerUserId: run.principal.id,
    owner: runFilesOwner(run.id),
    filename: upload.filename,
    byteSize: pdf.byteLength,
    checksum: "a".repeat(64),
    objectKey: `workflow-runs/${run.id}/files/first`
  };
}

// Let both calls get past the first count of the run's bytes before either writes a row.
function waitForBothPuts(objects: MemoryObjectStorage) {
  const put = objects.put.bind(objects);
  let release!: () => void;
  const both = new Promise<void>((resolve) => {
    release = resolve;
  });
  let count = 0;
  vi.spyOn(objects, "put").mockImplementation(async (...args) => {
    await put(...args);
    if (++count === 2) release();
    await both;
  });
}

async function prepared() {
  const objects = new MemoryObjectStorage();
  const t = await readyWorkflows(
    (fixture) => {
      open = fixture;
    },
    { datasetObjects: objects }
  );
  // The copies an agent gets lie where the attachment handlers keep their files, and the
  // handler removes them as document processing does when a conversation is deleted.
  const handler = createManagedObjectAccess({
    clientInstanceId,
    files: t.stores.files,
    byteStore: objects,
    keyFactory: {
      createFileObjectKey: (input) =>
        `documents/${input.conversationId}/${createPlatformId("obj")}`,
      createArtifactObjectKey: (input) =>
        `documents/${input.conversationId}/${input.kind}/${createPlatformId("obj")}`
    }
  });
  const readRun = async (): Promise<WorkflowRun> => {
    const started = await start(t);
    const run = await t.stores.workflowRuns.readRun({ clientInstanceId, id: started.id });
    if (!run) throw new Error("Missing persisted run");
    return run;
  };
  const files = createWorkflowRunFiles({
    clientInstanceId,
    stores: t.stores,
    objects,
    releaseThread: async (conversationId) => {
      await handler.deleteConversationObjects({
        conversationId,
        deletedAt: new Date().toISOString()
      });
    },
    now: () => new Date()
  });
  const run = await readRun();
  // Leave room for just one upload without allocating the rest of the run's bytes.
  const fill = () =>
    t.stores.files.createManagedFile({
      clientInstanceId,
      ownerUserId: run.principal.id,
      owner: runFilesOwner(run.id),
      filename: "earlier.pdf",
      byteSize: WORKFLOW_RUN_FILES_MAX_BYTES - pdf.byteLength,
      checksum: "0".repeat(64),
      objectKey: `workflow-runs/${run.id}/files/earlier`
    });
  async function expectOneUpload(fileId: string) {
    const rows = await withTestSql(
      (sql) =>
        sql`select id from managed_files where owner_id = ${run.id} and filename = ${upload.filename}`
    );
    expect(rows).toEqual([{ id: fileId }]);
    expect(objects.size).toBe(1);
    expect(
      await t.stores.audit.listAuditEvents({ clientInstanceId, type: "workflow_run.file_kept" })
    ).toHaveLength(1);
  }
  return { t, objects, handler, files, run, readRun, fill, expectOneUpload };
}

describe("the files of a Workflow run", () => {
  it("keeps a file below the run's prefix, owned by the run, and answers its reference", async () => {
    const { t, objects, files, run } = await prepared();
    const reference = await files.create({
      run,
      filename: "contract.pdf",
      mimeType: "application/pdf",
      content: pdf
    });
    expect(reference).toMatchObject({
      name: "contract.pdf",
      mimeType: "application/pdf",
      bytes: pdf.byteLength
    });
    const [file] = await t.stores.files.listOwnedManagedFilesById({
      clientInstanceId,
      owner: runFilesOwner(run.id),
      fileIds: [reference.$file]
    });
    expect(file).toMatchObject({ status: "available", ownerUserId: run.principal.id });
    expect(file?.objectKey.startsWith(`workflow-runs/${run.id}/files/`)).toBe(true);
    expect(objects.size).toBe(1);
    await expect(files.check(run, [reference])).resolves.toBeUndefined();
    // The audit names size, digest and type, never the file's name.
    const kept = await t.stores.audit.listAuditEvents({
      clientInstanceId,
      type: "workflow_run.file_kept"
    });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.metadata).toMatchObject({ runId: run.id, bytes: pdf.byteLength });
    expect(JSON.stringify(kept)).not.toContain("contract.pdf");
    const read = await files.read(reference.$file);
    expect(read && new TextDecoder().decode(read.bytes)).toBe("%PDF-1.7 a signed contract");
  });

  it("refuses a managed file id already used by another owner or checksum", async () => {
    const { t, run } = await prepared();
    const input = managedFileInput(run);
    await t.stores.files.createManagedFile(input);
    const conflict = { code: "CONFLICT", message: "Managed file id is unavailable" };
    await expect(
      t.stores.files.createManagedFile({ ...input, owner: runFilesOwner("another-run") })
    ).rejects.toMatchObject(conflict);
    await expect(
      t.stores.files.createManagedFile({
        ...input,
        checksum: "b".repeat(64),
        ownedBytesMax: input.byteSize
      })
    ).rejects.toMatchObject(conflict);
  });

  it("reports the owner's byte limit independently of the workflow", async () => {
    const { t, run } = await prepared();
    await expect(
      t.stores.files.createManagedFile({ ...managedFileInput(run), ownedBytesMax: 1 })
    ).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "owned_bytes_full" } });
  });

  it("answers the same file on retry even when it filled the run", async () => {
    const { objects, files, run, fill, expectOneUpload } = await prepared();
    await fill();
    const put = vi.spyOn(objects, "put");
    const input = { run, ...upload, key: "upload-1" };
    const first = await files.create(input);
    expect(await files.create(input)).toEqual(first);
    await expectOneUpload(first.$file);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "keeps one file when two calls use the same key at once (last space: %s)",
    async (lastSpace) => {
      const { objects, files, run, fill, expectOneUpload } = await prepared();
      if (lastSpace) await fill();
      waitForBothPuts(objects);
      const input = { run, ...upload, key: "upload-1" };
      const [first, second] = await Promise.all([files.create(input), files.create(input)]);
      expect(second).toEqual(first);
      await expectOneUpload(first.$file);
    }
  );

  it("refuses a retry of a deleted file before writing its bytes", async () => {
    const { t, objects, files, run } = await prepared();
    const input = { run, ...upload, key: "upload-1" };
    const first = await files.create(input);
    await t.stores.files.markOwnedManagedFilesDeleted({
      clientInstanceId,
      owner: runFilesOwner(run.id),
      fileIds: [asManagedFileId(first.$file)],
      deletedAt: new Date().toISOString()
    });
    const put = vi.spyOn(objects, "put");
    await expect(files.create(input)).rejects.toMatchObject({
      code: "CONFLICT",
      details: { reason: "run_file_unavailable" }
    });
    expect(put).not.toHaveBeenCalled();
  });

  it("refuses one of two concurrent files when only one fits", async () => {
    const { objects, files, run, fill } = await prepared();
    await fill();
    waitForBothPuts(objects);
    const results = await Promise.allSettled([
      files.create({ run, ...upload }),
      files.create({
        run,
        ...upload,
        filename: "other.pdf",
        content: new Uint8Array(pdf.byteLength)
      })
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "CONFLICT", details: { reason: "run_files_full" } }
    });
  });

  it("scopes a run file key to the capability", async () => {
    const { t, files, run } = await prepared();
    const operationRunId = createPlatformId<"OperationRunId">("oprun");
    await t.stores.operationRuns.create({
      id: operationRunId,
      clientInstanceId,
      operation: "intake.request",
      effect: "changing",
      target: "live",
      actor: { kind: "user", id: t.root.id, label: "Author" },
      origin: { kind: "workflow", workflowRunId: run.id, stepRunId: "step-1" },
      inputHash: "a".repeat(64),
      correlationId: run.correlationId,
      startedAt: new Date().toISOString()
    });
    const { runFiles } = capabilityStoresOf({
      clientInstanceId,
      capability: "intake",
      operations: () => new Set(["intake.request"]),
      store: t.stores,
      runFiles: () => files
    });
    const keep = vi.spyOn(files, "create");
    await runFiles?.create({ operationRunId, ...upload, key: "upload-1" });
    expect(keep).toHaveBeenCalledWith(expect.objectContaining({ key: "intake:upload-1" }));
  });

  it("refuses a step a file of another run, or one named otherwise than it is stored", async () => {
    const { files, run, readRun } = await prepared();
    const other = await readRun();
    const reference = await files.create({
      run: other,
      filename: "contract.pdf",
      mimeType: "application/pdf",
      content: pdf
    });
    await expect(files.check(run, [reference])).rejects.toMatchObject({
      code: "file_reference_invalid"
    });
    await expect(
      files.check(other, [{ ...reference, bytes: reference.bytes + 1 }])
    ).rejects.toMatchObject({ code: "file_reference_invalid" });
    await expect(
      files.check(other, [{ ...reference, mimeType: "text/html" }])
    ).rejects.toMatchObject({ code: "file_reference_invalid" });
  });

  it("refuses an empty file, one over the cap, and a run that has ended", async () => {
    const { t, files, run } = await prepared();
    const keep = (content: Uint8Array, target = run) =>
      files.create({ run: target, filename: "a.pdf", mimeType: "application/pdf", content });
    await expect(keep(new Uint8Array())).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(keep(new Uint8Array(WORKFLOW_RUN_FILE_MAX_BYTES + 1))).rejects.toMatchObject({
      code: "VALIDATION_FAILED"
    });
    await expect(keep(pdf, { ...run, status: "done" })).rejects.toMatchObject({
      code: "CONFLICT"
    });
    expect(
      await t.stores.files.ownedManagedFileBytes({ clientInstanceId, owner: runFilesOwner(run.id) })
    ).toBe(0);
  });

  it("deletes the files of a pruned run with their bytes and leaves another run's", async () => {
    const { t, objects, files, run, readRun } = await prepared();
    const other = await readRun();
    const reference = await files.create({
      run,
      filename: "contract.pdf",
      mimeType: "application/pdf",
      content: pdf
    });
    const kept = await files.create({
      run: other,
      filename: "kept.pdf",
      mimeType: "application/pdf",
      content: pdf
    });
    await expect(files.prune(run.id)).resolves.toBe(true);

    await expect(files.read(reference.$file)).resolves.toBeUndefined();
    expect(
      await t.stores.files.ownedManagedFileBytes({ clientInstanceId, owner: runFilesOwner(run.id) })
    ).toBe(0);
    expect(objects.size).toBe(1);
    await expect(files.check(other, [kept])).resolves.toBeUndefined();
  });

  it("leaves no text, file name or bytes of a pruned run in its run threads, and its audit as it was", async () => {
    const { t, objects, handler, files, run, readRun } = await prepared();
    const other = await readRun();
    const ownerUserId = run.principal.id;

    /** A run thread as an agent step leaves it: its task and answer, and a prepared copy. */
    async function threadOf(target: WorkflowRun, name: string): Promise<ConversationId> {
      const reference = await files.create({
        run: target,
        filename: name,
        mimeType: "application/pdf",
        content: pdf
      });
      const threadId = asConversationId(createPlatformId("conv"));
      await withTestSql(async (sql) => {
        await sql`insert into conversations (id, client_instance_id, kind, workflow_run_id, visibility,
            title, status, created_at, updated_at, retained_until)
          values (${threadId}, ${clientInstanceId}, 'run_thread', ${target.id}, 'private', 'Check',
            'active', now(), now(), now() + interval '30 days')`;
        await sql`insert into messages (id, client_instance_id, conversation_id, role, text, metadata, created_at)
          values (${createPlatformId("msg")}, ${clientInstanceId}, ${threadId}, 'user',
            ${`Check ${name}`}, ${sql.json({ fileName: name })}, now()),
            (${createPlatformId("msg")}, ${clientInstanceId}, ${threadId}, 'assistant',
            ${`${name} is signed`}, '{}', now())`;
      });
      await copyInto(threadId, name, reference.$file);
      return threadId;
    }
    async function copyInto(conversationId: ConversationId, name: string, runFileId?: string) {
      const copy = await handler.createFile({
        ownerUserId,
        conversationId,
        filename: name,
        mimeType: "application/pdf",
        bytes: pdf
      });
      await t.stores.files.createConversationAttachment({
        clientInstanceId,
        conversationId,
        fileId: copy.id,
        filename: name,
        mimeType: "application/pdf",
        byteSize: copy.byteSize,
        checksum: copy.checksum,
        status: "ready",
        processingMetadata: { title: name, ...(runFileId ? { runFileId } : {}) }
      });
      await handler.createArtifact({
        conversationId,
        sourceFileId: copy.id,
        kind: "document.text",
        filename: `${name}.txt`,
        mimeType: "text/plain",
        bytes: new TextEncoder().encode(`${name}: a signed contract`),
        metadata: { title: name }
      });
    }

    const pruned = await threadOf(run, "contract-anna.pdf");
    const kept = await threadOf(other, "contract-bert.pdf");
    // A chat with a file of the same name and bytes belongs to no run.
    const chat = asConversationId(
      (
        await t.expectOk(t.root.id, "conversations.create", { payload: { title: "Contracts" } })
      ).json<{ id: string }>().id
    );
    await copyInto(chat, "contract-anna.pdf");
    const auditBefore = await withTestSql(
      (sql) =>
        sql`select * from audit_events where client_instance_id = ${clientInstanceId} order by id`
    );
    const objectsBefore = objects.size;

    await withTestSql(
      (sql) =>
        sql`update workflow_runs set status = 'done', finished_at = now() where id = ${run.id}`
    );
    await expect(files.prune(run.id)).resolves.toBe(true);
    await t.stores.workflowRuns.pruneStepRunData({ clientInstanceId, id: run.id, limit: 100 });
    expect(
      await t.stores.workflowRuns.markRunDataPruned({
        clientInstanceId,
        id: run.id,
        prunedAt: new Date().toISOString()
      })
    ).toBe(true);

    const left = await withTestSql(async (sql) => {
      const rows = async (conversationId: ConversationId) => ({
        messages: await sql`select * from messages where conversation_id = ${conversationId}`,
        attachments:
          await sql`select * from conversation_attachments where conversation_id = ${conversationId}`,
        artifacts:
          await sql`select * from managed_artifacts where conversation_id = ${conversationId}`
      });
      return {
        pruned: await rows(pruned),
        kept: await rows(kept),
        chat: await rows(chat),
        files:
          await sql`select * from managed_files where client_instance_id = ${clientInstanceId}`,
        audit:
          await sql`select * from audit_events where client_instance_id = ${clientInstanceId} order by id`
      };
    });
    // The thread keeps its messages as rows, empty, and nothing of the copy.
    expect(JSON.stringify(left.pruned)).not.toContain("contract-anna");
    expect(left.pruned.messages.map((message) => message.text)).toEqual(["", ""]);
    expect(left.pruned.attachments).toEqual([]);
    expect(left.pruned.artifacts).toEqual([]);
    expect(JSON.stringify(left.files)).not.toMatch(new RegExp(`${run.id}|${pruned}`));
    // The other run's thread, the chat and their files are as they were.
    expect(left.kept.messages.map((message) => message.text).sort()).toEqual([
      "Check contract-bert.pdf",
      "contract-bert.pdf is signed"
    ]);
    for (const rows of [left.kept, left.chat]) {
      expect(rows.attachments.map((row) => row.status)).toEqual(["ready"]);
      expect(rows.artifacts.map((row) => row.status)).toEqual(["available"]);
    }
    expect(left.chat.attachments[0]?.filename).toBe("contract-anna.pdf");
    // The other run's file and two copies, with two artifacts; the pruned run's three are gone.
    expect(left.files.filter((file) => file.status !== "deleted")).toHaveLength(3);
    expect(objects.size).toBe(objectsBefore - 3);
    // The audit keeps what it had: ids, sizes and digests, never a name.
    expect(left.audit).toEqual(auditBefore);
    expect(
      left.audit.filter(
        (event) => event.type === "workflow_run.file_kept" && event.subject === run.id
      )
    ).toHaveLength(1);

    // A run the previous retention version pruned kept its copies' rows: its repair takes them.
    await copyInto(pruned, "contract-anna.pdf");
    await handler.deleteConversationObjects({
      conversationId: pruned,
      deletedAt: new Date().toISOString()
    });
    await withTestSql(
      (sql) => sql`update workflow_runs set data_prune_version = 1 where id = ${run.id}`
    );
    expect(
      await t.stores.workflowRuns.markRunDataPruned({
        clientInstanceId,
        id: run.id,
        prunedAt: new Date().toISOString()
      })
    ).toBe(true);
    const repaired = await withTestSql(
      (
        sql
      ) => sql`select (select count(*)::int from conversation_attachments where conversation_id = ${pruned}) as attachments,
        (select count(*)::int from managed_artifacts where conversation_id = ${pruned}) as artifacts,
        (select count(*)::int from managed_files where object_key like ${`documents/${pruned}/%`}) as files`
    );
    expect(repaired).toEqual([{ attachments: 0, artifacts: 0, files: 0 }]);
  });
});
