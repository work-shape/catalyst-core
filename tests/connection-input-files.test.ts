import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  ConnectionCallSlots,
  buildConnectionCatalog,
  callConnectionOperation,
  openConnectorContext,
  readConnection
} from "@work-shape/catalyst-connections";
import {
  AppError,
  CONNECTION_INPUT_FILE_MAX_BYTES,
  CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES,
  asConversationId,
  asManagedFileId,
  createPlatformId,
  asUserId,
  connectionCallReasonOf,
  createConnectorTypeRegistry,
  findConnectorTypeIssues,
  type WorkflowRunPrincipal,
  type ConnectionConfig,
  type ConnectionConversationFiles,
  type ConnectorOperationDescriptor,
  type ConnectorTypeDefinition,
  type EgressGrant,
  type JsonObject,
  type JsonValue
} from "@work-shape/catalyst-core";
import {
  createConnectionConversationFiles,
  createConnectionWorkspaceFiles
} from "@work-shape/catalyst-client-assembly";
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
import { createWorkspaceHarness } from "./support/workspace-tools-harness";

// An operation's input may name a file of the calling conversation. The platform decides whether
// the caller may open it; the Connector type only ever receives a bounded reader.

const filing: ConnectorOperationDescriptor = {
  name: "file_it",
  description: "Files a conversation file.",
  inputSchema: {
    type: "object",
    properties: { fileId: { type: "string" } },
    required: ["fileId"],
    additionalProperties: false
  },
  proposedEffect: "changing",
  conversationFileFields: ["fileId"]
};
const BYTES = new TextEncoder().encode("the file's bytes");

async function refusal(work: Promise<unknown>): Promise<string | undefined> {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!(error instanceof AppError)) throw new Error(`no refusal: ${String(error)}`);
  return connectionCallReasonOf(error);
}

async function setup() {
  const t = await fixtureOn(setupAccessInstance, { catalog: [filing] });
  await t.seed("crm", { operations: [operationOf("file_it", { effect: "changing" })] });
  return t;
}

