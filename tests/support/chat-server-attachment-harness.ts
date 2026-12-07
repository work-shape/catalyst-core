import { createHash } from "node:crypto";
import { expect } from "vitest";
import type {
  ClientInstanceAttachmentHandler,
  ClientInstanceCapability
} from "@work-shape/catalyst-client-assembly";
import {
  AppError,
  createPlatformId,
  type AttachmentManifestEntry,
  type ClientInstanceId,
  type ConversationAttachment,
  type DraftAttachment,
  type FileAttachmentFormat,
  type ImageFileFormat,
  type KnowledgeHitDocuments,
  type ManagedFileId
} from "@work-shape/catalyst-core";
import { MemoryObjectStorage } from "./memory-object-storage";
import type { TestInstance as TestServer } from "./test-instance";

export function createMultipartFilePayload(input: {
  fieldName: string;
  filename: string;
  contentType: string;
  content: string | Buffer;
}): { headers: Record<string, string>; payload: Buffer } {
  const boundary = `vivd-test-${Math.random().toString(36).slice(2)}`;
  const payload = Buffer.concat([
    Buffer.from(
      [
        `--${boundary}`,
        `Content-Disposition: form-data; name="${input.fieldName}"; filename="${input.filename}"`,
        `Content-Type: ${input.contentType}`,
        "",
        ""
      ].join("\r\n")
    ),
    Buffer.from(input.content),
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);
  return {
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": String(payload.byteLength)
    },
    payload
  };
}

export function createManagedObjectTestAttachmentCapability(
  options: { maxFileBytes?: number } = {}
): {
  capability: ClientInstanceCapability;
  objects: MemoryObjectStorage;
  deletedObjectKeys: string[];
  /** What the last instance that created the capability hands it for Knowledge Base hits. */
  knowledgeDocuments(): KnowledgeHitDocuments;
} {
  let knowledgeDocuments: KnowledgeHitDocuments | undefined;
  const deletedObjectKeys: string[] = [];
  const objects = new (class extends MemoryObjectStorage {
    override async delete(key: string): Promise<void> {
      deletedObjectKeys.push(key);
      await super.delete(key);
    }
  })();
  return {
    objects,
    deletedObjectKeys,
    knowledgeDocuments() {
      if (!knowledgeDocuments) throw new Error("No instance created the capability");
      return knowledgeDocuments;
    },
    capability: {
      name: "managed-object-test-attachments",
      create(context) {
        knowledgeDocuments = context.knowledgeDocuments;
        const managedObjects = context.managedObjectAccess.createAccess({
          byteStore: objects,
          keyFactory: {
            createFileObjectKey(input) {
              return `test-files/${input.conversationId}/${input.checksum}`;
            },
            createArtifactObjectKey(input) {
              return `test-artifacts/${input.conversationId}/${input.checksum}`;
            }
          }
        });
        return {
          attachments: [
            {
              name: "managed-object-test-attachments",
              maxFileBytes: options.maxFileBytes ?? 1024 * 1024,
              acceptedFileTypes: ["text/plain"],
              acceptsFile() {
                return true;
              },
              listDraftAttachments(conversationId) {
                return context.files.listDraftAttachments({
                  clientInstanceId: context.clientInstanceId,
                  conversationId
                });
              },
              async uploadDraftAttachment(input) {
                const bytes = await readUploadBytes(input);
                const file = await managedObjects.createFile({
                  ownerUserId: input.ownerUserId,
                  conversationId: input.conversationId,
                  filename: input.filename,
                  mimeType: input.mimeType,
                  bytes
                });
                const attachment = await context.files.createConversationAttachment({
                  clientInstanceId: context.clientInstanceId,
                  conversationId: input.conversationId,
                  fileId: file.id,
                  filename: input.filename,
                  mimeType: input.mimeType,
                  byteSize: bytes.byteLength,
                  checksum: file.checksum,
                  status: "ready"
                });
                return { attachment, outcome: "created" };
              },
              async retryDraftAttachment() {
                throw new Error("Retry is not used by this test");
              },
              deleteDraftAttachment(input) {
                return context.files.deleteDraftAttachment({
                  clientInstanceId: context.clientInstanceId,
                  conversationId: input.conversationId,
                  attachmentId: input.attachmentId as DraftAttachment["id"],
                  deletedAt: new Date().toISOString()
                });
              },
              deleteConversationAttachments(input) {
                return managedObjects.deleteConversationObjects(input);
              },
              async deleteOrphanedFileObjects(input) {
                const objectKeys = input.objectKeys.filter((key) => key.startsWith("test-files/"));
                for (const key of objectKeys) {
                  await objects.delete(key);
                }
                return objectKeys;
              },
              async readConversationFile(input) {
                const file = await managedObjects.readFile({
                  fileId: input.fileId as ManagedFileId
                });
                return {
                  fileId: file.record.id,
                  filename: file.record.filename,
                  mimeType: file.record.mimeType,
                  byteSize: file.record.byteSize,
                  bytes: file.bytes
                };
              },
              blockingDraftAttachmentMessage() {
                return undefined;
              },
              createAttachmentManifest() {
                return { version: 1, attachments: [] };
              },
              isInlineDisplayMimeType() {
                return false;
              }
            }
          ]
        };
      }
    }
  };
}

