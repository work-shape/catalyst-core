import {
  AppError,
  CONNECTION_ASSET_KIND,
  DATA_STORE_OPERATION_PREFIX,
  KNOWLEDGE_OPERATION_PREFIX,
  WORKFLOW_ASSET_KIND,
  WORKFLOW_OPERATION_PREFIX,
  WORKFLOW_OUTSIDE_TRIGGER,
  answersOutsideClient,
  isAuthenticatedServicePrincipal,
  isOutsideCall,
  parseConnectionOperationName,
  type AuthenticatedIdentity,
  type ClientInstanceId,
  type ConfigAssetStore,
  type AgentRunId,
  type OperationOrigin,
  type PlatformStores,
  type WorkflowDataSource,
  type WorkflowManifest,
  type WorkflowRun,
  type WorkflowRunId,
  type WorkflowStepRun
} from "@work-shape/catalyst-core";
import { z } from "zod";
import { indexWorkflowSteps, parseWorkflowManifest } from "./definition";
import { WORKFLOW_OUTSIDE_NOT_EXPOSED } from "./definition-issue";
import {
  workflowDefinitionPages,
  workflowDefinitionRefusal,
  type WorkflowDefinitionRevision,
  type WorkflowDefinitionSource
} from "./definition-source";
import { workflowOperationNames } from "./needed-rights";
import { asCaller, mergeDataSources, keptDataSources } from "./run-data-sources";

// A Workflow started from outside (an API key, a Service Principal's credential, the CLI or
// the platform MCP server) answers a computer the instance does not control. Its run acts as
// its own principal under exposure `workflow`, so without this rule a Workflow would hand a key
// what a Connection's admin kept from outside clients: the Connection's data would be laundered
// through the Workflow (connections-and-secrets.md, Exposure to outside clients).
//
// The rule: a Workflow is started from outside only where its trigger says `outside`, and only
// while every Connection operation a run of it may call, through a child Workflow too, is
// exposed to `outside`. The Connection's admin stays the one who decides whether its data
// leaves the instance; the Workflow's publisher decides only whether the Workflow does.
//
// Two gates apply it: `admitWorkflowStart`, which every start asks, and the publish checks
// (`workflowOutsideSwitchRefusal`, `workflowPublishReachRefusal`), an early warning to the
// publisher. The start is the boundary.

/** Whether the definition's trigger lets an outside client start it. */
function startsFromOutside(manifest: Pick<WorkflowManifest, "steps">): boolean {
  const [trigger] = manifest.steps;
  return (
    trigger?.type === "trigger" &&
    trigger.triggers.some(({ kind }) => kind === WORKFLOW_OUTSIDE_TRIGGER)
  );
}

/**
 * Whether a publish is a signed-in person's act: a person in the app, an agent in their chat or
 * a session an embedding host issued for them. Not a personal API key (nor an actor rebuilt for
 * one, as its Inbox confirmation is), a Service Principal's credential or a run.
 */
function publishesAsPerson(actor: AuthenticatedIdentity): boolean {
  return !isAuthenticatedServicePrincipal(actor) && !isOutsideCall(actor, { kind: "user" });
}

/** The reason a publish of a Workflow outside clients may start is refused to a credential. */
export const WORKFLOW_OUTSIDE_SWITCH_PERSON_ONLY = "outside_switch_person_only";

/**
 * The refusal of a publish of a revision outside clients may start, made by a credential: a
 * personal API key (from the CLI, `config push --publish`, an App published with it, or its
 * person's Inbox confirmation of such a call), a Service Principal's credential or a run.
 * Nothing for a person signed in to Catalyst, an agent in their chat included, or for a
 * revision with the switch off, so a key turns the switch off as it publishes anything else.
 *
 * A key's publish with the switch on is refused even where the published revision has it on
 * already: the new revision could read a Data Store that a scheduled Workflow the key also
 * published fills from a Connection kept from outside clients, and Data Stores count as open
 * (connections-and-secrets.md, Workflows started from outside).
 */
export function workflowOutsideSwitchRefusal(
  manifest: Pick<WorkflowManifest, "id" | "steps">,
  actor: AuthenticatedIdentity
): AppError | undefined {
  if (!startsFromOutside(manifest) || publishesAsPerson(actor)) return undefined;
  return new AppError(
    "FORBIDDEN",
    `The Workflow '${manifest.id}' can be started by outside clients, so only a person signed in to Catalyst publishes it: publish it in Catalyst, or turn off starts by outside clients (CLI, MCP) in its settings before publishing it with an API key`,
    { reason: WORKFLOW_OUTSIDE_SWITCH_PERSON_ONLY, workflow: manifest.id },
    { exposeMessage: true }
  );
}

/**
 * What keeps a run of the definition from answering an outside client: a Connection whose
 * operation it calls is not exposed to `outside`, a Knowledge Base it reads (its documents may
 * come from a Connection, directly or through a Workflow), a child Workflow that is not
 * published, or any other operation it calls. Each is named once.
 */
interface WorkflowOutsideBlocker {
  kind: "connection" | "knowledge_base" | "workflow" | "operation";
  name: string;
}

/**
 * The operations a run started from outside may call besides Connection operations and child
 * starts, each asked below: a Data Store's (the publisher's data, under the
 * switch the publisher turns on) and sending mail (nothing comes back). Every other name is
 * closed, so an operation added later is closed until it is named here.
 */
const OPEN_OPERATION_PREFIXES = [DATA_STORE_OPERATION_PREFIX] as const;
const OPEN_OPERATIONS = new Set(["mail.send"]);

const alwaysOpen = (name: string) =>
  OPEN_OPERATIONS.has(name) || OPEN_OPERATION_PREFIXES.some((prefix) => name.startsWith(prefix));

const connectionExposureSchema = z.object({
  operations: z.array(z.object({ name: z.string(), exposure: z.array(z.string()) }))
});

/** `workflow.<id>.start`: the id of the Workflow it starts, or nothing for any other name. */
function startedWorkflow(name: string): string | undefined {
  const match = /^workflow\.([a-z][a-z0-9_-]{0,62})\.start$/u.exec(name);
  return name.startsWith(WORKFLOW_OPERATION_PREFIX) ? match?.[1] : undefined;
}

interface PublishReach {
  id: string;
  operations: Iterable<string>;
  children: Iterable<string>;
  /** The Connections whose events start it: what a run its own event starts reads. */
  events?: Iterable<string>;
  /**
   * Operations that were open when a run that may have called them started: one that is gone now
   * stays open.
   */
  openBefore?: ReadonlySet<string>;
}

