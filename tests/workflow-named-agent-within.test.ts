import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  asClientInstanceId,
  asUserId,
  createPlatformId,
  defineProvider,
  isWorkflowRunEnded,
  type CentralPolicySetting,
  type ConnectorCallScope,
  type ConnectorEventDefinition,
  type ConnectorOperationDescriptor,
  type JsonObject,
  type JsonValue
} from "@work-shape/catalyst-core";
import {
  DETERMINISTIC_CAPABILITIES,
  modelContentText,
  type ModelAdapterFactory,
  type ModelAdapterRequest,
  type ModelCompletion
} from "@work-shape/catalyst-model-provider";
import { connection, fixtureConnectorType } from "./support/connections";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import {
  createTestInstance,
  getTestConfig,
  getTestJobs,
  type TestInstance
} from "./support/test-instance";
import { createTestConfig } from "./support/fixtures";
import { required, waitUntil } from "./support/assertions";
import { withTestSql } from "./support/test-sql";

// AW-3: an agent step that names an agent, and a changing call its Workflow's publish confirms
// inside the container whose connector event started the run. The Connector type is a fake:
// it records what each call was narrowed to.

const CREATE = "connection.files.create_folder";
const OTHER = "connection.files.other";
const ECHO = "connection.files.echo";
const WORKFLOW = { kind: "workflow", name: "file-folders" };
const AGENT = "folder-helper";
const outputSchema = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false
};

interface Call {
  operation: string;
  callScope?: ConnectorCallScope;
}

const event: ConnectorEventDefinition = {
  name: "fixture.folder_added",
  subject: "folder",
  defaultQuietSeconds: 30,
  filterSchema: z.strictObject({ parent: z.string() }),
  payloadSchema: z.object({ folder: z.object({ id: z.string() }) }),
  contains: async () => true,
  poll: async () => ({ subjects: [], cursor: "cursor", hasMore: false }),
  inspect: async () => ({ exists: true, latestChangeAt: null, markerPresent: false, data: {} })
};

const grant = (path = "input.folder.id", step = "start"): JsonValue => ({
  operation: CREATE,
  within: { ref: { step, path } }
});

function manifest(
  overrides: {
    tools?: JsonValue[];
    agent?: string;
    triggers?: JsonValue[];
    /** The input field a loop around the agent step continues at. */
    continueAsNew?: string;
  } = {}
): JsonObject {
  const analyse: JsonObject = {
    id: "analyse",
    name: "Analyse",
    type: "agent",
    agent: overrides.agent ?? AGENT,
    instructions: "STEP-TASK-MARKER",
    inputSchema: { type: "object" },
    outputSchema,
    input: {}
  };
  return {
    id: WORKFLOW.name,
    name: "File folders",
    runAs: "workflow-runner",
    inputs: { type: "object" },
    outputs: outputSchema,
    tools: overrides.tools ?? [grant(), OTHER],
    steps: [
      {
        id: "start",
        name: "Start",
        type: "trigger",
        triggers: overrides.triggers ?? [
          {
            kind: "connector_event",
            connection: "files",
            event: event.name,
            filter: { parent: "root" }
          }
        ]
      },
      analyse,
      ...(overrides.continueAsNew === undefined
        ? []
        : [
            {
              id: "pages",
              name: "Pages",
              type: "loop",
              items: { step: "start", path: "input.items" },
              continueAsNew: { position: overrides.continueAsNew, after: 10 },
              steps: [{ ...analyse, id: "page" }]
            }
          ]),
      {
        id: "result",
        name: "Result",
        type: "output",
        input: { answer: { ref: { step: "analyse", path: "answer" } } }
      }
    ]
  };
}

let app: TestInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** What the scripted agent calls, in order, before it answers. */
type Script = readonly { toolName: string; input: JsonObject }[];