interface TestAttachmentOptions {
  onConversationAttachmentsDeleted?(deletion: {
    attachmentCount: number;
    fileObjectKeys: string[];
    artifactObjectKeys: string[];
  }): void;
  /** The format an upload of this file name gets, where its media type gives none. */
  formats?: Readonly<Record<string, FileAttachmentFormat>>;
  /** The text the capability prepared of a file, by its name, as a document capability does. */
  preparedTexts?: Readonly<Record<string, { text: string; truncated?: boolean }>>;
}

interface TestAttachmentState {
  attachmentsByConversation: Map<string, DraftAttachment[]>;
  files: Map<string, { filename: string; mimeType?: string; bytes: Uint8Array }>;
}

function createTestAttachmentState(): TestAttachmentState {
  return { attachmentsByConversation: new Map(), files: new Map() };
}

export function createTestAttachmentCapability(
  options: TestAttachmentOptions = {}
): ClientInstanceCapability {
  const state = createTestAttachmentState();
  return {
    name: "test-attachments",
    create(context) {
      return {
        attachments: [createTestAttachmentService(context.clientInstanceId, options, state)]
      };
    }
  };
}

/**
 * The draft attachments of the test capability as a server takes them, for an instance built
 * from server options: files kept in memory, ready at once.
 */