/**
 * Starts by Workflow steps and by operations, including agent tools. With `events`, also the
 * Connections of its `connector_event` triggers: a run an event starts holds what the Connection
 * sent, and no event is exposed to outside clients. Only the Workflow a run is started for asks
 * this. A child's trigger never starts the run its parent started, and an outside client's start
 * reads no event.
 */
function workflowReach(
  definition: Pick<WorkflowManifest, "id" | "steps" | "tools">,
  events = false
): PublishReach {
  const children = new Set<string>();
  const connections = new Set<string>();
  for (const { step } of indexWorkflowSteps(definition).values()) {
    if (step.type === "workflow") children.add(step.workflow);
    if (events && step.type === "trigger")
      for (const trigger of step.triggers)
        if (trigger.kind === "connector_event") connections.add(trigger.connection);
  }
  const operations = [];
  for (const name of workflowOperationNames(definition)) {
    const child = startedWorkflow(name);
    if (child !== undefined) children.add(child);
    else operations.push(name);
  }
  return { id: definition.id, operations, children, events: connections };
}

/** `knowledge.<id>.<operation>`: the Knowledge Base any of its operations names. */
function knowledgeBaseOf(name: string): string | undefined {
  if (!name.startsWith(KNOWLEDGE_OPERATION_PREFIX)) return undefined;
  const [, knowledgeBase] = name.split(".");
  return knowledgeBase || undefined;
}

/**
 * Everything that keeps the published definition from answering an outside client, read now:
 * its operation steps, its agent steps' tools and its child Workflows' published revisions,
 * however deep. Empty where it may answer one.
 */
async function workflowOutsideBlockers(
  manifest: Pick<WorkflowManifest, "id" | "steps" | "tools">,
  deps: {
    clientInstanceId: ClientInstanceId;
    configAssets: Pick<ConfigAssetStore, "getConfigAsset">;
    definitions: Pick<WorkflowDefinitionSource, "read">;
  },
  events = false
): Promise<WorkflowOutsideBlocker[]> {
  return (await scanOutsideBlockers(workflowReach(manifest, events), deps)).blockers;
}

/** Keeps operation provenance internal: enforcement needs blockers, disclosure needs readers. */
async function scanOutsideBlockers(
  root: PublishReach,
  deps: Parameters<typeof workflowOutsideBlockers>[1]
) {
  const operationWorkflows = new Map<string, Set<string>>();
  /** The closed operations of Connections, whose blockers name the Connection alone. */
  const closedOperations = new Set<string>();
  const found = new Map<string, WorkflowOutsideBlocker>();
  const block = (kind: WorkflowOutsideBlocker["kind"], name: string) =>
    found.set(`${kind}\u0000${name}`, { kind, name });
  const seen = new Set<string>();
  const exposures = new Map<string, Promise<Map<string, readonly string[]> | undefined>>();
  const exposuresOf = (connection: string) => {
    let pending = exposures.get(connection);
    if (!pending) {
      pending = deps.configAssets
        .getConfigAsset({
          clientInstanceId: deps.clientInstanceId,
          kind: CONNECTION_ASSET_KIND,
          name: connection
        })
        .then((asset) => {
          if (!asset || asset.status !== "active" || asset.scope.kind !== "instance") return;
          const parsed = connectionExposureSchema.safeParse(asset.config);
          return parsed.success
            ? new Map(parsed.data.operations.map((entry) => [entry.name, entry.exposure]))
            : undefined;
        });
      exposures.set(connection, pending);
    }
    return pending;
  };

  async function visit(definition: PublishReach) {
    if (seen.has(definition.id)) return;
    seen.add(definition.id);
    for (const connection of definition.events ?? []) block("connection", connection);
    for (const name of definition.operations) {
      const operation = parseConnectionOperationName(name);
      if (operation) {
        // An operation that is gone or unreadable counts as closed: the rule never guesses open.
        const exposure = (await exposuresOf(operation.connection))?.get(operation.operation);
        if (exposure ? !exposure.includes("outside") : !definition.openBefore?.has(name)) {
          closedOperations.add(name);
          block("connection", operation.connection);
        }
        continue;
      }
      const knowledgeBase = knowledgeBaseOf(name);
      if (knowledgeBase !== undefined) {
        // A Knowledge Base's documents may come from a Connection's source or from a Workflow
        // that read one, kept in the Knowledge Base's own store where its definition does not
        // say: every operation of one is closed.
        block("knowledge_base", knowledgeBase);
        continue;
      }
      if (alwaysOpen(name)) continue;
      // An App's action (under `bridge`), an API operation that reads runs or sources as the
      // Workflow's account, a tool of the release: none is asked of `outside`, so all are closed.
      block("operation", name);
      const sources = operationWorkflows.get(name) ?? new Set<string>();
      sources.add(definition.id);
      operationWorkflows.set(name, sources);
    }
    for (const child of definition.children) {
      const revision = await deps.definitions.read(child, deps.configAssets);
      if (!revision) {
        block("workflow", child);
        continue;
      }
      await visit(workflowReach(revision.manifest));
    }
  }

  await visit(root);
  return { blockers: [...found.values()], operationWorkflows, closedOperations };
}

/**
 * The refusal of a start from outside that a blocker stops. It names no Connection: the caller
 * may use the Workflow and still not be one who may see the Connections it calls.
 */
function workflowOutsideRefusal(workflow: string): AppError {
  return new AppError(
    "FORBIDDEN",
    `The Workflow '${workflow}' reads data that is not exposed to outside clients, so it is not started from outside`,
    { reason: "no_grant", action: "connection_exposure:outside" },
    { exposeMessage: true }
  );
}

/** The refusal of a dataset input from outside whose run answers no outside client. */
export function workflowOutsideDatasetRefusal(): AppError {
  return new AppError(
    "FORBIDDEN",
    "The dataset comes from a run whose data is not exposed to outside clients",
    { reason: "no_grant", action: "connection_exposure:outside" },
    { exposeMessage: true }
  );
}

/** The refusal of a start from outside of a Workflow whose trigger does not admit one. */
function workflowNotOutsideRefusal(workflow: string): AppError {
  return new AppError(
    "CONFLICT",
    `The Workflow '${workflow}' is not started from outside: whoever may publish it turns on starts by outside clients in its settings`,
    { reason: "no_outside_trigger" },
    { exposeMessage: true }
  );
}