async function direct(
  t: ConnectionOperationsFixture,
  files: ConnectionConversationFiles | undefined,
  origin = agentOrigin("connection.crm.file_it")
) {
  const stored = required(await readConnection(t.sourceDeps, "crm"));
  t.sequence.length = 0;
  t.executed.length = 0;
  return callConnectionOperation(
    { ...t.sourceDeps, ...(files ? { conversationFiles: files } : {}) },
    new ConnectionCallSlots(),
    {
      connectionName: "crm",
      operationName: "file_it",
      assetId: stored.assetId,
      revision: stored.revision
    },
    { fileId: "file_1" },
    { runtime: {}, actor: identityOf(t.kai), origin }
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a conversation file as an operation's input", () => {
  it("hands the type a reader and keeps the bytes out of the input and the result", async () => {
    const t = await setup();
    const asked: unknown[] = [];
    let read: Uint8Array | undefined;
    t.setBehaviour(async (_operation, input, context) => {
      read = await context.inputFiles?.fileId?.read();
      const opened = context.inputFiles?.fileId;
      return {
        input,
        size: opened?.byteSize ?? 0,
        name: opened?.name ?? "",
        type: opened?.mediaType ?? ""
      };
    });
    const answer = await direct(t, {
      open: (_actor, ref) => {
        asked.push(ref);
        return Promise.resolve({
          byteSize: BYTES.byteLength,
          name: "scan.pdf",
          mediaType: "application/pdf",
          read: () => Promise.resolve(BYTES)
        });
      }
    });
    expect(read).toEqual(BYTES);
    expect(asked).toEqual([
      { conversationId: "conv_test", agentRunId: "agentrun_test", fileId: "file_1" }
    ]);
    expect(answer).toEqual({
      input: { fileId: "file_1" },
      size: BYTES.byteLength,
      name: "scan.pdf",
      type: "application/pdf"
    });
    expect(JSON.stringify(t.executed)).not.toContain("the file's bytes");
  });

  it("refuses a file the caller cannot open before anything outside is contacted", async () => {
    const t = await setup();
    expect(await refusal(direct(t, { open: () => Promise.resolve(undefined) }))).toBe(
      "input_file_unavailable"
    );
    expect(t.executed).toEqual([]);
    expect(t.sequence).not.toContain("check egress");
    expect(t.sequence).not.toContain("resolve credential");
  });

  it("refuses without a file port, and from any origin but an agent's conversation", async () => {
    const t = await setup();
    const open = vi.fn(() =>
      Promise.resolve({ byteSize: 1, read: () => Promise.resolve(new Uint8Array(1)) })
    );
    expect(await refusal(direct(t, undefined))).toBe("input_file_unavailable");
    expect(await refusal(direct(t, { open }, { kind: "user" }))).toBe("input_file_unavailable");
    expect(open).not.toHaveBeenCalled();
  });

  it("refuses a file over 25 MiB by its record and again by what is read", async () => {
    const t = await setup();
    const tooLarge = CONNECTION_INPUT_FILE_MAX_BYTES + 1;
    expect(
      await refusal(
        direct(t, {
          open: () =>
            Promise.resolve({ byteSize: tooLarge, read: () => Promise.reject(new Error("no")) })
        })
      )
    ).toBe("input_file_too_large");
    expect(t.executed).toEqual([]);

    t.setBehaviour(async (_operation, _input, context) => {
      await context.inputFiles?.fileId?.read();
      return {};
    });
    expect(
      await refusal(
        direct(t, {
          open: () =>
            Promise.resolve({
              byteSize: 1,
              read: () => Promise.resolve(new Uint8Array(tooLarge))
            })
        })
      )
    ).toBe("input_file_too_large");
  });

  it("streams a file over 25 MiB to an operation that streams, up to 256 MiB", async () => {
    const streaming = { ...filing, streamsInputFiles: true as const };
    const t = await fixtureOn(setupAccessInstance, { catalog: [streaming] });
    await t.seed("crm", { operations: [operationOf("file_it", { effect: "changing" })] });
    const MiB = new Uint8Array(1024 * 1024);
    const pieces = (count: number) =>
      async function* () {
        for (let at = 0; at < count; at += 1) yield await Promise.resolve(MiB);
      };
    t.setBehaviour(async (_operation, _input, context) => {
      const file = required(context.inputFiles?.fileId);
      let streamed = 0;
      for await (const piece of file.stream()) streamed += piece.byteLength;
      const whole = await file.read().then(
        () => "read",
        (error: unknown) => connectionCallReasonOf(error) ?? "failed"
      );
      return { streamed, whole };
    });
    const sized = (byteSize: number, count: number): ConnectionConversationFiles => ({
      open: () =>
        Promise.resolve({
          byteSize,
          read: () => Promise.reject(new Error("never read whole")),
          stream: pieces(count)
        })
    });
    // 40 MiB arrives in pieces; a whole read stays bounded at 25 MiB.
    expect(await direct(t, sized(40 * MiB.byteLength, 40))).toEqual({
      streamed: 40 * MiB.byteLength,
      whole: "input_file_too_large"
    });
    // Over the bound by its record: refused before anything outside is contacted.
    t.executed.length = 0;
    expect(await refusal(direct(t, sized(CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES + 1, 0)))).toBe(
      "input_file_over_transfer_limit"
    );
    expect(t.executed).toEqual([]);
    // And by what is streamed, whatever the record says.
    expect(await refusal(direct(t, sized(1, 257)))).toBe("input_file_over_transfer_limit");
  });

  it("takes an array field as up to ten files, each checked as one field is", async () => {
    const attaching: ConnectorOperationDescriptor = {
      name: "attach_them",
      description: "Attaches conversation files.",
      inputSchema: {
        type: "object",
        properties: { attachments: { type: "array", items: { type: "string" } } },
        additionalProperties: false
      },
      proposedEffect: "changing",
      conversationFileFields: ["attachments"]
    };
    const t = await fixtureOn(setupAccessInstance, { catalog: [attaching] });
    await t.seed("crm", { operations: [operationOf("attach_them", { effect: "changing" })] });
    const stored = required(await readConnection(t.sourceDeps, "crm"));
    t.setBehaviour(async (_operation, _input, context) => {
      const files = context.inputFileLists?.attachments ?? [];
      const read = await Promise.all(files.map((file) => file.read()));
      return { names: read.map((bytes) => new TextDecoder().decode(bytes)) };
    });
    const files: ConnectionConversationFiles = {
      open: (_actor, ref) =>
        Promise.resolve(
          ref.fileId === "gone"
            ? undefined
            : { byteSize: 1, read: () => Promise.resolve(new TextEncoder().encode(ref.fileId)) }
        )
    };
    const attach = (input: JsonObject) =>
      callConnectionOperation(
        { ...t.sourceDeps, conversationFiles: files },
        new ConnectionCallSlots(),
        {
          connectionName: "crm",
          operationName: "attach_them",
          assetId: stored.assetId,
          revision: stored.revision
        },
        input,
        { runtime: {}, actor: identityOf(t.kai), origin: agentOrigin("connection.crm.attach_them") }
      );

    expect(await attach({ attachments: ["file_1", "outputs/deck.pptx"] })).toEqual({
      names: ["file_1", "outputs/deck.pptx"]
    });
    // A field left out names no file, and such a call needs no conversation.
    expect(await attach({})).toEqual({ names: [] });
    expect(
      await callConnectionOperation(
        t.sourceDeps,
        new ConnectionCallSlots(),
        {
          connectionName: "crm",
          operationName: "attach_them",
          assetId: stored.assetId,
          revision: stored.revision
        },
        {},
        { runtime: {}, actor: identityOf(t.kai), origin: { kind: "user" } }
      )
    ).toEqual({ names: [] });
    expect(await refusal(attach({ attachments: ["file_1", "gone"] }))).toBe(
      "input_file_unavailable"
    );
    const eleven = Array.from({ length: 11 }, (_, index) => `file_${index}`);
    expect(await refusal(attach({ attachments: eleven }))).toBe("input_invalid");
  });

  it("never reads a mark from a catalog an outside system described", () => {
    const catalog = buildConnectionCatalog({
      discovered: [filing],
      accepted: [],
      previous: undefined,
      now: "2026-11-23T00:00:00.000Z"
    });
    expect(catalog.entries[0]).not.toHaveProperty("conversationFileFields");
  });
});

