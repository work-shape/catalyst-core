import type { PlatformStores } from "@work-shape/catalyst-core";
import { createTestInstance } from "./test-instance";
import {
  asClientInstanceId,
  asManagedFileId,
  asToolCallId,
  asUserId,
  StoreBackedAuditRecorder,
  type AgentRunId,
  type ClientInstanceId,
  type Conversation,
  type HtmlPdfService,
  type JsonObject,
  type ToolExecutionContext
} from "@work-shape/catalyst-core";

import { MemoryObjectStorage } from "./memory-object-storage";
import { createTestToolRunner } from "./tool-runner";
import {
  createWorkspaceToolDefinitions,
  ToolRegistry,
  WorkspaceCommandService,
  type WorkspaceCommandTelemetry,
  type WorkspaceWebDownloader
} from "@work-shape/catalyst-tool-execution";

interface WorkspaceHarnessInput {
  agentToolNames?: string[];
  commandResults?: ConstructorParameters<typeof WorkspaceCommandService>[0]["commandResults"];
  execResultWaitMs?:
    ConstructorParameters<typeof WorkspaceCommandService>[0]["execResultWaitMs"] | null;
  execResultPollIntervalMs?: ConstructorParameters<
    typeof WorkspaceCommandService
  >[0]["execResultPollIntervalMs"];
  limits?: ConstructorParameters<typeof WorkspaceCommandService>[0]["limits"];
  serviceStore?: (
    store: PlatformStores
  ) => ConstructorParameters<typeof WorkspaceCommandService>[0]["store"];
  telemetry?: WorkspaceCommandTelemetry;
  withAuditRecorder?: boolean;
  /** The renderer of HTML to PDF; without it `workspace.html_to_pdf` is not offered. */
  htmlPdf?: HtmlPdfService;
  /** The downloader of public files; without it `web_download` is not offered. */
  webDownload?: WorkspaceWebDownloader;
  sourceFiles?: Record<
    string,
    {
      filename: string;
      mimeType?: string;
      bytes: Uint8Array;
    }
  >;
}

