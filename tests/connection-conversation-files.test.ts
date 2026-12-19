import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppError,
  CONNECTION_CONVERSATION_FILE_MAX_BYTES,
  asConversationId,
  asManagedFileId,
  asUserId,
  connectionCallReasonOf,
  createPlatformId,
  isAuthenticatedServicePrincipal,
  type AuthenticatedIdentity,
  type ConnectionConversationAttachments,
  type ConnectorOperationDescriptor,
  type WorkflowRunPrincipal
} from "@work-shape/catalyst-core";
import {
  createConnectionConversationAttachments,
  createConnectionConversationFiles,
  createExecutionWorkspaceSourceAttachmentHandler
} from "@work-shape/catalyst-client-assembly";
import { createUploadFileContent } from "@work-shape/catalyst-capability-sdk";
import { createFilesystemObjectStorage } from "@work-shape/catalyst-object-storage";
import { required } from "./support/assertions";
import { clientInstanceId, setupAccessInstance } from "./support/access-instance";
import {
  agentOrigin,
  fixtureOn,
  identityOf,
  operationOf,
  type ConnectionOperationsFixture
} from "./support/connection-operations";
import { asMember, useKnowledgeFiles } from "./support/knowledge-files";
import { encode } from "./support/workspace-tools-harness";

// An operation that `producesConversationFiles` saves files into the calling conversation's own
// files, as if the person had attached them. The type is handed a saver; the bytes never enter
// the result, the run or the audit.

const saving: ConnectorOperationDescriptor = {
  name: "save_files",
  description: "Saves files of the outside system into the conversation.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  proposedEffect: "reading",
  producesConversationFiles: true
};
const OPERATION = "connection.crm.save_files";
const CONTENT = "the file's bytes";

async function setup() {
  const t = await fixtureOn(setupAccessInstance, { catalog: [saving] });
  const assetId = await t.seed("crm", { operations: [operationOf("save_files")] });
  await t.grant(t.kai.id, "connection.use", { assetId });
  t.state.agentTools.set("assistant", [OPERATION]);
  t.setBehaviour(async (_operation, _input, context) => {
    const saved = await context.conversationFiles?.save({
      name: "../inbox/\u0007Offer\u0000.pdf",
      mediaType: "application/pdf",
      bytes: encode(CONTENT)
    });
    return { fileId: saved?.fileId ?? null };
  });
  return t;
}

function withPort(
  t: ConnectionOperationsFixture,
  port: ConnectionConversationAttachments | undefined
) {
  if (port) t.sourceDeps.conversationAttachments = port;
  else delete t.sourceDeps.conversationAttachments;
}

const call = (t: ConnectionOperationsFixture, origin = agentOrigin(OPERATION)) =>
  t.invoke(t.kai, OPERATION, {}, { origin });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a file a Connection operation saves into the conversation", () => {
  it("is saved through the port under a clean name, and the run holds only its id", async () => {
    const t = await setup();
    const save = vi.fn<ConnectionConversationAttachments["save"]>((_actor, _ref, file) =>
      Promise.resolve({
        fileId: "file_saved",
        name: file.name,
        byteSize: file.bytes.byteLength,
        status: "queued"
      })
    );
    withPort(t, { save });

    const outcome = await call(t);

    expect(outcome.result).toMatchObject({ status: "done", output: { fileId: "file_saved" } });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ id: t.kai.id }),
      { conversationId: "conv_test", agentRunId: "agentrun_test", operation: OPERATION },
      { name: "Offer.pdf", mediaType: "application/pdf", bytes: encode(CONTENT) }
    );
    expect(JSON.stringify(await t.runs())).not.toContain(CONTENT);
  });

  it("is refused before the type runs outside an agent's conversation or without a port", async () => {
    const t = await setup();
    const save = vi.fn<ConnectionConversationAttachments["save"]>();
    withPort(t, { save });
    expect((await t.failure(call(t, { kind: "cli" }))).reason).toBe("output_file_unavailable");
    withPort(t, undefined);
    expect((await t.failure(call(t))).reason).toBe("output_file_unavailable");
    expect(t.executed).toEqual([]);
    expect(t.sequence).not.toContain("check egress");
    expect(save).not.toHaveBeenCalled();
  });

  it("is refused over 25 MiB before the port sees it", async () => {
    const t = await setup();
    const save = vi.fn<ConnectionConversationAttachments["save"]>();
    withPort(t, { save });
    t.setBehaviour(async (_operation, _input, context) => {
      await context.conversationFiles?.save({
        name: "big.pdf",
        bytes: new Uint8Array(CONNECTION_CONVERSATION_FILE_MAX_BYTES + 1)
      });
      return {};
    });
    expect((await t.failure(call(t))).reason).toBe("output_file_too_large");
    expect(save).not.toHaveBeenCalled();
  });
});