describe("which conversation file a person may open", () => {
  const { instanceWithFiles, conversationWithFile } = useKnowledgeFiles();
  const file = { filename: "scan.txt", contentType: "text/plain", content: "scan" };

  it("opens a file of the person's chat, from a subagent's thread too, and no other", async () => {
    const { instance } = await instanceWithFiles();
    const own = await conversationWithFile(instance, file, asMember);
    const other = await conversationWithFile(instance, file);
    const root = required(
      await instance.stores.conversations.getConversation(
        clientInstanceId,
        asConversationId(own.conversationId)
      )
    );
    const actor = await ownerOf(instance, root.createdByUserId);
    const threadId = "conv_thread";
    const stores = {
      ...instance.stores,
      conversations: new Proxy(instance.stores.conversations, {
        get(target, property) {
          if (property !== "getConversation") return Reflect.get(target, property) as unknown;
          return (scope: typeof clientInstanceId, id: string) =>
            id === threadId
              ? Promise.resolve({ ...root, id, kind: "run_thread", parentConversationId: root.id })
              : target.getConversation(scope, asConversationId(id));
        }
      })
    };
    const files = createConnectionConversationFiles({
      clientInstanceId,
      stores,
      attachments: {
        readConversationFile: (input) =>
          Promise.resolve({
            fileId: asManagedFileId(input.fileId),
            filename: "scan.txt",
            byteSize: 4,
            bytes: new TextEncoder().encode("scan")
          })
      }
    });

    const opened = await files.open(actor, { ...own, agentRunId: CHAT_RUN });
    expect(opened?.byteSize).toBe(4);
    expect(opened?.name).toBe("scan.txt");
    expect(new TextDecoder().decode(await opened?.read())).toBe("scan");
    expect(
      (
        await files.open(actor, {
          conversationId: threadId,
          agentRunId: CHAT_RUN,
          fileId: own.fileId
        })
      )?.byteSize
    ).toBe(4);
    // Another person's chat, and a file that belongs to another chat.
    expect(await files.open(actor, { ...other, agentRunId: CHAT_RUN })).toBeUndefined();
    expect(
      await files.open(actor, {
        conversationId: own.conversationId,
        agentRunId: CHAT_RUN,
        fileId: other.fileId
      })
    ).toBeUndefined();
    expect(await files.open(service, { ...own, agentRunId: CHAT_RUN })).toBeUndefined();
  });

  it("opens a file of the chat's workspace by its path, for whom may open the chat", async () => {
    const { instance } = await instanceWithFiles();
    const own = await conversationWithFile(instance, file, asMember);
    const other = await conversationWithFile(instance, file);
    const root = required(
      await instance.stores.conversations.getConversation(
        clientInstanceId,
        asConversationId(own.conversationId)
      )
    );
    const actor = await ownerOf(instance, root.createdByUserId);
    const deck = "outputs/deck.pptx";
    const openFile = vi.fn(({ path }: { path: string }) =>
      Promise.resolve(
        path === deck
          ? {
              byteSize: 7,
              read: () => Promise.resolve(BYTES),
              async *stream() {
                yield await Promise.resolve(BYTES);
              }
            }
          : undefined
      )
    );
    const files = createConnectionConversationFiles({
      clientInstanceId,
      stores: instance.stores,
      attachments: {
        readConversationFile: (input) =>
          Promise.resolve({
            fileId: asManagedFileId(input.fileId),
            filename: "scan.txt",
            byteSize: 4,
            bytes: new TextEncoder().encode("scan")
          })
      },
      workspace: { openFile }
    });

    expect(
      await files.open(actor, {
        conversationId: own.conversationId,
        agentRunId: CHAT_RUN,
        fileId: deck
      })
    ).toEqual(expect.objectContaining({ byteSize: 7, name: "deck.pptx" }));
    // An attachment's fileId is the attachment, never looked up in the workspace.
    expect((await files.open(actor, { ...own, agentRunId: CHAT_RUN }))?.byteSize).toBe(4);
    expect(openFile).toHaveBeenCalledTimes(1);
    // Another person's chat, and a path the workspace does not hold.
    expect(
      await files.open(actor, {
        conversationId: other.conversationId,
        agentRunId: CHAT_RUN,
        fileId: deck
      })
    ).toBeUndefined();
    expect(
      await files.open(actor, {
        conversationId: own.conversationId,
        agentRunId: CHAT_RUN,
        fileId: "outputs/none.pdf"
      })
    ).toBeUndefined();
    expect(openFile).toHaveBeenCalledTimes(2);
    // A Workflow's principal reaches no chat's workspace.
    expect(
      await files.open(service, {
        conversationId: own.conversationId,
        agentRunId: CHAT_RUN,
        fileId: deck
      })
    ).toBeUndefined();
  });

  it("in a Workflow agent step's thread opens a file of the step's workspace, for the run's own actor only", async () => {
    // `getConversation` reads no step's thread: the step is known by the run of its call. A
    // test run's step calls as the person testing, a published Workflow's as its principal.
    const harness = await createWorkspaceHarness();
    const { store } = harness;
    const scope = harness.clientInstanceId;
    const tester = harness.context.user;
    const principal: WorkflowRunPrincipal = { ...service, clientInstanceId: scope };
    const stepRun = (testedBy?: typeof tester) =>
      store.childAgentRuns.startWorkflowAgentRun({
        clientInstanceId: scope,
        runId: principal.workflowRunId,
        stepRunId: `wfsr_${globalThis.crypto.randomUUID()}`,
        agentName: "assistant",
        principal,
        ...(testedBy ? { tester: testedBy } : {}),
        task: "Send the deck",
        title: "Send",
        correlationId: "corr_step_thread",
        retainedUntil: "2026-07-29T00:00:00.000Z"
      });
    const files = createConnectionConversationFiles({
      clientInstanceId: scope,
      stores: store,
      attachments: undefined,
      workspace: harness.service
    });
    const saves = createConnectionWorkspaceFiles({
      clientInstanceId: scope,
      stores: store,
      workspace: harness.service
    });
    const tested = await stepRun(tester);
    const live = await stepRun();
    const paths = new Map<string, string>();
    for (const [actor, run, ownerUserId] of [
      [tester, tested, tester.id],
      [principal, live, principal.id]
    ] as const) {
      // A step with `workspace: true` has its workspace before its first turn.
      await store.executionWorkspaces.ensureExecutionWorkspace({
        clientInstanceId: scope,
        conversationId: run.conversationId,
        ownerUserId
      });
      const { path } = await saves.save(
        actor,
        { conversationId: run.conversationId, operation: "connection.crm.fetch_file" },
        { name: "deck.pptx", bytes: BYTES }
      );
      paths.set(run.id, path);
      const opened = await files.open(actor, {
        conversationId: run.conversationId,
        agentRunId: run.id,
        fileId: path
      });
      expect(opened).toMatchObject({ byteSize: BYTES.byteLength, name: "deck.pptx" });
      expect(await opened?.read()).toEqual(BYTES);
    }

    const openIn = (
      actor: typeof tester | WorkflowRunPrincipal,
      run: typeof live,
      agentRunId: string = run.id
    ) =>
      files.open(actor, {
        conversationId: run.conversationId,
        agentRunId,
        fileId: required(paths.get(run.id))
      });
    const otherPrincipal: WorkflowRunPrincipal = {
      ...principal,
      id: createPlatformId<"ServicePrincipalId">("svc")
    };
    // Another actor than the run's: the principal in a test run, the person in a published
    // run, another Workflow's principal; and a run of another thread.
    expect(await openIn(principal, tested)).toBeUndefined();
    expect(await openIn(tester, live)).toBeUndefined();
    expect(await openIn(otherPrincipal, live)).toBeUndefined();
    expect(await openIn(principal, live, tested.id)).toBeUndefined();
    expect(await openIn(principal, live, harness.agentRun.id)).toBeUndefined();
    // A path the step's workspace does not hold.
    expect(
      await files.open(principal, {
        conversationId: live.conversationId,
        agentRunId: live.id,
        fileId: "outputs/none.pdf"
      })
    ).toBeUndefined();
  });
});