export function createTestAttachmentService(
  clientInstanceId: ClientInstanceId,
  options: TestAttachmentOptions = {},
  state: TestAttachmentState = createTestAttachmentState()
): ClientInstanceAttachmentHandler {
  const { attachmentsByConversation, files } = state;
  const context = { clientInstanceId };
  return {
    name: "test-attachments",
    maxFileBytes: 1024 * 1024,
    acceptedFileTypes: ["text/plain", "image/gif"],
    acceptsFile() {
      return true;
    },
    async listDraftAttachments(conversationId) {
      return attachmentsByConversation.get(conversationId) ?? [];
    },
    async uploadDraftAttachment(input) {
      const bytes = await readUploadBytes(input);
      const fileId = createPlatformId<"ManagedFileId">("file");
      const attachment: DraftAttachment = {
        id: createPlatformId<"ConversationAttachmentId">("att"),
        clientInstanceId: context.clientInstanceId,
        conversationId: input.conversationId,
        ownerUserId: input.ownerUserId,
        fileId,
        filename: input.filename,
        mimeType: input.mimeType,
        byteSize: bytes.byteLength,
        checksum: "test-checksum",
        status: "ready",
        format: options.formats?.[input.filename] ?? formatForMimeType(input.mimeType),
        artifactRefs: {},
        processingMetadata: {},
        warnings: [],
        error: null,
        processingAttempts: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      files.set(fileId, {
        filename: input.filename,
        mimeType: input.mimeType,
        bytes
      });
      const conversationAttachments = attachmentsByConversation.get(input.conversationId) ?? [];
      conversationAttachments.push(attachment);
      attachmentsByConversation.set(input.conversationId, conversationAttachments);
      return {
        attachment,
        outcome: "created"
      };
    },
    async retryDraftAttachment() {
      throw new Error("Retry is not implemented by the test attachment capability");
    },
    async deleteDraftAttachment(input) {
      const conversationAttachments = attachmentsByConversation.get(input.conversationId) ?? [];
      const remaining = conversationAttachments.filter(
        (attachment) => attachment.id !== input.attachmentId
      );
      attachmentsByConversation.set(input.conversationId, remaining);
      const deleted = conversationAttachments.find(
        (attachment) => attachment.id === input.attachmentId
      );
      if (!deleted) {
        throw new Error("Attachment is not available");
      }
      return {
        ...deleted,
        deletedAt: new Date().toISOString()
      };
    },
    async deleteConversationAttachments(input) {
      const conversationAttachments = attachmentsByConversation.get(input.conversationId) ?? [];
      attachmentsByConversation.set(input.conversationId, []);
      for (const attachment of conversationAttachments) {
        files.delete(attachment.fileId);
      }
      const deletion = {
        attachmentCount: conversationAttachments.length,
        fileObjectKeys: conversationAttachments.map((attachment) => attachment.fileId),
        artifactObjectKeys: []
      };
      options.onConversationAttachmentsDeleted?.(deletion);
      return deletion;
    },
    async readConversationFile(input) {
      const file = files.get(input.fileId);
      if (!file) {
        throw new Error("File is not available");
      }
      return {
        fileId: input.fileId as ManagedFileId,
        filename: file.filename,
        mimeType: file.mimeType,
        byteSize: file.bytes.byteLength,
        bytes: file.bytes
      };
    },
    async readPreparedText(input) {
      const file = files.get(input.fileId);
      if (!file) throw new AppError("NOT_FOUND", "File is not available");
      const prepared = options.preparedTexts?.[file.filename];
      return prepared && { text: prepared.text, truncated: prepared.truncated ?? false };
    },
    blockingDraftAttachmentMessage() {
      return undefined;
    },
    createAttachmentManifest(attachments) {
      return {
        version: 1,
        attachments: attachments.flatMap((attachment) => manifestEntryForAttachment(attachment))
      };
    },
    isInlineDisplayMimeType(mimeType) {
      return mimeType === "image/gif";
    }
  };
}

function manifestEntryForAttachment(attachment: ConversationAttachment): AttachmentManifestEntry[] {
  if (attachment.mimeType === "image/gif") {
    return [
      {
        kind: "image" as const,
        fileId: attachment.fileId,
        attachmentId: attachment.id,
        filename: attachment.filename,
        mimeType: "image/gif",
        byteSize: attachment.byteSize,
        status: "ready" as const,
        readable: false as const,
        modelVisibility: {
          type: "image" as const,
          mimeType: "image/gif"
        },
        modelContext: {
          section: "Attached images",
          text: `- ${attachment.filename} (fileId: ${attachment.fileId}, status: ready, mimeType: image/gif, size: ${attachment.byteSize} bytes). The image is loaded directly into visual context when the provider supports image inputs.`
        },
        metadata: {
          fileId: attachment.fileId,
          filename: attachment.filename,
          mimeType: "image/gif",
          byteSize: attachment.byteSize,
          format: "gif" as ImageFileFormat,
          checksum: attachment.checksum
        }
      }
    ];
  }

  return [
    {
      kind: "document" as const,
      fileId: attachment.fileId,
      attachmentId: attachment.id,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      byteSize: attachment.byteSize,
      status: "ready" as const,
      readable: true as const,
      modelContext: {
        section: "Attached files",
        text: `- ${attachment.filename} (fileId: ${attachment.fileId}, status: ready, size: ${attachment.byteSize} bytes).`
      },
      metadata: {
        fileId: attachment.fileId,
        filename: attachment.filename,
        mimeType: attachment.mimeType ?? null,
        byteSize: attachment.byteSize,
        format: attachment.format === "txt" ? "txt" : null,
        warnings: []
      }
    }
  ];
}

function formatForMimeType(mimeType: string | undefined): FileAttachmentFormat | undefined {
  if (mimeType === "image/gif") {
    return "gif";
  }
  if (mimeType === "text/plain") {
    return "txt";
  }
  return undefined;
}

export async function waitForReadyDraftAttachment(
  server: TestServer,
  conversationId: string
): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const response = await server.call("conversations.draft_attachments.list", {
      params: { conversationId: conversationId }
    });
    expect(response.statusCode).toBe(200);
    const attachments = response.json<{ items: Array<{ status: string }> }>().items;
    if (attachments.some((attachment) => attachment.status === "ready")) {
      return;
    }
    await delay(10);
  }
  throw new Error("Timed out waiting for draft attachment preprocessing");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function readUploadBytes(input: {
  bytes?: Uint8Array;
  content?: { openStream(): AsyncIterable<Uint8Array> };
}): Promise<Uint8Array> {
  if (input.bytes) {
    return input.bytes;
  }
  if (!input.content) {
    throw new Error("Upload content is missing");
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of input.content.openStream()) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function uploadContent(
  bytes: Uint8Array
): import("@work-shape/catalyst-capability-sdk").UploadFileContent {
  return {
    byteSize: bytes.byteLength,
    checksum: createHash("sha256").update(bytes).digest("hex"),
    headerBytes: bytes.slice(0, 4096),
    async *openStream() {
      yield bytes;
    }
  };
}
