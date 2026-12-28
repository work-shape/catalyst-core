import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { ConversationRetentionWorkflow } from "@work-shape/catalyst-server";
import { createConversationCleanupFixture } from "./support/conversation-cleanup-fixture";
import { testRequest } from "./support/operations";
import { migrationsUntil } from "./support/migrations-until";
import { usePostgresSuite } from "./support/postgres-suite";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("Postgres conversation cleanup after the claim", () => {
  const db = usePostgresSuite("cleanup");

  it("touches no object of a draft that stops being abandoned before the claim", async () => {
    const fixture = await createConversationCleanupFixture(db, "claim_refused");
    const author = await fixture.createUser("author");
    const draft = await fixture.createConversation(author, "draft", { withMessage: false });
    const data = await fixture.createData(draft);
    await db.store.files.deleteDraftAttachment({
      ...fixture.scope,
      conversationId: draft.id,
      attachmentId: data.attachment.id,
      deletedAt: new Date().toISOString()
    });
    await db.sql`
      update conversations set updated_at = ${new Date(Date.now() - 3 * DAY_MS)}
      where id = ${draft.id}
    `;

    // The first message arrives after the job has listed the draft and before it claims it.
    const listExpiredConversations = db.store.conversations.listExpiredConversations.bind(
      db.store.conversations
    );
    const listed: string[] = [];
    db.store.conversations.listExpiredConversations = async (input) => {
      const conversations = await listExpiredConversations(input);
      listed.push(...conversations.map((conversation) => conversation.id));
      await db.store.conversations.appendMessage({
        ...fixture.scope,
        conversationId: draft.id,
        role: "user",
        text: "First message"
      });
      return conversations;
    };
    try {
      await expect(
        new ConversationRetentionWorkflow(fixture.options).expireDueConversations()
      ).resolves.toEqual({ expiredCount: 0, failedCount: 0, cleanupPendingCount: 0 });
    } finally {
      db.store.conversations.listExpiredConversations = listExpiredConversations;
    }

    expect(listed).toEqual([draft.id]);
    expect(fixture.byteStore.deleteAttempts).toEqual([]);
    await expect(fixture.statusOf(draft)).resolves.toBe("active");
    await fixture.expectDataLeft(draft, data);
    await expect(
      db.store.conversations.listMessages({ ...fixture.scope, conversationId: draft.id })
    ).resolves.toEqual([expect.objectContaining({ text: "First message" })]);
    await expect(
      db.store.files.reactivateDraftAttachment({
        ...fixture.scope,
        conversationId: draft.id,
        attachmentId: data.attachment.id,
        status: "ready"
      })
    ).resolves.toMatchObject({ status: "ready" });
    await expect(db.store.audit.listAuditEvents({ ...fixture.scope, limit: 100 })).resolves.toEqual(
      []
    );
  });

  it("leaves the conversation expired when cleanup fails and finishes it in a later run", async () => {
    const fixture = await createConversationCleanupFixture(db, "cleanup_retry");
    const author = await fixture.createUser("author");
    const conversation = await fixture.createConversation(author, "due", {
      retainedUntil: "2024-01-01T00:00:00.000Z"
    });
    const data = await fixture.createData(conversation);
    const workflow = new ConversationRetentionWorkflow(fixture.options);

    fixture.byteStore.failDeletes = true;
    await expect(workflow.expireDueConversations()).resolves.toEqual({
      expiredCount: 1,
      failedCount: 0,
      cleanupPendingCount: 1
    });

    await expect(fixture.statusOf(conversation)).resolves.toBe("retention_expired");
    await expect(
      db.store.conversations.listMessages({ ...fixture.scope, conversationId: conversation.id })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await fixture.expectDataLeft(conversation, data);
    await expect(fixture.pending()).resolves.toEqual([conversation.id]);
    await expect(
      fixture.auditEvents("conversation.retention_expired", conversation)
    ).resolves.toEqual([
      expect.objectContaining({
        status: "success",
        metadata: {
          retainedUntil: conversation.retainedUntil,
          expiredAt: expect.any(String),
          reason: "retention_due",
          cleanup: "pending"
        }
      })
    ]);
    const failures = await fixture.auditEvents("conversation.cleanup_failed", conversation);
    expect(failures).toEqual([
      expect.objectContaining({
        status: "failed",
        metadata: { errorCode: "INTERNAL", errorCategory: "conversation_cleanup" }
      })
    ]);
    expect(JSON.stringify(failures)).not.toContain(data.file.objectKey);
    await expect(
      fixture.auditEvents("conversation.retention_expiration_failed", conversation)
    ).resolves.toEqual([]);

    // A run while the object db.store is still failing reports the cleanup as pending.
    await expect(fixture.runRetentionJob()).resolves.toEqual([
      "Conversation data cleanup is pending"
    ]);
    await fixture.expectDataLeft(conversation, data);
    await expect(fixture.pending()).resolves.toEqual([conversation.id]);
    await expect(
      fixture.auditEvents("conversation.cleanup_failed", conversation)
    ).resolves.toHaveLength(2);

    fixture.byteStore.failDeletes = false;
    await expect(fixture.runRetentionJob()).resolves.toEqual([]);
    expect(await rowsOfConversation(conversation.id)).not.toMatch(NAMES);
    await fixture.expectDataRemoved(conversation, data);
    await expect(fixture.pending()).resolves.toEqual([]);
    await expect(
      fixture.auditEvents("conversation.cleanup_completed", conversation)
    ).resolves.toEqual([
      expect.objectContaining({
        status: "success",
        metadata: expect.objectContaining({ fileCount: 1, artifactCount: 1 })
      })
    ]);
    await expect(fixture.statusOf(conversation)).resolves.toBe("retention_expired");
    await expect(
      fixture.auditEvents("conversation.retention_expired", conversation)
    ).resolves.toHaveLength(1);

    await expect(workflow.cleanUpPendingConversations()).resolves.toEqual({
      completedCount: 0,
      cleanupPendingCount: 0
    });
  });

  it("keeps a conversation its user deleted that way when cleanup fails and finishes it later", async () => {
    const fixture = await createConversationCleanupFixture(db, "conversation_deletion");
    const author = await fixture.createUser("author");
    const conversation = await fixture.createConversation(author, "deleted by its user");
    const data = await fixture.createData(conversation);
    const api = await fixture.api();

    fixture.byteStore.failDeletes = true;
    const deletion = await api.call(
      "conversations.delete",
      { params: { conversationId: conversation.id } },
      author.id
    );
    expect(deletion.statusCode).toBe(200);

    await expect(fixture.statusOf(conversation)).resolves.toBe("deleted");
    await fixture.expectDataLeft(conversation, data);
    await expect(fixture.pending()).resolves.toEqual([conversation.id]);
    await expect(fixture.auditEvents("conversation.deleted", conversation)).resolves.toEqual([
      expect.objectContaining({ status: "success", metadata: { cleanup: "pending" } })
    ]);
    await expect(
      fixture.auditEvents("conversation.cleanup_failed", conversation)
    ).resolves.toHaveLength(1);

    fixture.byteStore.failDeletes = false;
    await expect(fixture.runRetentionJob()).resolves.toEqual([]);
    await fixture.expectDataRemoved(conversation, data);
    await expect(fixture.pending()).resolves.toEqual([]);
    await expect(
      fixture.auditEvents("conversation.cleanup_completed", conversation)
    ).resolves.toHaveLength(1);
    await expect(fixture.statusOf(conversation)).resolves.toBe("deleted");
  });

  it("serves no file, artifact or preview of an expired conversation that is not cleaned yet", async () => {
    const fixture = await createConversationCleanupFixture(db, "reads_refused");
    const author = await fixture.createUser("author");
    const conversation = await fixture.createConversation(author, "due", {
      retainedUntil: "2024-01-01T00:00:00.000Z"
    });
    const data = await fixture.createData(conversation);
    const api = await fixture.api();
    const conversationId = conversation.id;
    const fileContent = { params: { conversationId, fileId: data.file.id } };
    const artifact = { params: { conversationId, artifactId: data.artifact.id } };
    const attachment = { params: { conversationId, attachmentId: data.attachment.id } };

    const before = await api.call("conversations.artifacts.get_preview", artifact, author.id);
    expect(before.statusCode).toBe(200);

    fixture.byteStore.failDeletes = true;
    await expect(
      new ConversationRetentionWorkflow(fixture.options).expireDueConversations()
    ).resolves.toMatchObject({ expiredCount: 1, cleanupPendingCount: 1 });
    await fixture.expectDataLeft(conversation, data);

    const reads = [
      testRequest("conversations.files.get_content", fileContent),
      testRequest("conversations.files.get_content", {
        ...fileContent,
        query: { download: "true" }
      }),
      testRequest("conversations.artifacts.get_content", artifact),
      testRequest("conversations.artifacts.get_content", {
        ...artifact,
        query: { inline: "true" }
      }),
      testRequest("conversations.artifacts.get_preview", artifact),
      testRequest("conversations.attachments.get_preview", attachment)
    ];
    for (const read of reads) {
      const response = await api.call(read.operation, read.input, author.id);
      expect({ read, status: response.statusCode, body: response.json() }).toEqual({
        read,
        status: 404,
        body: { error: expect.objectContaining({ code: "NOT_FOUND" }) }
      });
    }
  });

  const NAMES = /secret title|retention(-preview)?\.txt/u;
  /** Every stored row of a Conversation and its files, as text. */
  const rowsOfConversation = async (conversationId: string) => {
    const rows = await db.sql<Array<{ row: string }>>`
      select c::text as row from conversations c where c.id = ${conversationId}
      union all
      select a::text from conversation_attachments a where a.conversation_id = ${conversationId}
      union all
      select m::text from managed_artifacts m where m.conversation_id = ${conversationId}
      union all
      select f::text from managed_files f where f.id in (
        select file_id from conversation_attachments where conversation_id = ${conversationId}
      )
    `;
    return rows.map(({ row }) => row).join("\n");
  };

  it("keeps no title and no file name of a deleted conversation, and those of another", async () => {
    const fixture = await createConversationCleanupFixture(db, "names_gone");
    const author = await fixture.createUser("author");
    const conversation = await fixture.createConversation(author, "secret title");
    const data = await fixture.createData(conversation);
    // A second file whose attachment the person had removed before.
    const removed = await fixture.createData(conversation);
    await db.store.files.deleteDraftAttachment({
      ...fixture.scope,
      conversationId: conversation.id,
      attachmentId: removed.attachment.id,
      deletedAt: new Date().toISOString()
    });
    await db.store.files.updateConversationAttachment({
      ...fixture.scope,
      attachmentId: data.attachment.id,
      processingMetadata: { source: "retention.txt" },
      warnings: [{ code: "no_text", message: "retention.txt has no text" }],
      error: { code: "unreadable", message: "retention.txt is broken" }
    });
    // A file another conversation still shows is that one's too.
    const other = await fixture.createConversation(author, "secret title");
    const shared = await fixture.createData(conversation);
    await db.store.files.createConversationAttachment({
      ...fixture.scope,
      conversationId: other.id,
      fileId: shared.file.id,
      filename: shared.file.filename,
      byteSize: shared.file.byteSize,
      checksum: shared.file.checksum,
      status: "ready"
    });
    expect(await rowsOfConversation(conversation.id)).toMatch(NAMES);

    const deleted = testRequest("conversations.delete", {
      params: { conversationId: conversation.id }
    });
    const api = await fixture.api();
    const response = await api.call(deleted.operation, deleted.input, author.id);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain("secret title");

    await expect(fixture.statusOf(conversation)).resolves.toBe("deleted");
    const [sharedRow] = await db.sql<Array<{ filename: string; status: string }>>`
      select filename, status from managed_files where id = ${shared.file.id}`;
    expect(sharedRow).toEqual({ filename: "retention.txt", status: "available" });
    const left = (await rowsOfConversation(conversation.id))
      .split("\n")
      .filter((row) => !row.startsWith(`(${shared.file.id},`))
      .join("\n");
    expect(left).toContain(data.attachment.id);
    expect(left).toContain("unreadable");
    expect(left).not.toMatch(NAMES);
    expect(await rowsOfConversation(other.id)).toMatch(NAMES);
  });

  it("clears the names of conversations deleted before by migration, and no others", async () => {
    const fixture = await createConversationCleanupFixture(db, "names_migrated");
    const author = await fixture.createUser("author");
    const conversation = await fixture.createConversation(author, "gone");
    const data = await fixture.createData(conversation);
    const active = await fixture.createConversation(author, "secret title");
    await fixture.createData(active);
    const kept = await rowsOfConversation(active.id);
    await db.store.conversations.deleteConversation({
      ...fixture.scope,
      conversationId: conversation.id,
      deletedAt: new Date().toISOString()
    });
    await expect(fixture.runRetentionJob()).resolves.toEqual([]);
    // As a release before left them.
    await db.sql`update conversations set title = 'secret title' where id = ${conversation.id}`;
    await db.sql`
      update conversation_attachments
      set filename = 'retention.txt', error = '{"code":"unreadable","message":"retention.txt"}'
      where id = ${data.attachment.id}`;
    await db.sql`
      update managed_artifacts
      set filename = 'retention-preview.txt', object_key = 'artifacts/retention-preview.txt'
      where id = ${data.artifact.id}`;
    await db.sql`
      update managed_files set filename = 'retention.txt', object_key = 'files/retention.txt'
      where id = ${data.file.id}`;

    const { directory, tag, remove } = migrationsUntil({
      name: "deleted_chat_names",
      including: true
    });
    const migration = await readFile(`${directory}/${tag}.sql`, "utf8").finally(remove);
    await db.sql.begin(async (tx) => {
      for (const statement of migration.split("--> statement-breakpoint"))
        await tx.unsafe(statement);
    });

    const left = await rowsOfConversation(conversation.id);
    expect(left).toContain("unreadable");
    expect(left).not.toMatch(NAMES);
    expect(await rowsOfConversation(active.id)).toBe(kept);
  });
});