/** Who reads a refusal: what the publisher may read, by kind and name. */
type OutsideReader = Parameters<typeof workflowOutsideBlockers>[1] & {
  readable(
    kind: Exclude<WorkflowOutsideBlocker["kind"], "operation">,
    name: string
  ): Promise<boolean>;
};

/**
 * What blocks the definition from answering an outside client, in words for its publisher.
 * Assets are named only where the publisher may read them (`readable`), operations only where
 * the publisher may read a definition that names them. All others are counted. Empty where
 * nothing blocks it.
 */
async function outsideBlockerParts(root: PublishReach, deps: OutsideReader): Promise<string[]> {
  const { blockers, operationWorkflows } = await scanOutsideBlockers(root, deps);
  if (blockers.length === 0) return [];
  const visible = await Promise.all(
    blockers.map(async (blocker) => {
      if (blocker.kind !== "operation") return deps.readable(blocker.kind, blocker.name);
      const sources = operationWorkflows.get(blocker.name) ?? new Set<string>();
      if (sources.has(root.id)) return true;
      return (await Promise.all([...sources].map((name) => deps.readable("workflow", name)))).some(
        Boolean
      );
    })
  );
  const parts: string[] = [];
  const labels = [
    ["connection", "Connection", "Connections"],
    ["knowledge_base", "Knowledge Base", "Knowledge Bases"],
    ["workflow", "unpublished child Workflow", "unpublished child Workflows"],
    ["operation", "operation", "operations"]
  ] as const;
  for (const [kind, one, many] of labels) {
    const named = blockers.filter((blocker, index) => blocker.kind === kind && visible[index]);
    const hidden = blockers.filter(
      (blocker, index) => blocker.kind === kind && !visible[index]
    ).length;
    if (named.length > 0) {
      parts.push(
        `the ${named.length === 1 ? one : many} ${named.map(({ name }) => `'${name}'`).join(", ")}`
      );
    }
    if (hidden > 0) {
      parts.push(
        hidden === 1
          ? `${kind === "operation" || kind === "workflow" ? "an" : "a"} ${one} you may not read`
          : `${hidden} ${many} you may not read`
      );
    }
  }
  return parts;
}

/** Why a credential's App or Workflow is refused at publish or use. */
export const WORKFLOW_REACH_PERSON_ONLY = "reach_person_only";

/** What a publish reads to name what blocks a Workflow: the publisher's view, and every Workflow. */
export type WorkflowPublishReader = OutsideReader & {
  definitions: Pick<WorkflowDefinitionSource, "read" | "list">;
};

/** The kinds whose publish by a credential is held to their reach, by the word a refusal uses. */
const CREDENTIAL_PUBLISH_SUBJECTS = { workflow: "Workflow", app: "App" } as const;

// Workflow ids key both cycle detection and operation disclosure. An App can have the
// same name as a Workflow it starts and must never stand in for that Workflow.
function appRoot(reach: PublishReach): PublishReach {
  return { ...reach, id: `app:${reach.id}` };
}

/** An unreadable child closes the App without disclosing the child's diagnostics. */
async function appReachClosed(
  reach: PublishReach,
  deps: Parameters<typeof workflowOutsideBlockers>[1]
): Promise<boolean> {
  const { blockers } = await scanOutsideBlockers(appRoot(reach), {
    ...deps,
    definitions: {
      async read(id, assets) {
        try {
          return await deps.definitions.read(id, assets);
        } catch (error) {
          if (error instanceof AppError) return undefined;
          throw error;
        }
      }
    }
  });
  return blockers.length > 0;
}

/** A caller may use the App without being allowed to see any of its dependencies. */
export async function credentialAppUseRefusal(
  reach: PublishReach,
  deps: Parameters<typeof workflowOutsideBlockers>[1]
): Promise<AppError | undefined> {
  if (!(await appReachClosed(reach, deps))) return undefined;
  return new AppError(
    "CONFLICT",
    `The App '${reach.id}' was published with an API key or a technical account and now reads data that is not exposed to outside clients. To use it with this data, have a person signed in to Catalyst publish it again.`,
    { reason: WORKFLOW_REACH_PERSON_ONLY, app: reach.id },
    { exposeMessage: true }
  );
}

/** A credential may publish only revisions whose entire reach is open to outside clients. */
export async function credentialPublishReachRefusal(
  subject: { kind: keyof typeof CREDENTIAL_PUBLISH_SUBJECTS; name: string },
  reach: PublishReach,
  actor: AuthenticatedIdentity,
  deps: OutsideReader
): Promise<AppError | undefined> {
  if (publishesAsPerson(actor)) return undefined;
  const root = subject.kind === "app" ? appRoot(reach) : reach;
  const parts = await outsideBlockerParts(root, deps);
  if (!parts.length) return undefined;
  const label = CREDENTIAL_PUBLISH_SUBJECTS[subject.kind];
  return new AppError(
    "FORBIDDEN",
    `The ${label} '${subject.name}' reads data that is not exposed to outside clients (${parts.join("; ")}), so only a person signed in to Catalyst publishes it: publish it in Catalyst, or have the operations it calls exposed to outside clients on the Connection's page`,
    { reason: WORKFLOW_REACH_PERSON_ONLY, [subject.kind]: subject.name },
    { exposeMessage: true }
  );
}

/**
 * What a publish of the revision is refused for by its reach, an early warning ahead of the
 * start gate, which asks again since a Connection or a child changes later. Assets and callers
 * are named only where the publisher may read them; the others are counted.
 *
 * 1. A revision outside clients may start that reads data not exposed to them, whoever
 *    publishes it (`outside_not_exposed`).
 * 2. A credential's publish (a personal API key, a Service Principal's credential or a run, as
 *    `workflowOutsideSwitchRefusal` names them) of a revision whose reach, child Workflows
 *    included, is closed to outside clients, whatever its switch says: it can read a
 *    Connection kept from outside clients or a Knowledge Base and copy it into a Data Store an
 *    outside Workflow reads, so publishing it is a signed-in person's act. A Connection whose
 *    event starts it counts too: no event is exposed to outside clients.
 * 3. A credential's publish of a Workflow that a live Workflow with a closed reach starts,
 *    directly or through others: that parent can hand it a closed Connection's data as input.
 */
