import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppError,
  createPlatformId,
  type ConversationId,
  CONNECTION_OUTPUT_FILE_MAX_BYTES,
  connectionCallReasonOf,
  type ConnectionWorkspaceFiles,
  type ConnectorOperationDescriptor,
  type WorkflowRunPrincipal
} from "@work-shape/catalyst-core";
import { createConnectionWorkspaceFiles } from "@work-shape/catalyst-client-assembly";
import { required } from "./support/assertions";
import { setupAccessInstance } from "./support/access-instance";
import {
  agentOrigin,
  DEFAULT_LIMITS,
  fixtureOn,
  operationOf,
  type ConnectionOperationsFixture
} from "./support/connection-operations";
import { createWorkspaceHarness, encode } from "./support/workspace-tools-harness";

// An operation that `producesFiles` saves a file into the calling conversation's execution
// workspace. The type is handed a saver; the bytes never enter the result, the run or the audit.

const fetching: ConnectorOperationDescriptor = {
  name: "fetch_file",
  description: "Saves a file of the outside system.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  proposedEffect: "reading",
  producesFiles: true
};
const OPERATION = "connection.crm.fetch_file";
const CONTENT = "the file's bytes";

async function setup() {
  const t = await fixtureOn(setupAccessInstance, { catalog: [fetching] });
  const assetId = await t.seed("crm", { operations: [operationOf("fetch_file")] });
  await t.grant(t.kai.id, "connection.use", { assetId });
  t.state.agentTools.set("assistant", [OPERATION]);
  t.setBehaviour(async (_operation, _input, context) => {
    const saved = await context.outputFiles?.save({
      name: "report.pdf",
      mediaType: "application/pdf",
      bytes: encode(CONTENT)
    });
    return { path: saved?.path ?? null };
  });
  return t;
}

function withPort(t: ConnectionOperationsFixture, port: ConnectionWorkspaceFiles | undefined) {
  if (port) t.sourceDeps.workspaceFiles = port;
  else delete t.sourceDeps.workspaceFiles;
}

const call = (t: ConnectionOperationsFixture, origin = agentOrigin(OPERATION)) =>
  t.invoke(t.kai, OPERATION, {}, { origin });

afterEach(() => {
  vi.restoreAllMocks();
});

/** Room for the call's own store reads before the connector, so the deadline meets the save. */
const DEADLINE_MS = 300;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A port that keeps what it saved by path and version, and removes only a version it gave. */
function keepingPort(options: { saveMs?: number } = {}) {
  const kept = new Map<string, string>();
  const pending: Promise<unknown>[] = [];
  let count = 0;
  const port: ConnectionWorkspaceFiles = {
    save(_actor, _ref, file) {
      const saving = (async () => {
        await sleep(options.saveMs ?? 0);
        count += 1;
        const path = file.replaces ?? `inputs/${String(count)}-${file.name}`;
        const version = `v${String(count)}`;
        kept.set(path, version);
        return { path, byteSize: file.bytes.byteLength, version };
      })();
      pending.push(saving.catch(() => undefined));
      return saving;
    },
    remove(_ref, file) {
      const removing = (async () => {
        await sleep(0);
        if (kept.get(file.path) === file.version) kept.delete(file.path);
      })();
      pending.push(removing);
      return removing;
    }
  };
  const settled = async () => {
    // A removal can start once a save settles; wait until nothing new starts.
    for (let seen = -1; seen !== pending.length;) {
      seen = pending.length;
      await Promise.all(pending);
      await sleep(10);
    }
  };
  return { port, kept, settled };
}