/** The run of a call in a chat, which no chat's file looks up. */
const CHAT_RUN = "agentrun_chat";

const service: WorkflowRunPrincipal = {
  kind: "service",
  id: createPlatformId<"ServicePrincipalId">("svc"),
  displayLabel: "A service",
  permissionRefs: [],
  permissions: [],
  clientInstanceId,
  authSource: "workflow_run",
  scopes: ["*"],
  workflowRunId: createPlatformId<"WorkflowRunId">("wfr")
};

async function ownerOf(
  instance: Awaited<
    ReturnType<ReturnType<typeof useKnowledgeFiles>["instanceWithFiles"]>
  >["instance"],
  userId: string | undefined
) {
  const owner = required(
    await instance.stores.users.getUser({ clientInstanceId, userId: asUserId(required(userId)) })
  );
  return identityOf(owner);
}

describe("what a type may say about its credential and its operations", () => {
  const grant = (host: string): EgressGrant => ({
    protocol: "https",
    host,
    port: 443,
    address: "93.184.216.34",
    family: 4,
    network: "public"
  });
  const type = (
    further: Partial<
      Pick<
        ConnectorTypeDefinition,
        "credentialTargets" | "operationRefusal" | "personalSignIn" | "authSchemes"
      >
    > = {}
  ): ConnectorTypeDefinition => ({
    type: "two_hosts",
    description: "Two hosts.",
    settingsSchema: z.custom<JsonObject>(() => true),
    authSchemes: ["bearer"],
    secretFields: ["token"],
    catalog: [filing],
    target: () => ({ protocol: "https", host: "api.example.com", port: 443 }),
    test: () => Promise.resolve({ status: "ready" }),
    execute: () => Promise.resolve(null as JsonValue),
    limits: { callTimeoutMs: 1_000, resultMaxBytes: 1_024, maxParallelCalls: 1 },
    ...further
  });
  const open = (definition: ConnectorTypeDefinition, test?: { secretHandle: string }) =>
    openConnectorContext({
      type: definition,
      connection: {
        id: "asset",
        revision: 1,
        config: {
          name: "two",
          displayName: "Two hosts",
          connectorType: "two_hosts",
          ownerPrincipalId: "user_admin",
          credentialMode: "shared",
          authScheme: "bearer",
          settings: {},
          secretHandle: "secret_handle",
          operations: [],
          enabled: true,
          origin: "runtime"
        } satisfies ConnectionConfig
      },
      egress: {
        check: (target) => Promise.resolve(grant(target.host)),
        admits: () => true,
        refusal: () => undefined
      },
      credentials: {
        resolve: () => Promise.resolve("token-value"),
        resolveSignIn: () => Promise.resolve("token-value")
      },
      signal: new AbortController().signal,
      ...(test ? { test } : {})
    });
  const contentHost = {
    credentialTargets: () => [
      { protocol: "https" as const, host: "content.example.com", port: 443 }
    ]
  } as Partial<ConnectorTypeDefinition>;

  it("sends the credential to an origin the type's code names, and to no other", async () => {
    const context = await open(type(contentHost));
    expect(context.credentialFor(grant("content.example.com"))?.secret).toBe("token-value");
    expect(() => context.credentialFor(grant("elsewhere.example.com"))).toThrow(/egress_denied/u);
    const plain = await open(type());
    expect(() => plain.credentialFor(grant("content.example.com"))).toThrow(/egress_denied/u);
  });

  it("keeps a test credential off a further origin", async () => {
    const context = await open(type(contentHost), { secretHandle: "secret_test" });
    expect(() => context.credentialFor(grant("content.example.com"))).toThrow(/egress_denied/u);
  });

  it("refuses to save an operation the type says these settings cannot use", () => {
    const registry = createConnectorTypeRegistry([
      type({
        operationRefusal: (name) => (name === "file_it" ? "This sign-in is read-only" : undefined)
      })
    ]);
    const issues = findConnectorTypeIssues(registry, {
      connectorType: "two_hosts",
      settings: {},
      authScheme: "bearer",
      credentialMode: "shared",
      operations: [{ name: "file_it", effect: "changing", exposure: ["agent"], enabled: true }]
    });
    expect(issues).toEqual([
      { message: "This sign-in is read-only", path: ["operations", 0, "name"] }
    ]);
  });

  it("takes a personal sign-in only on a type that declares it, and tells the refusal the mode", () => {
    const modes: string[] = [];
    const personal = (personalSignIn?: true) =>
      findConnectorTypeIssues(
        createConnectorTypeRegistry([
          type({
            authSchemes: ["oauth"],
            ...(personalSignIn ? { personalSignIn } : {}),
            operationRefusal: (_name, _settings, mode) => {
              modes.push(mode);
              return undefined;
            }
          })
        ]),
        {
          connectorType: "two_hosts",
          settings: {},
          authScheme: "oauth",
          credentialMode: "user",
          operations: [{ name: "file_it", effect: "changing", exposure: ["agent"], enabled: true }]
        }
      );
    expect(personal()).toMatchObject([
      { message: expect.stringMatching(/^personal_oauth_required/u), path: ["credentialMode"] }
    ]);
    expect(personal(true)).toEqual([]);
    expect(modes).toEqual(["user", "user"]);
  });
});