export async function workflowPublishReachRefusal(
  manifest: Pick<WorkflowManifest, "id" | "steps" | "tools">,
  actor: AuthenticatedIdentity,
  deps: WorkflowPublishReader
): Promise<AppError | undefined> {
  const outside = startsFromOutside(manifest);
  const person = publishesAsPerson(actor);
  if (!outside && person) return undefined;
  if (outside) {
    const parts = await outsideBlockerParts(workflowReach(manifest), deps);
    if (parts.length) {
      const [trigger] = manifest.steps;
      return workflowDefinitionRefusal(manifest.id, [
        {
          code: WORKFLOW_OUTSIDE_NOT_EXPOSED,
          path: trigger ? `steps.${trigger.id}.triggers` : "steps",
          message: `Outside clients may start it, and it reads data they may not have: ${parts.join("; ")}. Expose the operations it calls to outside clients on the Connection's page, or turn off starts by outside clients`
        }
      ]);
    }
    if (person) return undefined;
  }
  const refusal = await credentialPublishReachRefusal(
    { kind: "workflow", name: manifest.id },
    workflowReach(manifest, true),
    actor,
    deps
  );
  return refusal ?? workflowCallerReachRefusal(manifest, deps);
}

/**
 * Every live Workflow that starts the one of this id, through any number of Workflows between,
 * each by its published revision: the Workflows whose runs may hand it their data as input.
 */
async function liveCallersOf(
  workflow: string,
  deps: Pick<OutsideReader, "configAssets"> & {
    definitions: Pick<WorkflowDefinitionSource, "read" | "list">;
  }
): Promise<WorkflowDefinitionRevision[]> {
  const startedBy = new Map<string, WorkflowDefinitionRevision[]>();
  for await (const page of workflowDefinitionPages(deps.definitions)) {
    for (const { id } of page) {
      let revision: WorkflowDefinitionRevision | undefined;
      try {
        revision = await deps.definitions.read(id, deps.configAssets);
      } catch (error) {
        // A published definition that cannot be read starts no run, so it hands nothing on.
        if (error instanceof AppError) continue;
        throw error;
      }
      if (!revision) continue;
      for (const child of workflowReach(revision.manifest).children) {
        startedBy.set(child, [...(startedBy.get(child) ?? []), revision]);
      }
    }
  }
  const callers = new Map<string, WorkflowDefinitionRevision>();
  const pending = [workflow];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const caller of startedBy.get(next) ?? []) {
      if (caller.manifest.id === workflow || callers.has(caller.manifest.id)) continue;
      callers.set(caller.manifest.id, caller);
      pending.push(caller.manifest.id);
    }
  }
  return [...callers.values()];
}

/**
 * The refusal of a credential's publish of a Workflow that a live Workflow with a reach closed
 * to outside clients starts, directly or through others: such a parent can read a Connection
 * kept from outside clients and pass what it read to this one as its input, which this one,
 * published by a key, could write to a Data Store an outside Workflow reads. Nothing where
 * every Workflow that starts it reaches only data open to outside clients.
 */
async function workflowCallerReachRefusal(
  manifest: Pick<WorkflowManifest, "id">,
  deps: WorkflowPublishReader
): Promise<AppError | undefined> {
  const closed: string[] = [];
  for (const caller of await liveCallersOf(manifest.id, deps)) {
    if ((await workflowOutsideBlockers(caller.manifest, deps, true)).length > 0)
      closed.push(caller.manifest.id);
  }
  if (closed.length === 0) return undefined;
  const visible = await Promise.all(closed.map((name) => deps.readable("workflow", name)));
  const named = closed.filter((_, index) => visible[index]);
  const hidden = closed.length - named.length;
  const parts = [
    ...(named.length > 0
      ? [
          `the ${named.length === 1 ? "Workflow" : "Workflows"} ${named.map((name) => `'${name}'`).join(", ")}`
        ]
      : []),
    ...(hidden > 0
      ? [hidden === 1 ? "a Workflow you may not read" : `${hidden} Workflows you may not read`]
      : [])
  ];
  return new AppError(
    "FORBIDDEN",
    `The Workflow '${manifest.id}' is started by Workflows that read data not exposed to outside clients and may pass it on to it (${parts.join("; ")}), so only a person signed in to Catalyst publishes it: publish it in Catalyst`,
    { reason: WORKFLOW_REACH_PERSON_ONLY, workflow: manifest.id },
    { exposeMessage: true }
  );
}

/** The actions of the exact App revision that made a call, including a draft frame. */
export type AppReachReader = (input: {
  clientInstanceId: ClientInstanceId;
  configAssets: Pick<ConfigAssetStore, "getConfigAsset" | "getConfigAssetRevisionById">;
  name: string;
  revisionId: string;
}) => Promise<PublishReach | undefined>;

/** What a start asks of the revision it starts and its caller. */
interface StartReachDeps {
  appReach?: AppReachReader;
  clientInstanceId: ClientInstanceId;
  stores: Pick<
    PlatformStores,
    "agentRuns" | "configAssets" | "operationRuns" | "workflowNotices" | "workflowRuns"
  >;
  definitions: Pick<WorkflowDefinitionSource, "read">;
}

/** How deep a subagent may sit under the agent step that started it, and some to spare. */
const AGENT_RUN_DEPTH = 8;

/**
 * The Workflow run a call was made from, by its origin: a step of the run, or an agent step's
 * agent (or one of its subagents) acting in it. Nothing for a call no Workflow run made, such
 * as one of a person, an agent in their chat or an App.
 */
export async function workflowRunOfOrigin(
  origin: OperationOrigin,
  deps: Pick<StartReachDeps, "clientInstanceId" | "stores">
): Promise<WorkflowRunId | undefined> {
  const { clientInstanceId } = deps;
  if (origin.kind === "workflow") {
    const run = await deps.stores.workflowRuns.readRun({
      clientInstanceId,
      id: origin.workflowRunId
    });
    return run?.id;
  }
  if (origin.kind !== "agent") return undefined;
  let runId: AgentRunId | undefined = origin.agentRunId;
  for (let depth = 0; runId !== undefined && depth < AGENT_RUN_DEPTH; depth += 1) {
    const run = await deps.stores.agentRuns.getAgentRun({ clientInstanceId, runId });
    if (!run) return undefined;
    if (run.workflowStepRunId !== undefined) {
      const step = await deps.stores.workflowRuns.getStepRun({
        clientInstanceId,
        id: run.workflowStepRunId
      });
      return step?.runId;
    }
    runId = run.parentRunId;
  }
  return undefined;
}