describe("a file a Connection operation saves", () => {
  it("is saved through the port, and the result and the run hold only its path", async () => {
    const t = await setup();
    const save = vi.fn<ConnectionWorkspaceFiles["save"]>(() =>
      Promise.resolve({ path: "inputs/report.pdf", byteSize: CONTENT.length, version: "v1" })
    );
    const remove = vi.fn<ConnectionWorkspaceFiles["remove"]>();
    withPort(t, { save, remove });

    const outcome = await call(t);

    expect(outcome.result).toMatchObject({
      status: "done",
      output: { path: "inputs/report.pdf" }
    });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ id: t.kai.id }),
      { conversationId: "conv_test", operation: OPERATION },
      { name: "report.pdf", mediaType: "application/pdf", bytes: encode(CONTENT) }
    );
    expect(JSON.stringify(await t.runs())).not.toContain(CONTENT);
    expect(remove).not.toHaveBeenCalled();
  });

  // Fails without the change: the save the deadline overtook went on, and its file stayed in
  // the workspace of a call that failed, under a path nobody was told.
  it("is removed when the call's deadline passes while it is saved", async () => {
    const t = await setup();
    t.state.limits = { ...DEFAULT_LIMITS, callTimeoutMs: DEADLINE_MS };
    const { port, kept, settled } = keepingPort({ saveMs: DEADLINE_MS + 300 });
    const save = vi.spyOn(port, "save");
    withPort(t, port);

    expect((await t.failure(call(t))).reason).toBe("upstream_timeout");
    // The save had begun before the deadline, and wrote its file after it.
    expect(save).toHaveBeenCalledTimes(1);
    await settled();

    expect([...kept.keys()]).toEqual([]);
  });

  it("is removed when the call fails after it was saved, and kept when it succeeds", async () => {
    const t = await setup();
    t.state.limits = { ...DEFAULT_LIMITS, callTimeoutMs: DEADLINE_MS };
    const { port, kept, settled } = keepingPort();
    withPort(t, port);
    let savedInTime = false;
    t.setBehaviour(async (_operation, _input, context) => {
      await context.outputFiles?.save({ name: "report.pdf", bytes: encode(CONTENT) });
      savedInTime = true;
      await sleep(DEADLINE_MS + 300);
      return {};
    });

    expect((await t.failure(call(t))).reason).toBe("upstream_timeout");
    // The file was saved before the deadline, and the failed call removed it.
    expect(savedInTime).toBe(true);
    await settled();
    expect([...kept.keys()]).toEqual([]);

    t.state.limits = DEFAULT_LIMITS;
    t.setBehaviour(async (_operation, _input, context) => {
      const saved = await context.outputFiles?.save({ name: "report.pdf", bytes: encode(CONTENT) });
      return { path: saved?.path ?? null };
    });
    const outcome = await call(t);
    await settled();
    expect(outcome.result).toMatchObject({
      status: "done",
      output: { path: "inputs/2-report.pdf" }
    });
    expect([...kept.keys()]).toEqual(["inputs/2-report.pdf"]);
  });

  it("is refused once the deadline passed, so a type that ignores it saves nothing", async () => {
    const t = await setup();
    t.state.limits = { ...DEFAULT_LIMITS, callTimeoutMs: DEADLINE_MS };
    const { port, kept, settled } = keepingPort();
    const save = vi.spyOn(port, "save");
    withPort(t, port);
    let late: (reason: unknown) => void = () => undefined;
    const lateReason = new Promise((resolve) => {
      late = resolve;
    });
    t.setBehaviour(async (_operation, _input, context) => {
      await sleep(DEADLINE_MS + 200);
      late(
        await context.outputFiles
          ?.save({ name: "report.pdf", bytes: encode(CONTENT) })
          .catch((error: unknown) => connectionCallReasonOf(error))
      );
      return {};
    });

    expect((await t.failure(call(t))).reason).toBe("upstream_timeout");
    expect(await lateReason).toBe("upstream_timeout");
    await settled();

    expect(save).not.toHaveBeenCalled();
    expect([...kept.keys()]).toEqual([]);
  });

  it("is refused before the type runs outside an agent's conversation or without a port", async () => {
    const t = await setup();
    const save = vi.fn<ConnectionWorkspaceFiles["save"]>();
    withPort(t, { save, remove: vi.fn() });
    expect((await t.failure(call(t, { kind: "cli" }))).reason).toBe("output_file_unavailable");
    withPort(t, undefined);
    expect((await t.failure(call(t))).reason).toBe("output_file_unavailable");
    expect(t.executed).toEqual([]);
    expect(t.sequence).not.toContain("check egress");
    expect(save).not.toHaveBeenCalled();
  });

  it("is refused over 50 MiB before the port sees it", async () => {
    const t = await setup();
    const save = vi.fn<ConnectionWorkspaceFiles["save"]>();
    withPort(t, { save, remove: vi.fn() });
    t.setBehaviour(async (_operation, _input, context) => {
      await context.outputFiles?.save({
        name: "big.bin",
        bytes: new Uint8Array(CONNECTION_OUTPUT_FILE_MAX_BYTES + 1)
      });
      return {};
    });
    expect((await t.failure(call(t))).reason).toBe("output_file_too_large");
    expect(save).not.toHaveBeenCalled();
  });

  it("takes a free path from its name in the workspace, replaces on a retry, and keeps within its room", async () => {
    const harness = await createWorkspaceHarness({ limits: { maxWorkspaceBytes: 64 } });
    const port = createConnectionWorkspaceFiles({
      clientInstanceId: harness.clientInstanceId,
      stores: harness.store,
      workspace: harness.service
    });
    const actor = harness.context.user;
    const ref = { conversationId: harness.conversation.id, operation: OPERATION };
    const file = { name: "Q3 report.pdf", mediaType: "application/pdf", bytes: encode("one") };

    expect(await port.save(actor, ref, file)).toMatchObject({
      path: "inputs/Q3-report.pdf",
      byteSize: 3
    });
    // The same name again never replaces a file; the retry of an attempt does.
    expect((await port.save(actor, ref, file)).path).toBe("inputs/Q3-report-1.pdf");
    expect(
      (
        await port.save(actor, ref, {
          ...file,
          bytes: encode("two"),
          replaces: "inputs/Q3-report-1.pdf"
        })
      ).path
    ).toBe("inputs/Q3-report-1.pdf");
    const opened = await harness.service.openFile({
      clientInstanceId: harness.clientInstanceId,
      conversationId: harness.conversation.id,
      path: "inputs/Q3-report-1.pdf"
    });
    expect(new TextDecoder().decode(await opened?.read())).toBe("two");
    const workspace = await harness.store.executionWorkspaces.getExecutionWorkspaceForConversation({
      clientInstanceId: harness.clientInstanceId,
      conversationId: harness.conversation.id
    });
    const files = await harness.store.executionWorkspaces.listWorkspaceFiles({
      clientInstanceId: harness.clientInstanceId,
      workspaceId: required(workspace).id
    });
    const saved = files.map(({ path, mimeType, metadata }) => ({ path, mimeType, metadata }));
    expect(saved.sort((a, b) => a.path.localeCompare(b.path))).toMatchObject([
      {
        path: "inputs/Q3-report-1.pdf",
        mimeType: "application/pdf",
        metadata: { source: OPERATION }
      },
      { path: "inputs/Q3-report.pdf", mimeType: "application/pdf", metadata: { source: OPERATION } }
    ]);

    const refused: unknown = await port
      .save(actor, ref, { name: "big.bin", bytes: new Uint8Array(64) })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(AppError);
    expect(connectionCallReasonOf(refused)).toBe("output_file_too_large");
  });

  it("removes a saved file from the workspace, but not one saved over since", async () => {
    const harness = await createWorkspaceHarness();
    const port = createConnectionWorkspaceFiles({
      clientInstanceId: harness.clientInstanceId,
      stores: harness.store,
      workspace: harness.service
    });
    const actor = harness.context.user;
    const ref = { conversationId: harness.conversation.id, operation: OPERATION };
    const paths = async () => {
      const workspace =
        await harness.store.executionWorkspaces.getExecutionWorkspaceForConversation({
          clientInstanceId: harness.clientInstanceId,
          conversationId: harness.conversation.id
        });
      const files = await harness.store.executionWorkspaces.listWorkspaceFiles({
        clientInstanceId: harness.clientInstanceId,
        workspaceId: required(workspace).id
      });
      return files.map(({ path }) => path).sort();
    };

    const first = await port.save(actor, ref, { name: "a.pdf", bytes: encode("one") });
    const other = await port.save(actor, ref, { name: "b.pdf", bytes: encode("one") });
    const over = await port.save(actor, ref, {
      name: "b.pdf",
      bytes: encode("two"),
      replaces: other.path
    });
    expect(over.version).not.toBe(other.version);

    await port.remove(ref, first);
    // What the earlier save wrote at the path is gone already; the file saved over it stays.
    await port.remove(ref, other);
    expect(await paths()).toEqual(["inputs/b.pdf"]);
    await port.remove(ref, over);
    expect(await paths()).toEqual([]);
  });

  it("never gives two saves of one name side by side the same path", async () => {
    // A slow listing lets both saves look before either writes, as two subagents' downloads can.
    const harness = await createWorkspaceHarness({
      serviceStore: (store) => ({
        ...store,
        executionWorkspaces: new Proxy(store.executionWorkspaces, {
          get(target, property) {
            const value = Reflect.get(target, property) as unknown;
            if (property !== "listWorkspaceFiles" || typeof value !== "function") return value;
            return async (...args: unknown[]) => {
              const files: unknown = await Reflect.apply(value, target, args);
              await new Promise((resolve) => setTimeout(resolve, 25));
              return files;
            };
          }
        })
      })
    });
    const port = createConnectionWorkspaceFiles({
      clientInstanceId: harness.clientInstanceId,
      stores: harness.store,
      workspace: harness.service
    });
    const ref = { conversationId: harness.conversation.id, operation: OPERATION };
    const file = { name: "Expose.pdf", bytes: encode("one") };

    const saved = await Promise.all([
      port.save(harness.context.user, ref, file),
      port.save(harness.context.user, ref, file)
    ]);
    expect(saved.map(({ path }) => path).sort()).toEqual([
      "inputs/Expose-1.pdf",
      "inputs/Expose.pdf"
    ]);
  });

  it("in a Workflow agent step's thread lands only in the workspace the step has, also in a test run", async () => {
    // A test run's step calls as the person testing. Its download must land where the published
    // Workflow's run would, and be refused where that run would be: a step without
    // `workspace: true` has no workspace, and the call makes none.
    const harness = await createWorkspaceHarness();
    const { clientInstanceId, store } = harness;
    const tester = harness.context.user;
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
    const stepThread = async (testedBy?: typeof tester) =>
      (
        await store.childAgentRuns.startWorkflowAgentRun({
          clientInstanceId,
          runId: principal.workflowRunId,
          stepRunId: `wfsr_${globalThis.crypto.randomUUID()}`,
          agentName: "assistant",
          principal,
          ...(testedBy ? { tester: testedBy } : {}),
          task: "Fetch the report",
          title: "Fetch",
          correlationId: "corr_step_thread",
          retainedUntil: "2026-07-29T00:00:00.000Z"
        })
      ).conversationId;
    const port = createConnectionWorkspaceFiles({
      clientInstanceId,
      stores: store,
      workspace: harness.service
    });
    const file = { name: "report.pdf", bytes: encode("one") };
    const reasonOf = (saving: Promise<unknown>) =>
      saving.then(
        () => undefined,
        (error: unknown) => connectionCallReasonOf(error)
      );
    const workspaceOf = (conversationId: ConversationId) =>
      store.executionWorkspaces.getExecutionWorkspaceForConversation({
        clientInstanceId,
        conversationId
      });

    // A step without a workspace: the person testing and the run's principal are refused alike,
    // and no workspace is made.
    const tested = await stepThread(tester);
    const live = await stepThread();
    for (const [actor, conversationId] of [
      [tester, tested],
      [principal, live]
    ] as const) {
      expect(await reasonOf(port.save(actor, { conversationId, operation: OPERATION }, file))).toBe(
        "output_file_unavailable"
      );
      expect(await workspaceOf(conversationId)).toBeUndefined();
    }

    // A step with `workspace: true` has its workspace before its first turn: the download lands
    // in it for the person testing as for the run.
    for (const [actor, conversationId, ownerUserId] of [
      [tester, tested, tester.id],
      [principal, live, principal.id]
    ] as const) {
      const staged = await store.executionWorkspaces.ensureExecutionWorkspace({
        clientInstanceId,
        conversationId,
        ownerUserId
      });
      expect(await port.save(actor, { conversationId, operation: OPERATION }, file)).toMatchObject({
        path: "inputs/report.pdf",
        byteSize: 3
      });
      expect((await workspaceOf(conversationId))?.id).toBe(staged.id);
    }

    // A conversation that does not exist is refused.
    expect(
      await reasonOf(
        port.save(tester, { conversationId: "conv_missing", operation: OPERATION }, file)
      )
    ).toBe("output_file_unavailable");
  });
});
