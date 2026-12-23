import { describe, expect, it, vi } from "vitest";
import { ProjectFileService } from "@work-shape/catalyst-server";
import { asUserId, createPlatformId, type ConversationFollowUp } from "@work-shape/catalyst-core";
import { createConnectionConversationFiles } from "@work-shape/catalyst-client-assembly";
import { required } from "./support/assertions";
import { identityOf } from "./support/connection-operations";
import { followUpFixture as fixture } from "./support/follow-up-fixture";
import { createMultipartFilePayload } from "./support/chat-server-attachment-harness";

// Two members read one shared chat: the author's unsent files are the author's alone.
describe("a draft attachment is its uploader's alone", () => {
  it("lists a draft to its uploader only", async () => {
    const f = await fixture(false, { attachments: true });
    const draft = await f.attachment();
    const list = (as: string) =>
      f.app.call(
        "conversations.draft_attachments.list",
        { params: { conversationId: f.scope.conversationId } },
        as
      );
    expect((await list("author")).json<{ items: unknown[] }>().items).toMatchObject([
      { id: draft.id }
    ]);
    const other = await list("other");
    expect(other.statusCode, other.body).toBe(200);
    expect(other.json<{ items: unknown[] }>().items).toEqual([]);
  });

  it("refuses to remove another person's draft", async () => {
    const f = await fixture(false, { attachments: true });
    const draft = await f.attachment(true);
    const removed = await f.app.call(
      "conversations.draft_attachments.delete",
      { params: { conversationId: f.scope.conversationId, attachmentId: draft.id } },
      "other"
    );
    expect(removed.statusCode, removed.body).toBe(404);
    expect(await f.app.stores.files.listDraftAttachments(f.scope)).toMatchObject([
      { id: draft.id }
    ]);
  });

  it("refuses to retry another person's draft", async () => {
    const f = await fixture(false, { attachments: true });
    const draft = await f.attachment(true);
    const retry = (as: string) =>
      f.app.call(
        "conversations.draft_attachments.retry",
        { params: { conversationId: f.scope.conversationId, attachmentId: draft.id } },
        as
      );
    // The uploader reaches the handler, which retries only a failed one.
    expect((await retry("author")).statusCode).toBe(409);
    expect((await retry("other")).statusCode).toBe(404);
  });

  it("serves a draft's file to its uploader only", async () => {
    const f = await fixture(false, { attachments: true });
    const upload = createMultipartFilePayload({
      fieldName: "file",
      filename: "notes.pdf",
      contentType: "application/pdf",
      content: "%PDF-1.4\n%%EOF\n"
    });
    const uploaded = await f.app.call("conversations.draft_attachments.upload", {
      params: { conversationId: f.scope.conversationId },
      headers: { ...upload.headers, "x-dev-user-id": "author" },
      payload: upload.payload
    });
    expect(uploaded.statusCode, uploaded.body).toBe(200);
    const fileId = uploaded.json<{ attachment: { fileId: string } }>().attachment.fileId;
    const content = (as: string) =>
      f.app.call(
        "conversations.files.get_content",
        { params: { conversationId: f.scope.conversationId, fileId } },
        as
      );
    const own = await content("author");
    expect(own.statusCode, own.body).toBe(200);
    expect((await content("other")).statusCode).toBe(404);
  });

  it("saves a draft's file to the project for its uploader only", async () => {
    const f = await projectChat();
    const { conversationId } = f.params;
    const { fileId } = await f.upload("unsent.txt");
    const save = (as: string) =>
      f.app.call(
        "conversations.project_files.save",
        { params: { conversationId }, payload: { source: { fileId }, path: `${as}/unsent.txt` } },
        as
      );
    const own = await save("author");
    expect(own.statusCode, own.body).toBe(200);
    expect((await save("other")).statusCode).toBe(404);
    expect(await f.paths()).toEqual(["author/unsent.txt"]);
  });

  it("opens a draft's file for a Connection or a Knowledge Base to its uploader only", async () => {
    const f = await fixture(false, { attachments: true });
    const draft = await f.attachment(true);
    const files = createConnectionConversationFiles({
      clientInstanceId: f.scope.clientInstanceId,
      stores: f.app.stores,
      attachments: {
        readConversationFile: () => Promise.reject(new Error("Only the check is under test"))
      }
    });
    const open = async (id: string) =>
      files.open(
        identityOf(
          required(
            await f.app.stores.users.getUser({
              clientInstanceId: f.scope.clientInstanceId,
              userId: asUserId(id)
            })
          )
        ),
        {
          conversationId: f.scope.conversationId,
          agentRunId: "agentrun_chat",
          fileId: draft.fileId
        }
      );
    expect(await open(f.author.id)).toMatchObject({ name: draft.filename });
    expect(await open(f.other.id)).toBeUndefined();
  });

  it("sends only the sender's own drafts with their message", async () => {
    const f = await fixture(false, { attachments: true });
    await f.complete();
    const draft = await f.attachment(true);
    const sent = await f.app.call(
      "conversations.runs.start",
      {
        params: { conversationId: f.scope.conversationId },
        payload: { idempotencyKey: createPlatformId("send"), message: { text: "Mine only" } }
      },
      "other"
    );
    expect(sent.statusCode, sent.body).toBe(200);
    expect(await f.app.stores.files.listDraftAttachments(f.scope)).toMatchObject([
      { id: draft.id }
    ]);
  });

  it("queues only the author's own drafts with a follow-up", async () => {
    const f = await fixture(false, { attachments: true });
    const draft = await f.attachment();
    const queued: ConversationFollowUp = await f.queue("Mine only", "other");
    expect(
      await f.app.stores.followUps.listAttachments({ ...f.scope, followUpId: queued.id })
    ).toEqual([]);
    expect(await f.app.stores.files.listDraftAttachments(f.scope)).toMatchObject([
      { id: draft.id }
    ]);
  });
});