async function instance() {
  const calls: Call[] = [];
  const requests: ModelAdapterRequest[] = [];
  let script: Script = [];
  let jobsStarted = false;
  const createFolder: ConnectorOperationDescriptor = {
    name: "create_folder",
    description: "Creates a folder.",
    inputSchema: { type: "object" },
    proposedEffect: "changing",
    within: { kinds: ["folder"], does: { en: "create folders", de: "Ordner anlegen" } }
  };
  const answer = (request: ModelAdapterRequest): ModelCompletion => {
    requests.push(request);
    const done = request.messages.filter((message) => message.role === "tool").length;
    const next = script[done];
    return {
      text: next ? "" : '{"answer":"done"}',
      toolCalls: next
        ? [{ toolCallId: createPlatformId("toolcall"), toolName: next.toolName, input: next.input }]
        : [],
      sources: [],
      citations: [],
      usage: {
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
        source: "provider_reported",
        webSearchCallCount: 0
      }
    };
  };
  const provider = defineProvider({
    port: "models",
    type: "workflow-scripted",
    external: false,
    configSchema: z.object({}),
    create(): ModelAdapterFactory {
      return () => ({
        capabilities: () => ({ ...DETERMINISTIC_CAPABILITIES, streaming: false }),
        complete: async (request) => answer(request),
        async *stream(request) {
          yield { type: "completed", completion: answer(request) };
        }
      });
    },
    check: async () => ({ ok: true }),
    describe: () => ({})
  });
  const config = createTestConfig({
    developmentAuth: {
      enabled: true,
      defaultUserId: "user-1",
      users: [
        {
          id: "user-1",
          externalUserId: "user-1",
          displayLabel: "Owner",
          roles: ["superadmin"],
          permissionRefs: []
        }
      ]
    },
    tools: [],
    toolNames: [],
    modelBindings: [{ id: "small", providerId: "local", model: "small-model" }]
  });
  config.modules = {
    ...config.modules,
    workflows: { enabled: true },
    connections: { enabled: true },
    assetManagement: { enabled: true }
  };
  config.egress = {
    allow: [
      {
        protocol: "http" as const,
        host: "127.0.0.1",
        port: 45454,
        network: "private",
        cidrs: ["127.0.0.1/32"]
      }
    ]
  };
  config.infrastructure.models = { local: { provider: "workflow-scripted", model: "local" } };
  // Both changing operations ask for a confirmation: only `within` lets one run unattended.
  const policies: CentralPolicySetting[] = [
    { operation: CREATE, value: "confirm" },
    { operation: OTHER, value: "confirm" }
  ];
  app = await createTestInstance({
    config,
    env: {},
    tools: [],
    connectorTypes: [
      {
        ...fixtureConnectorType,
        discover: undefined,
        declared: undefined,
        target: () => ({ protocol: "http" as const, host: "127.0.0.1", port: 45454 }),
        events: [event],
        catalog: [
          createFolder,
          {
            name: "other",
            description: "Changes something.",
            inputSchema: { type: "object" },
            proposedEffect: "changing"
          },
          {
            name: "echo",
            description: "Returns its input.",
            inputSchema: { type: "object" },
            proposedEffect: "reading"
          }
        ],
        execute: async (operation, _input, context) => {
          calls.push({
            operation,
            ...(context.callScope ? { callScope: context.callScope } : {})
          });
          return { ok: true };
        }
      }
    ],
    capabilities: [{ name: "workflow-model", providers: [provider], create: () => ({}) }],
    operations: { centralPolicySettings: () => policies }
  });
  const t = app;
  const clientInstanceId = asClientInstanceId(getTestConfig(t).clientInstance.id);
  const principal = await t.stores.apiAccess.createServicePrincipal({
    clientInstanceId,
    name: "workflow-runner",
    displayLabel: "Workflow account"
  });
  await applyAtCurrentRevisions(t.stores.configAssets, {
    clientInstanceId,
    mutations: [
      {
        type: "upsert",
        kind: "connection",
        name: "files",
        config: connection("files", {
          settings: { url: "http://127.0.0.1:45454" },
          authScheme: "none",
          secretHandle: undefined,
          operations: ["create_folder", "other", "echo"].map((name) => ({
            name,
            effect: name === "echo" ? "reading" : "changing",
            exposure: ["agent"],
            enabled: true
          }))
        })
      },
      {
        type: "upsert",
        kind: "skill",
        name: "filing",
        config: {
          name: "filing",
          title: "Filing",
          description: "How folders are filed",
          content: "SKILL-CONTENT-MARKER"
        }
      },
      {
        type: "upsert",
        kind: "agent",
        name: AGENT,
        config: {
          name: AGENT,
          displayName: { en: "Folder helper", de: "Ordnerhilfe" },
          instructions: "AGENT-PERSONA-MARKER",
          modelBindingId: "small",
          toolNames: [ECHO],
          skillNames: ["filing"],
          initialPrompts: []
        }
      }
    ]
  });
  const owner = asUserId((await t.call("me.get")).json<{ id: string }>().id);
  const connectionAsset = required(
    await t.stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: "connection",
      name: "files"
    })
  );
  await t.stores.access.createGrant({
    clientInstanceId,
    holderKind: "service_principal",
    holderId: principal.id,
    action: "connection.use",
    effect: "allow",
    scopeKind: "asset",
    scopeId: connectionAsset.id,
    grantedBy: owner
  });
  const put = (definition: JsonObject, expectedRevision: number | null) =>
    t.call("assets.put", {
      params: WORKFLOW,
      payload: { expectedRevision, config: { name: WORKFLOW.name, manifest: definition } }
    });
  const revision = async () =>
    (await t.stores.configAssets.getConfigAsset({ clientInstanceId, ...WORKFLOW }))?.revision ??
    null;
  /** Saves and publishes the definition, and answers the publish's response. */
  const publish = async (definition: JsonObject = manifest()) => {
    const saved = await put(definition, await revision());
    expect(saved.statusCode, saved.body).toBe(200);
    return t.call("assets.publish", {
      params: WORKFLOW,
      payload: { revision: saved.json<{ revision: number }>().revision }
    });
  };
  /**
   * Starts a run with the event's payload as its input. `event` opens it as the connector
   * event's dispatch does: the run's trigger is the event, which a start by hand never is.
   */
  const run = async (
    steps: Script,
    options: { event?: boolean; test?: boolean; folder?: string } = {}
  ) => {
    script = steps;
    const input = { folder: { id: options.folder ?? "folder-1" } };
    const started = await t.call(options.test ? "workflows.test" : "workflows.start", {
      params: { workflow: WORKFLOW.name },
      payload: { input }
    });
    expect(started.statusCode, started.body).toBe(200);
    const runId = started.json<{ id: string }>().id;
    if (options.event)
      await withTestSql(
        (sql) => sql`update workflow_runs set trigger = 'connector_event' where id = ${runId}`
      );
    if (!jobsStarted) getTestJobs(t).start();
    jobsStarted = true;
    await waitUntil(async () => {
      const status = (await t.stores.workflowRuns.readRun({ clientInstanceId, id: runId }))?.status;
      return status !== undefined && isWorkflowRunEnded(status);
    }, "run ended");
    const listed = await t.call("workflows.list_step_runs", { params: { runId } });
    const step = required(
      listed
        .json<{
          items: Array<{ stepId: string; status: string; error?: { code: string } }>;
        }>()
        .items.find((item) => item.stepId === "analyse")
    );
    return step;
  };
  const question = async (params: { kind: string; name: string }) =>
    z
      .object({ publishQuestion: z.array(z.string()).optional() })
      .parse((await t.call("assets.get", { params })).json()).publishQuestion ?? [];
  return {
    t,
    clientInstanceId,
    principal,
    owner,
    calls,
    requests,
    put,
    publish,
    run,
    question,
    createFolder
  };
}