type RunStarter = { kind: "run"; runId: WorkflowRunId } | Extract<WorkflowStarter, { kind: "app" }>;
type StarterHistory = Pick<
  WorkflowRun,
  | "id"
  | "starterRunId"
  | "starterApp"
  | "parentRunId"
  | "operationRunId"
  | "continuation"
  | "rerunOf"
>;

function recordedStarter(
  run: Pick<WorkflowRun, "starterRunId" | "starterApp" | "parentRunId">
): RunStarter | undefined {
  if (run.starterApp) {
    return { kind: "app", app: run.starterApp.name, revisionId: run.starterApp.revisionId };
  }
  const runId = run.starterRunId ?? run.parentRunId;
  return runId === undefined ? undefined : { kind: "run", runId };
}

/**
 * Each history keeps the run or App revision that started it. Older continuations may
 * have it only on their first history. Only that history names the original Operation
 * Run, a fallback for starts that predate the recorded starter while the call survives.
 */
async function resolveRunStarter(
  run: StarterHistory,
  deps: StartReachDeps
): Promise<RunStarter | undefined> {
  const recorded = recordedStarter(run);
  if (recorded) return recorded;
  let operationRunId = run.operationRunId;
  const first = run.continuation?.rootRunId;
  if (first !== undefined && first !== run.id) {
    const history = await deps.stores.workflowRuns.readRun({
      clientInstanceId: deps.clientInstanceId,
      id: first
    });
    if (history) {
      const starter = recordedStarter(history);
      if (starter) return starter;
      operationRunId ??= history.operationRunId;
    }
  }
  if (operationRunId === undefined) return undefined;
  const call = await deps.stores.operationRuns.get({
    clientInstanceId: deps.clientInstanceId,
    id: operationRunId
  });
  // A pruned legacy call with no recorded starter is indistinguishable from a
  // person's start.
  if (!call) return undefined;
  const { origin } = call;
  if (origin.kind === "app")
    return { kind: "app", app: origin.appName, revisionId: origin.appRevisionId };
  const starter = await workflowRunOfOrigin(origin, deps);
  return starter === undefined ? undefined : { kind: "run", runId: starter };
}

/**
 * Where the data a run is handed comes from: what started it, or an earlier run it takes over.
 * `held` stands for that run and every run whose data it holds (`listHeldRuns`): what it hands on
 * may be the result of a run on an earlier revision, which its own definition does not show.
 * `waived` marks the tests a test re-runs, whose own reach is not asked, as it was not when they
 * started.
 */
interface DataSource {
  from: { kind: "run"; runId: string } | Extract<WorkflowStarter, { kind: "app" }>;
  as: "app" | "starter" | "rerun" | "earlier";
  held?: boolean;
  waived?: boolean;
}

/** What started a run, and the run it re-runs, which only its first history names. */
async function runDataSources(run: StarterHistory, deps: StartReachDeps): Promise<DataSource[]> {
  const starter = await resolveRunStarter(run, deps);
  const first = run.continuation?.rootRunId;
  const history =
    first === undefined || first === run.id
      ? run
      : await deps.stores.workflowRuns.readRun({
          clientInstanceId: deps.clientInstanceId,
          id: first
        });
  const sources: DataSource[] = [];
  if (starter) sources.push({ from: starter, as: "starter", held: true });
  if (history?.rerunOf)
    sources.push({
      from: { kind: "run", runId: history.rerunOf.runId },
      as: "earlier",
      held: true
    });
  return sources;
}

/**
 * The first source that is closed to outside clients, or that starts or holds what is: nothing
 * where all of it is open. Runs are asked by the definition they started on, now: what a person
 * publishes later opens no run, and what a Connection's admin closes later closes one.
 */
async function closedDataSource(
  workflow: string,
  sources: readonly DataSource[],
  deps: StartReachDeps
): Promise<DataSource | undefined> {
  const { clientInstanceId, definitions, stores } = deps;
  const reader = { clientInstanceId, configAssets: stores.configAssets, definitions };
  const open = new Set<string>();
  const isOpen = async (
    run: Parameters<typeof runDefinition>[0] & Pick<WorkflowRun, "trigger">
  ) => {
    // A run its parent started holds no event of its own; the parent's are asked with it.
    const events = run.trigger !== "parent";
    const asked = `${run.definitionRevisionId}:${events}`;
    if (open.has(asked)) return true;
    const definition = await runDefinition(run, deps);
    if (!definition || (await workflowOutsideBlockers(definition, reader, events)).length > 0)
      return false;
    open.add(asked);
    return true;
  };

  const pending = [...sources];
  const seen = new Set<string>();
  for (let source = pending.shift(); source; source = pending.shift()) {
    const { from, held, waived } = source;
    if (from.kind === "app") {
      if (!from.app || !from.revisionId) return source;
      const reach = await deps.appReach?.({
        clientInstanceId,
        configAssets: stores.configAssets,
        name: from.app,
        revisionId: from.revisionId
      });
      if (!reach) return source;
      // The App of a direct start, or of a test re-run, has the started Workflow among its
      // actions: that one is left to the start's own-reach check, which a test waives.
      const children =
        source.as === "app" || waived
          ? [...reach.children].filter((child) => child !== workflow)
          : reach.children;
      if (await appReachClosed({ ...reach, children }, reader)) return source;
      continue;
    }
    const visit = `${from.runId}:${held === true}`;
    if (seen.has(visit)) continue;
    seen.add(visit);
    const ref = { clientInstanceId, id: from.runId };
    const run = await stores.workflowRuns.readRun(ref);
    if (!run) return source;
    const runs = held
      ? await stores.workflowRuns.listHeldRuns({ clientInstanceId, id: run.id })
      : [run];
    for (const one of runs) if (!waived && !(await isOpen(one))) return source;
    const next = await runDataSources(run, deps);
    // A test's steps link to other tests' runs unasked, so its re-run does not ask what started
    // those. What started the tests it re-runs follows from `runDataSources`.
    for (const one of held && !waived ? runs : []) {
      const starter = recordedStarter(one);
      if (starter) next.push({ from: starter, as: "starter" });
    }
    pending.push(
      ...next.map((found) => ({
        from: found.from,
        as: source.as === "starter" ? found.as : source.as,
        // What the runs above the started one hold is asked. What started a run they only took a
        // result from is asked by its definition alone: a schedule that links to the runs of its
        // last time would otherwise be asked back to its first.
        held: found.as === "earlier" || (source.as === "starter" && held && found.held),
        waived: waived && (found.as === "earlier" || found.from.kind === "app")
      }))
    );
  }
  return undefined;
}