async function projectChat() {
  const f = await fixture(false, { attachments: true, projects: true });
  const projectId = required(f.projectId);
  const params = { conversationId: f.scope.conversationId };
  const upload = async (filename: string, content = "draft") => {
    const body = createMultipartFilePayload({
      fieldName: "file",
      filename,
      contentType: "text/plain",
      content
    });
    const result = await f.app.call("conversations.draft_attachments.upload", {
      params,
      headers: { ...body.headers, "x-dev-user-id": "author" },
      payload: body.payload
    });
    expect(result.statusCode, result.body).toBe(200);
    return result.json<{ attachment: { id: string; fileId: string } }>().attachment;
  };
  const paths = async () => {
    const result = await f.app.call("projects.files.list", { params: { projectId } }, "other");
    expect(result.statusCode, result.body).toBe(200);
    return result
      .json<{ items: { path: string }[] }>()
      .items.map((item) => item.path)
      .sort();
  };
  const send = () =>
    f.app.call(
      "conversations.runs.start",
      {
        params,
        payload: { idempotencyKey: createPlatformId("send"), message: { text: "Send" } }
      },
      "author"
    );
  return { ...f, params, projectId, upload, paths, send };
}

describe("device uploads in a shared project chat", () => {
  it("leaves nothing in the project when the sender removes a draft", async () => {
    const f = await projectChat();
    const draft = await f.upload("removed.txt");
    const result = await f.app.call(
      "conversations.draft_attachments.delete",
      {
        params: { ...f.params, attachmentId: draft.id }
      },
      "author"
    );
    expect(result.statusCode, result.body).toBe(200);
    expect(await f.paths()).toEqual([]);
  });

  it("keeps a draft private when an active run refuses the send", async () => {
    const f = await projectChat();
    await f.upload("refused.txt");
    const result = await f.send();
    expect(result.statusCode, result.body).toBe(409);
    expect(await f.paths()).toEqual([]);
  });

  it("lands the device file at the root on acceptance, preserving a taken name", async () => {
    const f = await projectChat();
    await f.complete();
    const draft = await f.upload("notes.txt", "original");
    const saved = await f.app.call(
      "conversations.project_files.save",
      {
        params: f.params,
        payload: { source: { fileId: draft.fileId }, path: "notes.txt" }
      },
      "author"
    );
    expect(saved.statusCode, saved.body).toBe(200);
    await f.upload("notes.txt", "different");
    expect(await f.paths()).toEqual(["notes.txt"]);
    const result = await f.send();
    expect(result.statusCode, result.body).toBe(200);
    expect(await f.paths()).toEqual(["notes (2).txt", "notes.txt"]);
    const copy = await f.app.call(
      "projects.files.get_content",
      {
        params: { projectId: f.projectId },
        query: { path: "notes (2).txt" }
      },
      "other"
    );
    expect(copy.body).toBe("different");
  });

  it("keeps the accepted message and tries the other upload when one copy fails", async () => {
    const f = await projectChat();
    await f.complete();
    await f.upload("one.txt");
    await f.upload("two.txt");
    const land = vi
      .spyOn(ProjectFileService.prototype, "landUpload")
      .mockRejectedValueOnce(new Error("Storage unavailable"));
    try {
      const result = await f.send();
      expect(result.statusCode, result.body).toBe(200);
      expect(land).toHaveBeenCalledTimes(2);
      expect(await f.paths()).toHaveLength(1);
    } finally {
      land.mockRestore();
    }
  });

  it("never copies a file added from a subfolder back to the root", async () => {
    const f = await projectChat();
    await f.complete();
    const path = "folder/kept.txt";
    const body = createMultipartFilePayload({
      fieldName: "file",
      filename: "kept.txt",
      contentType: "text/plain",
      content: "same"
    });
    const saved = await f.app.call("projects.files.upload", {
      params: { projectId: f.projectId },
      query: { path },
      headers: { ...body.headers, "x-dev-user-id": "author" },
      payload: body.payload
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const added = await f.app.call(
      "conversations.draft_attachments.add_from_project",
      {
        params: f.params,
        payload: { projectId: f.projectId, path }
      },
      "author"
    );
    expect(added.statusCode, added.body).toBe(200);
    // Identical bytes deliberately uploaded under a different name still belong at the root.
    await f.upload("device.txt", "same");
    expect(await f.paths()).toEqual([path]);
    const result = await f.send();
    expect(result.statusCode, result.body).toBe(200);
    expect(await f.paths()).toEqual(["device.txt", path]);
  });

  it("lands only the dispatched follow-ups, including the first of a grouped turn", async () => {
    const f = await projectChat();
    await f.upload("withdrawn.txt");
    const removed = await f.queue("Withdraw");
    const result = await f.app.call(
      "conversations.follow_ups.withdraw",
      {
        params: { ...f.params, followUpId: removed.id },
        payload: {}
      },
      "author"
    );
    expect(result.statusCode, result.body).toBe(200);
    await f.upload("one.txt");
    await f.queue("First queued");
    await f.upload("two.txt");
    await f.queue("Second queued");
    await f.upload("unsent.txt");
    expect(await f.paths()).toEqual([]);
    await f.complete();
    await f.dispatch();
    expect(await f.paths()).toEqual(["one.txt", "two.txt"]);
  });
});

/**
 * The document capability finds an earlier attachment of the same bytes in the chat, and brings
 * back a removed draft, before it stores a new one. The platform handler never does: this
 * mimics it, so the routes meet the attachments a person meets with that capability.
 */
function withChecksumDedup(f: Awaited<ReturnType<typeof projectChat>>) {
  const files = f.app.stores.files;
  const create = files.createConversationAttachment.bind(files);
  return vi.spyOn(files, "createConversationAttachment").mockImplementation(async (input) => {
    const existing = await files.findConversationAttachmentByChecksum({
      clientInstanceId: input.clientInstanceId,
      conversationId: input.conversationId,
      checksum: input.checksum
    });
    if (existing?.messageId !== undefined || (existing && existing.status !== "deleted")) {
      return required(existing);
    }
    if (existing) {
      return files.reactivateDraftAttachment({
        clientInstanceId: input.clientInstanceId,
        conversationId: input.conversationId,
        attachmentId: existing.id,
        status: "ready"
      });
    }
    return create(input);
  });
}

describe("device uploads in a project chat that deduplicates by content", () => {
  it("lands bytes already sent in the chat again when the folder lost them", async () => {
    const f = await projectChat();
    const dedup = withChecksumDedup(f);
    try {
      await f.complete();
      const first = await f.upload("plan.txt", "same bytes");
      const sent = await f.send();
      expect(sent.statusCode, sent.body).toBe(200);
      await f.complete(sent.json<{ runId: string }>().runId, 1);
      expect(await f.paths()).toEqual(["plan.txt"]);
      const deleted = await f.app.call(
        "projects.files.delete",
        { params: { projectId: f.projectId }, payload: { path: "plan.txt" } },
        "author"
      );
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect(await f.paths()).toEqual([]);
      const again = await f.upload("plan.txt", "same bytes");
      expect(again.id).toBe(first.id);
      expect(await f.paths()).toEqual(["plan.txt"]);
    } finally {
      dedup.mockRestore();
    }
  });

  it("copies nothing to the root when a removed device draft comes back from a subfolder", async () => {
    const f = await projectChat();
    const dedup = withChecksumDedup(f);
    try {
      await f.complete();
      const draft = await f.upload("kept.txt", "same");
      const removed = await f.app.call(
        "conversations.draft_attachments.delete",
        { params: { ...f.params, attachmentId: draft.id } },
        "author"
      );
      expect(removed.statusCode, removed.body).toBe(200);
      const body = createMultipartFilePayload({
        fieldName: "file",
        filename: "kept.txt",
        contentType: "text/plain",
        content: "same"
      });
      const saved = await f.app.call("projects.files.upload", {
        params: { projectId: f.projectId },
        query: { path: "folder/kept.txt" },
        headers: { ...body.headers, "x-dev-user-id": "author" },
        payload: body.payload
      });
      expect(saved.statusCode, saved.body).toBe(200);
      const added = await f.app.call(
        "conversations.draft_attachments.add_from_project",
        { params: f.params, payload: { projectId: f.projectId, path: "folder/kept.txt" } },
        "author"
      );
      expect(added.statusCode, added.body).toBe(200);
      expect(added.json<{ attachment: { id: string } }>().attachment.id).toBe(draft.id);
      const result = await f.send();
      expect(result.statusCode, result.body).toBe(200);
      expect(await f.paths()).toEqual(["folder/kept.txt"]);
    } finally {
      dedup.mockRestore();
    }
  });

  it("lands a removed device draft attached again from the device", async () => {
    const f = await projectChat();
    const dedup = withChecksumDedup(f);
    try {
      await f.complete();
      const draft = await f.upload("again.txt", "same");
      const removed = await f.app.call(
        "conversations.draft_attachments.delete",
        { params: { ...f.params, attachmentId: draft.id } },
        "author"
      );
      expect(removed.statusCode, removed.body).toBe(200);
      expect((await f.upload("again.txt", "same")).id).toBe(draft.id);
      const result = await f.send();
      expect(result.statusCode, result.body).toBe(200);
      expect(await f.paths()).toEqual(["again.txt"]);
    } finally {
      dedup.mockRestore();
    }
  });
});