describe("where a conversation file a Connection saved lands", () => {
  const { instanceWithFiles, conversationWithFile } = useKnowledgeFiles();
  const file = { filename: "scan.txt", contentType: "text/plain", content: "scan" };

  async function world() {
    const { instance } = await instanceWithFiles();
    const own = await conversationWithFile(instance, file, asMember);
    const other = await conversationWithFile(instance, file);
    const conversationId = asConversationId(own.conversationId);
    const root = required(
      await instance.stores.conversations.getConversation(clientInstanceId, conversationId)
    );
    const owner = identityOf(
      required(
        await instance.stores.users.getUser({
          clientInstanceId,
          userId: asUserId(required(root.createdByUserId))
        })
      )
    );
    const message = await instance.stores.conversations.appendMessage({
      clientInstanceId,
      conversationId,
      role: "user",
      text: "Save the mail's files"
    });
    const run = await instance.stores.agentRuns.createAgentRun({
      id: createPlatformId<"AgentRunId">("run"),
      clientInstanceId,
      conversationId,
      ownerUserId: owner.id,
      inputMessageId: message.id,
      agentName: "assistant",
      status: "running",
      correlationId: "corr_conversation_files"
    });
    const objects = await mkdtemp(join(tmpdir(), "conversation-files-"));
    const handler = createExecutionWorkspaceSourceAttachmentHandler({
      clientInstanceId,
      files: instance.stores.files,
      objectStore: createFilesystemObjectStorage(objects),
      markDeletedOnDelete: true
    });
    const port = createConnectionConversationAttachments({
      clientInstanceId,
      stores: instance.stores,
      attachments: handler,
      keepUnsupported: (kept) => handler.keepUnsupportedFile(kept)
    });
    return { instance, own, other, conversationId, owner, message, run, handler, port, objects };
  }

  it("is a file of the root chat on the message that started the run, from a subagent's thread too", async () => {
    const w = await world();
    try {
      const saved = await w.port.save(
        w.owner,
        { conversationId: w.conversationId, agentRunId: w.run.id, operation: OPERATION },
        { name: "notes.txt", mediaType: "text/plain", bytes: encode("notes") }
      );
      expect(saved).toMatchObject({ name: "notes.txt", byteSize: 5, status: "ready" });

      const child = await w.instance.stores.childAgentRuns.startSubagentRun({
        clientInstanceId,
        parentRunId: w.run.id,
        parentOperationRunId: createPlatformId<"OperationRunId">("oprun"),
        agentName: "assistant",
        description: "reads the mail",
        task: "save the attachment",
        correlationId: "corr_child"
      });
      if (child.status !== "started") throw new Error("The subagent was not started");
      const fromThread = await w.port.save(
        w.owner,
        { conversationId: child.threadId, agentRunId: child.run.id, operation: OPERATION },
        { name: "plan.md", mediaType: "text/markdown", bytes: encode("# plan") }
      );

      const sent = await w.instance.stores.files.listSentConversationAttachments({
        clientInstanceId,
        conversationId: w.conversationId
      });
      for (const fileId of [saved.fileId, fromThread.fileId]) {
        expect(sent.find((attachment) => attachment.fileId === fileId)).toMatchObject({
          conversationId: w.conversationId,
          messageId: w.message.id
        });
        // `read_document` and `view_document_page` find it as a ready file of the chat.
        await expect(
          w.instance.stores.files.findReadyConversationAttachmentByFile({
            clientInstanceId,
            conversationId: w.conversationId,
            fileId: asManagedFileId(fileId)
          })
        ).resolves.toMatchObject({ fileId });
      }
      // Nothing waits in the person's composer.
      const drafts = await w.handler.listDraftAttachments(w.conversationId);
      expect(drafts.map((draft) => draft.fileId)).not.toContain(saved.fileId);
    } finally {
      await rm(w.objects, { recursive: true, force: true });
    }
  });

  it("keeps a type the chat does not read as unsupported, which a Connection can still take", async () => {
    const w = await world();
    try {
      const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
      const saved = await w.port.save(
        w.owner,
        { conversationId: w.conversationId, agentRunId: w.run.id, operation: OPERATION },
        { name: "archive.zip", mediaType: "application/zip", bytes }
      );
      expect(saved).toMatchObject({ name: "archive.zip", status: "unsupported" });
      await expect(
        w.instance.stores.files.findReadyConversationAttachmentByFile({
          clientInstanceId,
          conversationId: w.conversationId,
          fileId: asManagedFileId(saved.fileId)
        })
      ).resolves.toBeUndefined();
      const files = createConnectionConversationFiles({
        clientInstanceId,
        stores: w.instance.stores,
        attachments: w.handler
      });
      const opened = await files.open(w.owner, {
        conversationId: w.conversationId,
        agentRunId: w.run.id,
        fileId: saved.fileId
      });
      expect(await opened?.read()).toEqual(bytes);
    } finally {
      await rm(w.objects, { recursive: true, force: true });
    }
  });

  it("in a Workflow agent step's thread is a file of that thread, which the step hands on, for the run's own actor only", async () => {
    // `getConversation` reads no step's thread: the step is known by the run of its call. A
    // test run's step calls as the person testing, a published Workflow's as its principal.
    const w = await world();
    const owner = w.owner;
    if (isAuthenticatedServicePrincipal(owner)) throw new Error("A chat's owner is a person");
    try {
      const principal: WorkflowRunPrincipal = {
        kind: "service",
        id: createPlatformId<"ServicePrincipalId">("svc"),
        displayLabel: "A Workflow run",
        permissionRefs: [],
        permissions: [],
        clientInstanceId,
        authSource: "workflow_run",
        scopes: ["*"],
        workflowRunId: createPlatformId<"WorkflowRunId">("wfr")
      };
      const stepRun = (tester?: typeof owner) =>
        w.instance.stores.childAgentRuns.startWorkflowAgentRun({
          clientInstanceId,
          runId: principal.workflowRunId,
          stepRunId: `wfsr_${globalThis.crypto.randomUUID()}`,
          agentName: "assistant",
          principal,
          ...(tester ? { tester } : {}),
          task: "File the mail's attachment",
          title: "File",
          correlationId: "corr_step_thread",
          retainedUntil: "2026-07-29T00:00:00.000Z"
        });
      const tested = await stepRun(owner);
      const live = await stepRun();
      const save = (actor: AuthenticatedIdentity, run: typeof live) =>
        w.port.save(
          actor,
          { conversationId: run.conversationId, agentRunId: run.id, operation: OPERATION },
          { name: "notes.txt", mediaType: "text/plain", bytes: encode("notes") }
        );
      // The step hands a saved file on by its fileId, as a mail draft takes saved attachments.
      const files = createConnectionConversationFiles({
        clientInstanceId,
        stores: w.instance.stores,
        attachments: w.handler
      });
      const saved = new Map<string, string>();
      for (const [actor, run] of [
        [owner, tested],
        [principal, live]
      ] as const) {
        const file = await save(actor, run);
        expect(file).toMatchObject({ name: "notes.txt", byteSize: 5, status: "ready" });
        saved.set(run.id, file.fileId);
        const sent = await w.instance.stores.files.listSentConversationAttachments({
          clientInstanceId,
          conversationId: run.conversationId
        });
        expect(sent.find((attachment) => attachment.fileId === file.fileId)).toMatchObject({
          conversationId: run.conversationId,
          messageId: run.inputMessageId
        });
        const opened = await files.open(actor, {
          conversationId: run.conversationId,
          agentRunId: run.id,
          fileId: file.fileId
        });
        expect(opened).toMatchObject({ name: "notes.txt", byteSize: 5 });
        expect(new TextDecoder().decode(await opened?.read())).toBe("notes");
      }
      const stranger = identityOf(
        required(
          await w.instance.stores.users.getUser({
            clientInstanceId,
            userId: asUserId(
              required(
                (
                  await w.instance.stores.conversations.getConversation(
                    clientInstanceId,
                    asConversationId(w.other.conversationId)
                  )
                )?.createdByUserId
              )
            )
          })
        )
      );
      // Nobody else opens them: the other run's actor, another person, a chat's run, and the
      // other thread's own actor naming this thread's file in its thread.
      for (const [actor, run, agentRunId, fileOf] of [
        [principal, tested, tested.id, tested],
        [stranger, tested, tested.id, tested],
        [owner, live, live.id, live],
        [owner, tested, w.run.id, tested],
        [principal, live, live.id, tested]
      ] as const) {
        expect(
          await files.open(actor, {
            conversationId: run.conversationId,
            agentRunId,
            fileId: required(saved.get(fileOf.id))
          })
        ).toBeUndefined();
      }
      // A type the chat does not read is kept unsupported and still handed on; a draft in the
      // thread, not claimed for the task, is no file of the step.
      const archive = await w.port.save(
        principal,
        { conversationId: live.conversationId, agentRunId: live.id, operation: OPERATION },
        {
          name: "archive.zip",
          mediaType: "application/zip",
          bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])
        }
      );
      expect(archive.status).toBe("unsupported");
      expect(
        (
          await files.open(principal, {
            conversationId: live.conversationId,
            agentRunId: live.id,
            fileId: archive.fileId
          })
        )?.byteSize
      ).toBe(7);
      const { attachment: draft } = await w.handler.uploadDraftAttachment({
        conversationId: asConversationId(tested.conversationId),
        ownerUserId: owner.id,
        filename: "draft.txt",
        mimeType: "text/plain",
        content: createUploadFileContent(encode("draft"))
      });
      expect(draft.messageId).toBeUndefined();
      expect(
        await files.open(owner, {
          conversationId: tested.conversationId,
          agentRunId: tested.id,
          fileId: draft.fileId
        })
      ).toBeUndefined();

      const reasonOf = (work: Promise<unknown>) =>
        work.then(
          () => undefined,
          (error: unknown) => connectionCallReasonOf(error)
        );
      const otherPrincipal: WorkflowRunPrincipal = {
        ...principal,
        id: createPlatformId<"ServicePrincipalId">("svc")
      };
      // Another actor than the run's: the principal in a test run, another person, the person
      // in a published run, another Workflow's principal.
      for (const [actor, run] of [
        [principal, tested],
        [stranger, tested],
        [owner, live],
        [otherPrincipal, live]
      ] as const) {
        expect(await reasonOf(save(actor, run))).toBe("output_file_unavailable");
      }
      // A run of another thread, and the run of a chat named with a step's thread.
      expect(
        await reasonOf(
          w.port.save(
            principal,
            { conversationId: live.conversationId, agentRunId: tested.id, operation: OPERATION },
            { name: "notes.txt", bytes: encode("notes") }
          )
        )
      ).toBe("output_file_unavailable");
      expect(
        await reasonOf(
          w.port.save(
            owner,
            { conversationId: tested.conversationId, agentRunId: w.run.id, operation: OPERATION },
            { name: "notes.txt", bytes: encode("notes") }
          )
        )
      ).toBe("output_file_unavailable");
    } finally {
      await rm(w.objects, { recursive: true, force: true });
    }
  });

  it("is refused in a chat the person may not open, and for a run of another chat", async () => {
    const w = await world();
    try {
      const refused = async (work: Promise<unknown>) => {
        const error: unknown = await work.then(
          () => undefined,
          (thrown: unknown) => thrown
        );
        if (!(error instanceof AppError)) throw new Error(`no refusal: ${String(error)}`);
        return connectionCallReasonOf(error);
      };
      const bytes = encode("notes");
      expect(
        await refused(
          w.port.save(
            w.owner,
            {
              conversationId: w.other.conversationId,
              agentRunId: w.run.id,
              operation: OPERATION
            },
            { name: "notes.txt", bytes }
          )
        )
      ).toBe("output_file_unavailable");
      expect(
        await refused(
          w.port.save(
            w.owner,
            { conversationId: w.conversationId, agentRunId: "run_other", operation: OPERATION },
            { name: "notes.txt", bytes }
          )
        )
      ).toBe("output_file_unavailable");
    } finally {
      await rm(w.objects, { recursive: true, force: true });
    }
  });
});