/** Carry the resolved starter forward. A child already carries its parent separately. */
export async function workflowRunStarter(
  run: StarterHistory,
  deps: StartReachDeps
): Promise<Pick<WorkflowRun, "starterRunId" | "starterApp">> {
  if (run.parentRunId !== undefined) return {};
  const starter = await resolveRunStarter(run, deps);
  if (!starter) return {};
  return starter.kind === "run"
    ? { starterRunId: starter.runId }
    : { starterApp: { name: starter.app, revisionId: starter.revisionId } };
}

const manifestOfConfigSchema = z.object({ manifest: z.unknown() });

/**
 * The definition a run started on: the copy it keeps, or, once retention cleared that copy,
 * the revision it names, which never changes. A starter that ended long ago is still asked.
 */
async function runDefinition(
  run: Pick<WorkflowRun, "id" | "workflow" | "definitionRevisionId">,
  deps: StartReachDeps
): Promise<WorkflowManifest | undefined> {
  const { clientInstanceId } = deps;
  const kept = await deps.stores.workflowRuns.readRunDefinition({ clientInstanceId, id: run.id });
  if (kept) return kept;
  const revision = await deps.stores.configAssets.getConfigAssetRevisionById({
    clientInstanceId,
    kind: WORKFLOW_ASSET_KIND,
    name: run.workflow,
    revisionId: run.definitionRevisionId
  });
  const parsed = parseWorkflowManifest(
    manifestOfConfigSchema.safeParse(revision?.config).data?.manifest
  );
  return parsed.ok ? parsed.manifest : undefined;
}

const publishedByCredential = (
  deps: StartReachDeps,
  revision: Pick<WorkflowDefinitionRevision, "revisionId">
) =>
  deps.stores.workflowNotices.publishedByCredential({
    clientInstanceId: deps.clientInstanceId,
    revisionId: revision.revisionId
  });

/**
 * Who starts a run, as the start gate asks it:
 * - `outside`: an outside client (an API key, a Service Principal's credential, the CLI or the
 *   platform MCP server), with the run whose step or agent made the call where one did (an
 *   agent step's worker acting for a key).
 * - `run`: a run that hands it its data: by its `workflow` step (`child`, whose result comes
 *   back to the run), or by its operation step or an agent's tool (a run of its own whose
 *   result does not come back, and answers no key).
 * - `continuation`: the run that goes on as a new history (continue-as-new).
 * - `app`: the revision whose action made the call. A conversation Page names no App.
 * - `person`: a person by hand or an agent in their chat.
 * - `schedule`: nobody present: a schedule's due time, an event or a webhook. `event` says that
 *   the run holds what the event of a Connection sent.
 *
 * `test` waives only the started revision's own reach, never its caller's. `rerunOf` is the run
 * a re-run takes its input and step outputs from, whoever asks for the re-run, and `pinned` the
 * runs whose step outputs a test run takes (EW-10).
 */
export type WorkflowStarter = (
  | { kind: "outside"; runId?: string }
  | { kind: "run"; runId: string; child?: boolean; test?: boolean }
  | {
      kind: "continuation";
      run: StarterHistory &
        Pick<WorkflowRun, "rootRunId" | "mode" | "trigger" | "definitionRevisionId">;
    }
  | { kind: "app"; app?: string; revisionId: string; test?: boolean; outside?: boolean }
  | { kind: "person"; test?: boolean }
  | { kind: "schedule"; event?: true }
) & { rerunOf?: string; pinned?: readonly string[] };

/** What a start hands to the run, by what hands it over, and where it may come from. */
export interface HandedData {
  as: DataSource["as"] | "pinned";
  sources: WorkflowDataSource[];
}

/**
 * The sources of these operations. One of a Connection that is exposed to outside clients now is
 * marked `open`, so that it stays open once it is gone.
 */
async function operationSources(
  operations: Iterable<string>,
  deps: StartReachDeps
): Promise<WorkflowDataSource[]> {
  const names = [...new Set(operations)].filter((name) => !alwaysOpen(name));
  const { closedOperations } = await scanOutsideBlockers(
    { id: "", operations: names, children: [] },
    {
      clientInstanceId: deps.clientInstanceId,
      configAssets: deps.stores.configAssets,
      definitions: deps.definitions
    }
  );
  return names.map((name) => {
    const open = parseConnectionOperationName(name) && !closedOperations.has(name);
    return { kind: "operation", name, ...(open ? { open: true } : {}) };
  });
}

/** What an App may hand to a run of `workflow`: what it and the Workflows it starts read. */
async function appDataSources(
  workflow: string,
  starter: Extract<WorkflowStarter, { kind: "app" }>,
  deps: StartReachDeps
): Promise<WorkflowDataSource[]> {
  const { clientInstanceId, definitions, stores } = deps;
  const reach =
    starter.app === undefined
      ? undefined
      : await deps.appReach?.({
          clientInstanceId,
          configAssets: stores.configAssets,
          name: starter.app,
          revisionId: starter.revisionId
        });
  if (!reach) return [{ kind: "unknown" }];
  const operations = new Set(reach.operations);
  const seen = new Set([workflow]);
  // One that is not published has no run the App could read now.
  const read = (id: string) =>
    definitions.read(id, stores.configAssets).catch((error: unknown) => {
      if (error instanceof AppError) return undefined;
      throw error;
    });
  for (let next = [...reach.children]; next.length > 0;) {
    const unread = [...new Set(next)].filter((id) => !seen.has(id));
    for (const id of unread) seen.add(id);
    const children = (await Promise.all(unread.map(read))).flatMap((child) =>
      child ? [workflowReach(child.manifest)] : []
    );
    for (const child of children) for (const name of child.operations) operations.add(name);
    next = children.flatMap((child) => [...child.children]);
  }
  return operationSources(operations, deps);
}

/** The data a start hands to a run of `workflow`, as the runs and the App it comes from keep it. */
export async function handedData(
  workflow: string,
  starter: WorkflowStarter,
  deps: StartReachDeps
): Promise<HandedData[]> {
  const handed: HandedData[] = [];
  if (starter.kind === "continuation")
    handed.push({ as: "earlier", sources: await keptDataSources(starter.run.id, deps) });
  if (starter.kind === "app")
    handed.push({ as: "app", sources: await appDataSources(workflow, starter, deps) });
  if ((starter.kind === "run" || starter.kind === "outside") && starter.runId !== undefined)
    handed.push({ as: "starter", sources: asCaller(await keptDataSources(starter.runId, deps)) });
  if (starter.rerunOf !== undefined)
    handed.push({ as: "rerun", sources: await keptDataSources(starter.rerunOf, deps) });
  for (const runId of new Set(starter.pinned))
    handed.push({ as: "pinned", sources: await keptDataSources(runId, deps) });
  return handed;
}

