import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import type { ClientInstanceCapability } from "@work-shape/catalyst-client-assembly";
import { parseClientInstanceConfig } from "@work-shape/catalyst-config-schema";
import {
  asConversationId,
  scheduleDedupeKey,
  type ClientInstanceId,
  type ConversationId,
  type PlatformStores
} from "@work-shape/catalyst-core";
import { createFilesystemObjectStorage } from "@work-shape/catalyst-object-storage";
import { expireConversationsJob } from "@work-shape/catalyst-server";
import { jsonObject, required, text } from "./support/assertions";
import { workspaceInfrastructure } from "./support/fixtures";
import {
  createManagedObjectTestAttachmentCapability,
  createMultipartFilePayload
} from "./support/chat-server-attachment-harness";
import { usePostgresSuite } from "./support/postgres-suite";
import { createTestInstance, getTestJobs } from "./support/test-instance";

describe("Postgres conversation cleanup through a client assembly", () => {
  const db = usePostgresSuite("cleanupassembly");

  // The handler sets the client assemblies produce. The demo client registers no capability, so
  // with execution workspaces on it gets the platform's source file handler alone, which then
  // marks the records itself. Musterbau adds document processing, whose handler removes
  // objects through `deleteConversationObjects` and marks the records for both.
  it.each([
    { assembly: "the platform handler alone", withCapability: false },
    { assembly: "the platform handler and a capability handler", withCapability: true }
  ])("leaves nothing pending after a cleanup through $assembly", async ({ withCapability }) => {
    const clientInstanceId = db.clientInstance(withCapability ? "capability" : "platform");
    const root = await mkdtemp(join(tmpdir(), "vivd-cleanup-assembly-"));
    const capability = createManagedObjectTestAttachmentCapability();
    const app = await createTestInstance({
      config: parseClientInstanceConfig({
        version: 1,
        clientInstance: {
          id: clientInstanceId,
          displayName: "Cleanup assembly",
          environment: "development"
        },
        auth: { development: { enabled: true } },
        infrastructure: {
          models: { local: { provider: "deterministic", model: "local" } },
          ...workspaceInfrastructure(root)
        },
        executionWorkspaces: { enabled: true },
        tools: []
      }),
      env: { DATABASE_URL: db.databaseUrl },
      capabilities: withCapability ? [acceptingOnly(capability.capability, ".note")] : [],
      tools: [],
      seedAssets: false
    });
    try {
      const created = await app.call("conversations.create", {
        payload: { title: "Cleanup through the assembly" }
      });
      expect(created.statusCode).toBe(200);
      const conversationId = asConversationId(text(jsonObject(created.json()).id));
      const uploads = [
        { filename: "source.csv", contentType: "text/csv" },
        ...(withCapability ? [{ filename: "letter.note", contentType: "text/plain" }] : [])
      ];
      for (const upload of uploads) {
        const payload = createMultipartFilePayload({
          fieldName: "file",
          ...upload,
          content: `bytes of ${upload.filename}`
        });
        const uploaded = await app.call("conversations.draft_attachments.upload", {
          params: { conversationId },
          headers: payload.headers,
          payload: payload.payload
        });
        expect(uploaded.statusCode).toBe(200);
      }
      const [files] = await db.sql<Array<{ count: number }>>`
        select count(*)::int as count from managed_files
        where client_instance_id = ${clientInstanceId} and status = 'available'
      `;
      expect(files?.count).toBe(uploads.length);
      // A rendered document with the page image of its completed preview. The platform handler
      // removes both, alone or beside a capability handler, which cannot reach this store.
      const previewKeys = await createCompletedPreview({
        store: app.stores,
        root,
        clientInstanceId,
        conversationId
      });
      expect(await storedKeys(root)).toEqual(expect.arrayContaining(previewKeys));

      const deleted = await app.call("conversations.delete", { params: { conversationId } });
      expect(deleted.statusCode).toBe(200);

      const [deletion] = (
        await app.stores.audit.listAuditEvents({ clientInstanceId, limit: 50 })
      ).filter((event) => event.type === "conversation.deleted");
      expect(deletion).toMatchObject({
        subject: conversationId,
        metadata: expect.objectContaining({ cleanup: "complete", fileCount: uploads.length })
      });
      await expect(
        app.stores.files.listConversationsPendingObjectCleanup({ clientInstanceId, limit: 10 })
      ).resolves.toEqual([]);
      const [left] = await db.sql<Array<{ count: number }>>`
        select count(*)::int as count from managed_files
        where client_instance_id = ${clientInstanceId} and status <> 'deleted'
      `;
      expect(left?.count).toBe(0);
      expect(capability.objects.size).toBe(0);
      const [artifactsLeft] = await db.sql<Array<{ count: number }>>`
        select count(*)::int as count from managed_artifacts
        where client_instance_id = ${clientInstanceId} and status <> 'deleted'
      `;
      expect(artifactsLeft?.count).toBe(0);
      // The object store holds no key of the Conversation any more.
      expect(await storedKeys(root)).toEqual([]);

      // A release before marked the page image deleted and left its bytes and object key. The
      // retention job removes both, and leaves the preview of an active Conversation alone.
      const pageKey = required(previewKeys.find((key) => key.startsWith("artifact-previews/")));
      const runRetentionJob = async () => {
        await app.stores.jobs.enqueue(
          expireConversationsJob,
          {},
          { clientInstanceId, dedupeKey: scheduleDedupeKey(expireConversationsJob.kind) }
        );
        // The tick before queued this one an hour ahead.
        await db.sql`
          update platform_jobs set run_after = now()
          where client_instance_id = ${clientInstanceId} and status = 'queued'
            and kind = ${expireConversationsJob.kind}
        `;
        await getTestJobs(app).runDue();
        const [ticks] = await db.sql<Array<{ count: number }>>`
          select count(*)::int as count from platform_jobs
          where client_instance_id = ${clientInstanceId} and status = 'succeeded'
            and kind = ${expireConversationsJob.kind}
        `;
        return required(ticks).count;
      };
      await createFilesystemObjectStorage(root).put(pageKey, new TextEncoder().encode("rendered"));
      const oldDeletion = new Date("2026-01-02T03:04:05.000Z");
      await db.sql`
        update managed_artifacts set object_key = ${pageKey}, deleted_at = ${oldDeletion}
        where conversation_id = ${conversationId} and kind = 'document.preview_page_image'
      `;
      const active = await app.call("conversations.create", { payload: { title: "Active" } });
      const activeId = asConversationId(text(jsonObject(active.json()).id));
      const activeKeys = await createCompletedPreview({
        store: app.stores,
        root,
        clientInstanceId,
        conversationId: activeId
      });
      expect(await storedKeys(root)).toEqual([pageKey, ...activeKeys].sort());
      expect(await runRetentionJob()).toBe(1);
      expect(await storedKeys(root)).toEqual(activeKeys);
      const pageRows = await db.sql<Array<{ cleared: boolean; deletedAt: Date }>>`
        select object_key = id as cleared, deleted_at as "deletedAt" from managed_artifacts
        where conversation_id = ${conversationId} and kind = 'document.preview_page_image'
      `;
      expect([...pageRows]).toEqual([{ cleared: true, deletedAt: oldDeletion }]);
      // A second run finds nothing more to do.
      expect(await runRetentionJob()).toBe(2);
      const removals = (
        await app.stores.audit.listAuditEvents({ clientInstanceId, limit: 50 })
      ).filter((event) => event.type === "storage.orphaned_files_deleted");
      expect(removals.map((event) => event.metadata)).toEqual([
        { fileCount: 1, objectCount: 1, unclaimedCount: 0 }
      ]);
      await app.call("conversations.delete", { params: { conversationId: activeId } });
      expect(await storedKeys(root)).toEqual([]);

      // With nothing pending the personal workspace of the author can go.
      const [author] = await app.stores.users.listUsers({ clientInstanceId });
      await expect(
        app.stores.workspaces.deletePersonalWorkspaceForUser({
          clientInstanceId,
          userId: required(author).id
        })
      ).resolves.toMatchObject({ kind: "personal" });
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

/** The keys of every object under the root of a local object store. */
async function storedKeys(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

/**
 * A rendered document and the page image of its preview, as the preview worker leaves them:
 * both objects stored, the job completed, the manifest written. Returns the object keys.
 */
async function createCompletedPreview(input: {
  store: PlatformStores;
  root: string;
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
}): Promise<string[]> {
  const scope = { clientInstanceId: input.clientInstanceId };
  const objects = createFilesystemObjectStorage(input.root);
  const keyOf = (prefix: string, name: string) =>
    [prefix, input.clientInstanceId, input.conversationId, name].join("/");
  const bytes = new TextEncoder().encode("rendered");
  const sourceKey = keyOf("execution-workspaces", "report.docx");
  const pageKey = keyOf("artifact-previews", "page-1.png");
  await objects.put(sourceKey, bytes);
  await objects.put(pageKey, bytes);
  const source = await input.store.files.createManagedArtifact({
    ...scope,
    conversationId: input.conversationId,
    kind: "document.docx",
    objectKey: sourceKey,
    filename: "report.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    byteSize: bytes.byteLength,
    checksum: "sha256:report"
  });
  const job = await input.store.files.enqueueArtifactPreviewJob({
    ...scope,
    conversationId: input.conversationId,
    sourceArtifactId: source.id,
    sourceChecksum: source.checksum,
    sourceMimeType: source.mimeType
  });
  await input.store.files.claimArtifactPreviewJob({
    ...scope,
    jobId: job.id,
    leaseOwnerId: "preview-worker",
    leaseToken: "lease",
    leaseMs: 60_000
  });
  const page = await input.store.files.createManagedArtifact({
    ...scope,
    conversationId: input.conversationId,
    kind: "document.preview_page_image",
    objectKey: pageKey,
    filename: "report-page-1.png",
    mimeType: "image/png",
    byteSize: bytes.byteLength,
    checksum: "sha256:page-1",
    metadata: { sourceArtifactId: source.id, previewRole: "page", pageNumber: 1 }
  });
  await input.store.files.completeClaimedArtifactPreviewJob({
    ...scope,
    jobId: job.id,
    leaseToken: "lease",
    format: "png",
    pages: [{ artifactId: page.id, mimeType: "image/png", filename: page.filename, pageNumber: 1 }],
    completedAt: new Date().toISOString()
  });
  return [pageKey, sourceKey].sort();
}

/** The capability with its attachment handler limited to files of one extension. */
function acceptingOnly(capability: ClientInstanceCapability, extension: string) {
  return {
    name: capability.name,
    async create(context: Parameters<ClientInstanceCapability["create"]>[0]) {
      const contribution = await capability.create(context);
      return {
        ...contribution,
        attachments: (contribution.attachments ?? []).map((handler) => ({
          ...handler,
          acceptsFile: (file: { filename: string }) => file.filename.endsWith(extension)
        }))
      };
    }
  } satisfies ClientInstanceCapability;
}