describe("an agent step that names an agent (AW-3)", () => {
  it("runs with the agent's instructions, skills and model, and the Workflow's tools only", async () => {
    const f = await instance();
    const published = await f.publish();
    expect(published.statusCode, published.body).toBe(200);
    const step = await f.run([{ toolName: "read_skill", input: { name: "filing" } }], {
      event: true
    });
    expect(step.status).toBe("done");
    const [first] = f.requests;
    const system = modelContentText(required(first).messages[0]?.content ?? "");
    expect(system.indexOf("AGENT-PERSONA-MARKER")).toBeGreaterThanOrEqual(0);
    expect(system.indexOf("AGENT-PERSONA-MARKER")).toBeLessThan(system.indexOf("STEP-TASK-MARKER"));
    expect(system).toContain("filing");
    expect(required(first).model).toBe("small-model");
    const offered = required(first).tools.map((tool) => tool.name);
    expect(offered).toContain(CREATE);
    expect(offered).toContain("read_skill");
    // The agent's own tool is not the step's.
    expect(offered).not.toContain(ECHO);
    // The skill is readable: its content came back to the model.
    const toolResult = f.requests
      .flatMap((request) => request.messages)
      .find((message) => message.role === "tool");
    expect(modelContentText(required(toolResult).content)).toContain("SKILL-CONTENT-MARKER");
    // The run records the revision it ran.
    const agent = required(
      await f.t.stores.configAssets.getConfigAsset({
        clientInstanceId: f.clientInstanceId,
        kind: "agent",
        name: AGENT
      })
    );
    const [agentRun] = await withTestSql(
      (sql) => sql`select agent_revision_id from agent_runs where workflow_step_run_id is not null`
    );
    expect(agentRun?.agent_revision_id).toBe(agent.activeRevisionId);
  });

  it("refuses at publish an agent that does not exist or that the account may not use", async () => {
    const f = await instance();
    const unknown = await f.publish(manifest({ agent: "nobody" }));
    expect(unknown.statusCode, unknown.body).toBe(422);
    expect(unknown.json()).toMatchObject({ error: { details: { reason: "agent_unavailable" } } });
    await f.t.stores.configAssets.setAgentUse({
      clientInstanceId: f.clientInstanceId,
      agentName: AGENT,
      use: "granted"
    });
    const limited = await f.publish();
    expect(limited.statusCode, limited.body).toBe(403);
    expect(limited.json()).toMatchObject({ error: { details: { action: "agent.use" } } });
  });
});

