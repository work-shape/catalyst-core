import { describe, expect, it } from "vitest";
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
    const f = await fixture(false, { attachments: true, projects: true });
    const project = await f.app.call(
      "projects.create",
      { payload: { collaborationWorkspaceId: f.workspace.id, title: "Shared" } },
      "author"
    );
    expect(project.statusCode, project.body).toBe(200);
    const chat = await f.app.call(
      "conversations.create",
      {
        payload: {
          title: "Project chat",
          collaborationWorkspaceId: f.workspace.id,
          projectId: project.json<{ id: string }>().id
        }
      },
      "author"
    );
    const conversationId = chat.json<{ id: string }>().id;
    const upload = createMultipartFilePayload({
      fieldName: "file",
      filename: "unsent.txt",
      contentType: "text/plain",
      content: "not sent yet\n"
    });
    const uploaded = await f.app.call("conversations.draft_attachments.upload", {
      params: { conversationId },
      headers: { ...upload.headers, "x-dev-user-id": "author" },
      payload: upload.payload
    });
    expect(uploaded.statusCode, uploaded.body).toBe(200);
    const fileId = uploaded.json<{ attachment: { fileId: string } }>().attachment.fileId;
    const save = (as: string) =>
      f.app.call(
        "conversations.project_files.save",
        { params: { conversationId }, payload: { source: { fileId }, path: `${as}/unsent.txt` } },
        as
      );
    const own = await save("author");
    expect(own.statusCode, own.body).toBe(200);
    expect((await save("other")).statusCode).toBe(404);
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