/** What the run keeps from its start: the sources it is handed, and what it may read itself. */
export async function startDataSources(
  manifest: WorkflowManifest,
  starter: WorkflowStarter,
  handed: readonly HandedData[],
  deps: StartReachDeps
): Promise<WorkflowDataSource[]> {
  const { operations, events } = workflowReach(
    manifest,
    starter.kind === "schedule" && starter.event === true
  );
  const own: WorkflowDataSource[] = [
    ...(await operationSources(operations, deps)),
    ...[...(events ?? [])].map((connection) => ({ kind: "events" as const, connection }))
  ];
  const test = await startsTest(starter, deps);
  return mergeDataSources(
    test ? own.map((source) => ({ ...source, test: true as const })) : own,
    ...handed.map(({ sources }) => sources)
  );
}

/** Whether the start is that of a test: a child and a continuation are what their run is. */
async function startsTest(starter: WorkflowStarter, deps: StartReachDeps): Promise<boolean> {
  if (starter.kind === "continuation") return starter.run.mode === "test";
  if (starter.kind === "run" && starter.child === true) {
    const { clientInstanceId, stores } = deps;
    const parent = await stores.workflowRuns.readRun({ clientInstanceId, id: starter.runId });
    return parent?.mode === "test";
  }
  return "test" in starter && starter.test === true;
}

/** Whether any of the data may come from a source closed to outside clients now. */
async function holdsClosedData(
  sources: readonly WorkflowDataSource[],
  waivesTests: boolean,
  deps: StartReachDeps
): Promise<boolean> {
  const asked = sources.filter((source) => !(waivesTests && source.test));
  if (asked.some(({ kind }) => kind !== "operation")) return true;
  const operations = asked.flatMap((source) => (source.kind === "operation" ? [source] : []));
  const { blockers } = await scanOutsideBlockers(
    {
      id: "",
      operations: operations.map(({ name }) => name),
      children: [],
      openBefore: new Set(operations.flatMap(({ name, open }) => (open ? [name] : [])))
    },
    {
      clientInstanceId: deps.clientInstanceId,
      configAssets: deps.stores.configAssets,
      definitions: deps.definitions
    }
  );
  return blockers.length > 0;
}

/**
 * The start gate (WF-OUT): the refusal of a start of the revision by this starter, or nothing
 * where it may start. Every start asks it of the revision as it is now, before a run exists,
 * since a Connection's exposure or a child's published revision changes after any publish.
 *
 * 1. Exposure to outside clients. A start from outside needs the trigger `outside`, as does the
 *    continuation of a history an outside client started. That start, a `workflow` step's
 *    child of a live run an outside client started and the continuation of any run under such
 *    a root are refused while anything a run may call is closed to outside clients.
 * 2. The reach of a revision a credential published (a personal API key, its Inbox
 *    confirmation, a Service Principal's credential or a run). It starts only from runs whose
 *    reach, that of every run above them and that of every run these hold data of
 *    (`listHeldRuns`) is open to outside clients: such a run may hand it what was read from a
 *    Connection kept from outside clients, for it to copy into a Data Store an outside
 *    Workflow reads. An App action can hand it data the same way, so the
 *    App revision that started it or any run above it must also be open. Each history
 *    keeps that revision even after age or conversation cleanup deletes the Operation Run.
 *    A Page without an App name counts as closed. The started Workflow's own reach must
 *    be open except in a test. The reach of a credential's revision and of the runs that start
 *    it includes the Connections whose events start them; an outside client's start reads none.
 * 3. The data a credential's revision takes over from earlier runs: the run it re-runs, or the
 *    histories it goes on from on another revision than theirs. Those runs, the runs they hold
 *    data of (`listHeldRuns`) and whatever started them are asked as a starter is. A re-run
 *    test keeps the waiver its test had. A keyed step's link asks the same
 *    (`workflowRunLinkRefusal`).
 * 4. The sources each of these keeps of the data it hands over (`handed`,
 *    `run-data-sources.ts`), pinned step outputs of a test among it. The definitions asked
 *    under 2 and 3 do not show what a run took over that started a run whose data another took
 *    over. The sources do, however many runs the data came through.
 *
 * A run or a definition that cannot be read counts as closed: the rule never guesses open. A
 * refusal names no Connection: the starter may not be one who may read them.
 */
export async function admitWorkflowStart(
  revision: WorkflowDefinitionRevision,
  starter: WorkflowStarter,
  deps: StartReachDeps,
  handed: readonly HandedData[] = []
): Promise<AppError | undefined> {
  const { manifest } = revision;
  const {
    clientInstanceId,
    definitions,
    stores: { configAssets }
  } = deps;
  const reader = { clientInstanceId, configAssets, definitions };
  const closedReach = async (definition: WorkflowManifest, events = true) =>
    (await workflowOutsideBlockers(definition, reader, events)).length > 0;
  const answersOutside = (run: Pick<WorkflowRun, "id" | "rootRunId" | "mode" | "trigger">) =>
    answersOutsideClient(deps.stores.workflowRuns, clientInstanceId, run);

  // Whether the started run answers an outside client, and who hands it its data.
  let outside = false;
  const sources: DataSource[] = [];
  switch (starter.kind) {
    case "outside":
      if (!startsFromOutside(manifest)) return workflowNotOutsideRefusal(manifest.id);
      outside = true;
      if (starter.runId !== undefined)
        sources.push({ from: { kind: "run", runId: starter.runId }, as: "starter", held: true });
      break;
    case "run": {
      sources.push({ from: { kind: "run", runId: starter.runId }, as: "starter", held: true });
      if (starter.child !== true) break;
      const parent = await deps.stores.workflowRuns.readRun({
        clientInstanceId,
        id: starter.runId
      });
      outside = parent !== undefined && (await answersOutside(parent));
      break;
    }
    case "continuation": {
      const { run } = starter;
      outside = await answersOutside(run);
      if (outside && run.rootRunId === run.id && !startsFromOutside(manifest))
        return workflowNotOutsideRefusal(manifest.id);
      // On another revision than before, the run goes on with what the earlier ones read.
      if (run.definitionRevisionId !== revision.revisionId)
        sources.push({ from: { kind: "run", runId: run.id }, as: "earlier", held: true });
      sources.push(...(await runDataSources(run, deps)));
      break;
    }
    case "app":
      sources.push({ from: starter, as: "app" });
      outside = starter.outside === true;
      if (outside && !startsFromOutside(manifest)) return workflowNotOutsideRefusal(manifest.id);
      break;
    case "person":
    case "schedule":
      break;
  }
  if (outside && (await closedReach(manifest, false))) return workflowOutsideRefusal(manifest.id);

  if (!(await publishedByCredential(deps, revision))) return undefined;
  const test = "test" in starter && starter.test === true;
  if (starter.rerunOf !== undefined)
    sources.push({
      from: { kind: "run", runId: starter.rerunOf },
      as: "rerun",
      held: true,
      waived: test
    });
  const closed = await closedDataSource(manifest.id, sources, deps);
  if (closed) return credentialReachRefusal(manifest.id, closed.as);
  if (!test && (await closedReach(manifest))) return credentialReachRefusal(manifest.id, "own");
  const waivesTests = await startsTest(starter, deps);
  for (const { as, sources: held } of handed)
    if (await holdsClosedData(held, waivesTests, deps))
      return credentialReachRefusal(manifest.id, as);
  return undefined;
}