describe("a changing call narrowed to the event's container (AW-3)", () => {
  it("runs unattended inside the folder that started the run, and asks without `within`", async () => {
    const f = await instance();
    expect((await f.publish()).statusCode).toBe(200);
    const narrowed = await f.run([{ toolName: CREATE, input: { name: "Q1" } }], { event: true });
    expect(narrowed.status).toBe("done");
    expect(f.calls).toEqual([
      {
        operation: "create_folder",
        callScope: { within: [{ kind: "folder", id: "folder-1" }] }
      }
    ]);
    f.calls.length = 0;
    const unscoped = await f.run([{ toolName: OTHER, input: {} }], { event: true });
    expect(unscoped.error?.code).toBe("confirmation_unattended");
    expect(f.calls).toEqual([]);
  });

  it("grants nothing once the Connector type no longer declares the operation narrowable", async () => {
    const f = await instance();
    expect((await f.publish()).statusCode).toBe(200);
    // A release that drops the declaration after the publish: the type would ignore the scope.
    delete f.createFolder.within;
    const step = await f.run([{ toolName: CREATE, input: {} }], { event: true });
    expect(step.error?.code).toBe("confirmation_unattended");
    expect(f.calls).toEqual([]);
  });

  it("grants nothing to a run its event did not start", async () => {
    const f = await instance();
    expect((await f.publish()).statusCode).toBe(200);
    // A start by hand supplies its own input: the grant has nothing it may trust to narrow to,
    // and the agent is told why.
    await f.run([{ toolName: CREATE, input: {} }], { folder: "elsewhere" });
    expect(f.calls).toEqual([]);
    const toolResult = f.requests
      .flatMap((request) => request.messages)
      .find((message) => message.role === "tool");
    expect(modelContentText(required(toolResult).content)).toContain(
      "only in a run its event started"
    );
  });

  it("answers in a test run of the draft as its published run will", async () => {
    const f = await instance();
    const saved = await f.put(manifest(), null);
    expect(saved.statusCode, saved.body).toBe(200);
    // The grant confirms the call, which the test of a draft simulates as it simulates any
    // changing call (ADR-0031): nothing reaches the Connector type.
    const tested = await f.run([{ toolName: CREATE, input: {} }], { test: true, folder: "t-1" });
    expect(tested.status).toBe("done");
    const unscoped = await f.run([{ toolName: OTHER, input: {} }], { test: true });
    expect(unscoped.error?.code).toBe("confirmation_unattended");
    expect(f.calls).toEqual([]);
  });

  it("refuses a grant that is not narrowed to the event's container", async () => {
    const f = await instance();
    const refusals = [
      // Anything but the id of the event's container in the trigger's input.
      manifest({ tools: [grant("input.parent")] }),
      manifest({ tools: [grant("input.folder.id", "analyse")] }),
      // Another start beside the event.
      manifest({
        triggers: [
          {
            kind: "connector_event",
            connection: "files",
            event: event.name,
            filter: { parent: "root" }
          },
          { kind: "manual" }
        ]
      }),
      // An operation its Connector type does not let be narrowed.
      manifest({
        tools: [{ operation: OTHER, within: { ref: { step: "start", path: "input.folder.id" } } }]
      }),
      // A continuation that rewrites the field the grant reads.
      manifest({ continueAsNew: "folder" })
    ];
    for (const definition of refusals) {
      const saved = await f.put(definition, null);
      expect(saved.statusCode, saved.body).toBe(422);
      expect(saved.json()).toMatchObject({ error: { details: { reason: "within_invalid" } } });
    }
  });

  it("names the granted operations in the publish question of the Workflow and of its agent", async () => {
    const f = await instance();
    const saved = await f.put(manifest(), null);
    expect(saved.statusCode, saved.body).toBe(200);
    const workflowLines = await f.question(WORKFLOW);
    expect(workflowLines.join("\n")).toContain(
      "may create folders inside the folder that started the run, without asking"
    );
    expect(
      (
        await f.t.call("assets.publish", {
          params: WORKFLOW,
          payload: { revision: saved.json<{ revision: number }>().revision }
        })
      ).statusCode
    ).toBe(200);
    const agentLines = (await f.question({ kind: "agent", name: AGENT })).join("\n");
    expect(agentLines).toContain("“File folders” runs this agent unattended");
    expect(agentLines).toContain("may create folders inside the folder that started the run");
  });
});