export async function createWorkspaceHarness(input: WorkspaceHarnessInput = {}) {
  const clientInstanceId = asClientInstanceId(`workspace_tools_${globalThis.crypto.randomUUID()}`);
  const store = (await createTestInstance()).stores;
  const owner = await store.users.resolveUserIdentity({
    clientInstanceId,
    authSource: "test",
    externalUserId: "user-1",
    displayLabel: "Workspace Tools User",
    roles: ["user"],
    permissionRefs: [],
    permissions: []
  });
  const ownerUserId = owner.id;
  const personalWorkspace = await store.workspaces.ensurePersonalWorkspace({
    clientInstanceId,
    userId: asUserId(owner.id)
  });
  const conversation = await store.conversations.createConversation({
    visibility: "workspace",
    clientInstanceId,
    collaborationWorkspaceId: personalWorkspace.id,
    createdByUserId: ownerUserId,
    createdByExternalUserId: ownerUserId,
    title: "Workspace tools test",
    retainedUntil: "2026-07-29T00:00:00.000Z"
  });
  const agentRun = await store.createAgentRunForTesting(conversation);
  const objectStore = new RecordingWorkspaceStore();
  const auditRecorder = input.withAuditRecorder
    ? new StoreBackedAuditRecorder({ clientInstanceId, store: store.audit })
    : undefined;
  const service = new WorkspaceCommandService({
    store: input.serviceStore?.(store) ?? store,
    objectStore,
    fileStore: objectStore,
    ...(input.sourceFiles
      ? {
          sourceFileReader: {
            async readSourceFile(readInput) {
              const source = input.sourceFiles?.[readInput.fileId];
              if (!source) {
                throw new Error("Managed source file is not available");
              }
              return {
                fileId: asManagedFileId(readInput.fileId),
                filename: source.filename,
                ...(source.mimeType ? { mimeType: source.mimeType } : {}),
                byteSize: source.bytes.byteLength,
                bytes: source.bytes
              };
            }
          }
        }
      : {}),
    ...(input.commandResults ? { commandResults: input.commandResults } : {}),
    ...(auditRecorder ? { auditRecorder } : {}),
    ...(input.telemetry ? { telemetry: input.telemetry } : {}),
    ...(input.htmlPdf ? { htmlPdf: input.htmlPdf } : {}),
    ...(input.webDownload ? { webDownload: input.webDownload } : {}),
    limits: input.limits,
    ...(input.execResultWaitMs === null ? {} : { execResultWaitMs: input.execResultWaitMs ?? 0 }),
    execResultPollIntervalMs: input.execResultPollIntervalMs,
    now: () => "2026-06-29T12:00:00.000Z"
  });
  const tools = createWorkspaceToolDefinitions({ service });
  const agentToolNames = input.agentToolNames ?? tools.map((tool) => tool.name);
  const execution = createTestToolRunner({
    registry: new ToolRegistry({ tools }),
    getAgentToolNames: () => agentToolNames,
    ...(auditRecorder ? { auditRecorder } : {})
  });
  const context = createToolContext(clientInstanceId, ownerUserId);
  return {
    clientInstanceId,
    ownerUserId,
    store,
    conversation,
    agentRun,
    objectStore,
    service,
    tools,
    execution,
    context,
    createRequest(toolName: string, requestInput: unknown) {
      return createToolRequest(conversation, agentRun.id, toolName, requestInput);
    },
    async runTool(
      toolName: string,
      requestInput: unknown,
      toolContext: ToolExecutionContext = context
    ) {
      const request = createToolRequest(conversation, agentRun.id, toolName, requestInput);
      return execution(request, toolContext);
    },
    async putWorkspaceFile(file: {
      path: string;
      objectKey: string;
      bytes: string | Uint8Array;
      mimeType?: string;
      metadata?: JsonObject;
    }) {
      const workspace = await store.executionWorkspaces.ensureExecutionWorkspace({
        clientInstanceId,
        conversationId: conversation.id,
        ownerUserId,
        now: "2026-06-29T12:00:00.000Z"
      });
      const bytes =
        typeof file.bytes === "string" ? new TextEncoder().encode(file.bytes) : file.bytes;
      objectStore.seed(file.objectKey, bytes);
      return store.executionWorkspaces.upsertWorkspaceFile({
        clientInstanceId,
        workspaceId: workspace.id,
        path: file.path,
        objectKey: file.objectKey,
        byteSize: bytes.byteLength,
        checksum: `sha256:${file.path}`,
        mimeType: file.mimeType,
        metadata: file.metadata,
        updatedAt: "2026-06-29T12:01:00.000Z"
      });
    }
  };
}

function createToolContext(
  clientInstanceId: ClientInstanceId,
  ownerUserId: string
): ToolExecutionContext {
  return {
    clientInstanceId,
    correlationId: "corr_workspace_tools",
    user: {
      id: ownerUserId,
      externalUserId: "user-1",
      displayLabel: "Workspace Tools User",
      roles: ["user"],
      permissionRefs: [],
      clientInstanceId,
      authSource: "test"
    }
  };
}

function createToolRequest(
  conversation: Conversation,
  agentRunId: AgentRunId,
  toolName: string,
  input: unknown
) {
  return {
    toolName,
    toolCallId: asToolCallId(`toolcall_${globalThis.crypto.randomUUID()}`),
    agentRunId,
    conversationId: conversation.id,
    agentName: "workspace_agent",
    input
  };
}

export function encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

class RecordingWorkspaceStore extends MemoryObjectStorage {
  readonly deletedKeys: string[] = [];
  /** Runs after the bytes of a workspace file are stored and before its row is written. */
  afterPutWorkspaceFile: (objectKey: string) => Promise<void> = async () => undefined;

  override async delete(key: string): Promise<void> {
    this.deletedKeys.push(key);
    await super.delete(key);
  }

  override async put(...input: Parameters<MemoryObjectStorage["put"]>): Promise<void> {
    await super.put(...input);
    await this.afterPutWorkspaceFile(input[0]);
  }
}