/**
 * The refusal of a start of a credential's revision: by its own reach, by that of the App or the
 * run that starts it, or by that of an earlier run whose data it takes over.
 */
function credentialReachRefusal(workflow: string, closed: "own" | HandedData["as"]): AppError {
  const why = {
    own: "it now reads data that is not exposed to outside clients, so it is not started: a person signed in to Catalyst publishes it again in Catalyst",
    starter: `the Workflow that starts it reads or took over data that is not exposed to outside clients, so it does not start it: a person signed in to Catalyst publishes '${workflow}' again in Catalyst`,
    app: `the App that starts it reads data that is not exposed to outside clients, so it does not start it: a person signed in to Catalyst publishes '${workflow}' again in Catalyst`,
    earlier: `an earlier run whose data it takes over may hold data that is not exposed to outside clients, so it does not go on with it: a person signed in to Catalyst publishes '${workflow}' again in Catalyst`,
    rerun: `the run may hold data that is not exposed to outside clients, so it is not re-run: a person signed in to Catalyst publishes '${workflow}' again in Catalyst`,
    pinned: `a pinned step output comes from a run that may hold data that is not exposed to outside clients, so the test does not take it: remove the pin, or a person signed in to Catalyst publishes '${workflow}' again in Catalyst`
  }[closed];
  return new AppError(
    "CONFLICT",
    `The Workflow '${workflow}' was published with an API key or a technical account, and ${why}`,
    { reason: WORKFLOW_REACH_PERSON_ONLY, workflow },
    { exposeMessage: true }
  );
}

/**
 * The refusal of a keyed `workflow` step's link to a run another start holds, whose result the
 * step takes over. A run that answers an outside client takes as its child only a run that
 * answers one too, since another run read under `workflow` alone. And a run on a credential's
 * revision, or below one, takes over only what is open to outside clients (`admitWorkflowStart`,
 * 3): the start asked what the Workflow reads now, not what the linked run read. A test's steps
 * link to tests alone and are not asked.
 */
export async function workflowRunLinkRefusal(
  parent: Pick<
    WorkflowRun,
    "id" | "rootRunId" | "mode" | "trigger" | "workflow" | "definitionRevisionId" | "parentRunId"
  >,
  linked: Pick<WorkflowRun, "id" | "rootRunId" | "mode" | "trigger" | "workflow">,
  deps: StartReachDeps
): Promise<AppError | undefined> {
  const { clientInstanceId, stores } = deps;
  const answers = (run: Pick<WorkflowRun, "id" | "rootRunId" | "mode" | "trigger">) =>
    answersOutsideClient(stores.workflowRuns, clientInstanceId, run);
  if ((await answers(parent)) && !(await answers(linked)))
    return workflowOutsideRefusal(linked.workflow);
  if (!(await answersCredential(parent, deps))) return undefined;
  const held: DataSource = { from: { kind: "run", runId: linked.id }, as: "earlier", held: true };
  if (!(await closedDataSource(linked.workflow, [held], deps))) return undefined;
  return resultRefusal(parent.workflow, linked.workflow);
}

type ResultTaker = Parameters<typeof workflowRunLinkRefusal>[0];

/** Whether the run or one above it is on a credential's revision, and it is no test. */
async function answersCredential(run: ResultTaker, deps: StartReachDeps): Promise<boolean> {
  if (run.mode === "test") return false;
  const { clientInstanceId, stores } = deps;
  let above: ResultTaker | undefined = run;
  while (above && !(await publishedByCredential(deps, { revisionId: above.definitionRevisionId })))
    above = above.parentRunId
      ? await stores.workflowRuns.readRun({ clientInstanceId, id: above.parentRunId })
      : undefined;
  return above !== undefined;
}

function resultRefusal(taker: string, workflow: string): AppError {
  return new AppError(
    "CONFLICT",
    `The run of the Workflow '${workflow}' whose result the step takes may hold data that is not exposed to outside clients, and the Workflow '${taker}' or one that calls it was published with an API key or a technical account, so the step does not take its result: a person signed in to Catalyst publishes that Workflow again in Catalyst, or a keyed step uses another key`,
    { reason: WORKFLOW_REACH_PERSON_ONLY, workflow: taker },
    { exposeMessage: true }
  );
}

/**
 * The refusal of the result of an ended run, as the step takes it. Only then is it known what
 * the run holds: a keyed step links to a run that may still be open, and a child may start on a
 * revision a person published after its parent started.
 */
export async function workflowResultRefusal(
  parent: ResultTaker,
  step: Pick<WorkflowStepRun, "stepId">,
  from: string,
  deps: StartReachDeps
): Promise<AppError | undefined> {
  if (!(await answersCredential(parent, deps))) return undefined;
  if (!(await holdsClosedData(await keptDataSources(from, deps), false, deps))) return undefined;
  const { clientInstanceId, stores } = deps;
  const taken = await stores.workflowRuns.readRun({ clientInstanceId, id: from });
  return resultRefusal(parent.workflow, taken?.workflow ?? step.stepId);
}
