import {
  CONNECTION_ACTIONS,
  CONNECTION_EXPOSURE_ACTION_PREFIX,
  answersOutsideClient,
  callerPresence,
  connectionCallsArePersonal,
  connectionOperationName,
  exposureOfOrigin,
  getSubjectUserId,
  isAuthenticatedServicePrincipal,
  isOutsideCall,
  parseConnectionOperationName,
  personalApiKeyCovers,
  requirePersonalConnectionContext,
  requireTeamResourceContext,
  personalDataConversation,
  type AuthenticatedIdentity,
  type ConnectionOperationConfig,
  type ConnectorOperationDescriptor,
  type DataToolDescriptor,
  type DataToolSource,
  type JsonValue,
  connectionNotAvailableHereSentence,
  connectionUseDeniedSentence,
  type OperationAuthorization,
  type OperationAuthorizeContext,
  type OperationChangeClass,
  type OperationDefinition,
  type OperationOrigin,
  type OperationResource,
  type OperationSource,
  ownerOnlyOwnerOf,
  requireOwnServersOn,
  inChatOthersRead,
  POLICY_VALUES,
  type PolicyValue
} from "@work-shape/catalyst-core";
import { z } from "zod";
import {
  CONNECTION_CALL_TIMEOUT_MS,
  CONNECTION_SLOT_WAIT_MS,
  ConnectionCallSlots,
  callConnectionOperation,
  connectionCallLimits
} from "./call";
import {
  connectionOperationStatus,
  describedByOutsideSystem,
  type ConnectionOperationState
} from "./catalog";
import {
  connectionResourceOf,
  readConnection,
  readConnections,
  type ConnectionOperationSourceDeps,
  type StoredConnection
} from "./connection-reads";
import {
  CONNECTION_AVAILABLE_IN_ACTION,
  availableWhereCalled,
  callsArePersonal,
  isOpenToAgentUsers,
  isWorkspaceMailbox
} from "./access-rules";
import { ownServerPolicyFloor } from "./own-server-tools";
import { answersStatusOnly, sharedChatCallOf } from "./shared-chats";
import { jsonSchemaAsZod, outsideJsonSchemaAsZod, outsideSchemaChecker } from "./schema-check";

export type { ConnectionOperationSourceDeps } from "./connection-reads";

// A Connection's accepted operations as operations of the platform. Each one is called
// through `runOperation` like every other operation: this file says who may call it and what
// the policy starts from, and `call.ts` executes it. A tool an agent carries is a projection
// of the same definition and has no second way to run.

/** The module a Connection's operations belong to. */
const CONNECTIONS_MODULE = "connections";

/**
 * How much longer than its slot wait and its call a run may stay `running` before it counts
 * as interrupted, in milliseconds. It covers the reads around the call.
 */
const CONNECTION_RUN_GRACE_MS = 30_000;

/** How long the description of a tool is at most as a model is sent it. */
export const CONNECTION_TOOL_DESCRIPTION_MAX_CHARS = 4_000;

/**
 * Whether the operation is exposed to the surface the call came through. An agent needs
 * `agent`, an App `bridge`, a Workflow `workflow`, the CLI and an MCP client `outside`. An
 * operation exposed to nobody is callable by nobody, and a person outside an App and a
 * schedule by none.
 */
export function connectionExposureDenial(
  operation: Pick<ConnectionOperationConfig, "exposure">,
  origin: OperationOrigin,
  actor?: AuthenticatedIdentity
): Extract<OperationAuthorization, { allowed: false }> | undefined {
  const needed = exposureOfOrigin(origin);
  if (needed === undefined || !operation.exposure.includes(needed)) {
    return {
      allowed: false,
      action: `${CONNECTION_EXPOSURE_ACTION_PREFIX}${needed ?? origin.kind}`,
      reason: "no_grant"
    };
  }
  // A call made for a person's API key from another surface, such as a step of a test run the
  // key started, answers the key as well: it needs `outside` beside its surface's exposure.
  if (
    actor !== undefined &&
    isOutsideCall(actor, origin) &&
    !operation.exposure.includes("outside")
  ) {
    return {
      allowed: false,
      action: `${CONNECTION_EXPOSURE_ACTION_PREFIX}outside`,
      reason: "no_grant"
    };
  }
  return undefined;
}

/**
 * Whether the call is a step of a Workflow Run whose root an outside client started: an
 * operation step's, or a tool call of an agent step's Agent Run. What it reads answers that
 * client, so the operation needs `outside` beside its surface's exposure. A run's rows stay
 * while its steps call, so a call naming no stored run, such as an agent preview's, is in none;
 * an agent step whose step run is gone counts as answering one.
 */
async function answersOutside(
  deps: ConnectionOperationSourceDeps,
  origin: OperationOrigin
): Promise<boolean> {
  const { clientInstanceId, stores } = deps;
  let runId: string;
  if (origin.kind === "workflow") {
    runId = origin.workflowRunId;
  } else if (origin.kind === "agent") {
    const agentRun = await stores.agentRuns.getAgentRun({
      clientInstanceId,
      runId: origin.agentRunId
    });
    if (!agentRun?.workflowStepRunId) return false;
    const step = await stores.workflowRuns.getStepRun({
      clientInstanceId,
      id: agentRun.workflowStepRunId
    });
    if (!step) return true;
    runId = step.runId;
  } else {
    return false;
  }
  const run = await stores.workflowRuns.readRun({ clientInstanceId, id: runId });
  return (
    run !== undefined && (await answersOutsideClient(stores.workflowRuns, clientInstanceId, run))
  );
}

/**
 * The operation's own check of the caller. A personal context is checked first, independently
 * of grants and even for obsolete stored exposure. Then exposure is asked, so an operation that
 * is not exposed to the caller's surface never reaches the policy and files no approval. Then
 * where and who (CONN-ACCESS-1): the Connection's "Available in" for the workspace of the call,
 * then the right `connection.use` on it. A refusal names what refused in its denial and says in
 * a sentence that it is a refusal, not a fault of the Connection.
 */
async function authorizeCall(
  deps: ConnectionOperationSourceDeps,
  connection: StoredConnection,
  operation: ConnectionOperationConfig,
  context: OperationAuthorizeContext
): Promise<OperationAuthorization> {
  // The operator switched people's own servers off: they stay, and nothing reaches them.
  requireOwnServersOn(connection.config, deps.ownServers);
  if (callsArePersonal(connection)) {
    await requirePersonalConnectionContext({
      ...deps,
      modelRoutes: context.modelRoutes,
      actor: context.actor,
      origin: context.origin,
      sharedChat: sharedChatCallOf(deps, connection, operation.name)
    });
  } else if (isWorkspaceMailbox(connection)) {
    await requireTeamResourceContext({ ...deps, actor: context.actor, origin: context.origin });
  }
  const unexposed = connectionExposureDenial(operation, context.origin, context.actor);
  if (unexposed) return unexposed;
  // Asked at every call, after a wait or an approval too: the Connection's admin may have taken
  // `outside` back since the start's scan let the run through.
  if (!operation.exposure.includes("outside") && (await answersOutside(deps, context.origin))) {
    return {
      allowed: false,
      action: `${CONNECTION_EXPOSURE_ACTION_PREFIX}outside`,
      reason: "no_grant"
    };
  }
  // An agent's chat names the Connection its agent carries; any other caller is told no label.
  const label = context.origin.kind === "agent" ? connection.config.displayName : undefined;
  if (!(await availableWhereCalled(deps, connection, context.workspaceId, context.origin))) {
    return {
      allowed: false,
      action: CONNECTION_AVAILABLE_IN_ACTION,
      reason: "no_grant",
      message: connectionNotAvailableHereSentence(label)
    };
  }
  const resource = connectionResourceOf(connection);
  const decision = keyCoversUse(context, resource)
    ? context.access.authorize(CONNECTION_ACTIONS.use, resource)
    : { allowed: false as const, reason: "outside_key_scope" as const };
  if (decision.allowed) return { allowed: true };
  // Only the lack of a grant gives way to the agent, and only while the Connection is open: a
  // deny of `connection.use` still refuses, and so does a Connection somebody was granted.
  if (
    decision.reason === "no_grant" &&
    (await agentCarriesSharedTool(deps, connection, operation, context)) &&
    (await isOpenToAgentUsers(deps, connection))
  ) {
    return { allowed: true };
  }
  return {
    allowed: false,
    action: CONNECTION_ACTIONS.use,
    reason: decision.reason,
    // An agent that carries the tool was given it by name in its config, so the person in
    // its chat reads the Connection's label there. Any other caller is told no label: the
    // refusal must not show a Connection to somebody who may not see it.
    message: connectionUseDeniedSentence(label)
  };
}

/** An agent's definition as this check reads it: the tools it carries. */
const agentToolNamesSchema = z.object({ toolNames: z.array(z.string()) });

/**
 * Whether the call is an agent's call of a shared Connection's tool that the agent's own
 * definition carries, made in a run of a person (CONN-WHO-2). While the Connection is open
 * (CONN-ACCESS-1), giving an agent such a tool hands it to whoever may use the agent, so that
 * person needs no `connection.use` on it.
 * That they may use the agent was asked as the run started, and is asked again before a call
 * that waited is executed; that the agent lists the tool is asked of every agent call before
 * this check. A personal Connection, a person's own server, a key, a service principal, a
 * Workflow's agent step, a draft's preview, a code tool's handler call, a tool the server
 * binds to a conversation's subject and an agent a Personal Workspace owns are not such a call.
 */
async function agentCarriesSharedTool(
  deps: ConnectionOperationSourceDeps,
  connection: StoredConnection,
  operation: ConnectionOperationConfig,
  context: OperationAuthorizeContext
): Promise<boolean> {
  const { actor, origin } = context;
  if (
    origin.kind !== "agent" ||
    origin.byTool !== undefined ||
    origin.draft !== undefined ||
    origin.boundBy !== undefined ||
    origin.toolName !== connectionOperationName(connection.config.name, operation.name) ||
    isAuthenticatedServicePrincipal(actor) ||
    isOutsideCall(actor, origin) ||
    connectionCallsArePersonal(connection.config, connection.type) ||
    ownerOnlyOwnerOf(connection.config) !== undefined
  ) {
    return false;
  }
  const { clientInstanceId, stores } = deps;
  const [run, agent] = await Promise.all([
    stores.agentRuns.getAgentRun({ clientInstanceId, runId: origin.agentRunId }),
    stores.configAssets.getConfigAsset({ clientInstanceId, kind: "agent", name: origin.agentName })
  ]);
  if (
    run === undefined ||
    run.workflowStepRunId !== undefined ||
    run.agentName !== origin.agentName ||
    run.ownerUserId !== getSubjectUserId(actor) ||
    agent?.status !== "active"
  ) {
    return false;
  }
  const parsed = agentToolNamesSchema.safeParse(agent.config);
  if (!parsed.success || !parsed.data.toolNames.includes(origin.toolName)) return false;
  // An agent of a Personal Workspace hands no shared tool on (PERSONAL-BUILD-1): one person
  // built it, so its person's own `connection.use` decides.
  if (agent.scope.kind !== "workspace") return true;
  const owner = await stores.workspaces.getWorkspace(clientInstanceId, agent.scope.workspaceId);
  return owner !== undefined && owner.kind !== "personal";
}

/**
 * Whether the key an outside call is made for names `connection.use` on the Connection. Its
 * access is narrowed to the key's scopes already wherever the call carries them; a call made
 * for a key whose scopes it does not carry, as an actor rebuilt from a stored run would be, is
 * refused. Any other call has no key to ask.
 */
function keyCoversUse(context: OperationAuthorizeContext, resource: OperationResource): boolean {
  const { actor } = context;
  // Made for a key: authenticated by one, or rebuilt with its scopes for a step it started.
  if (callerPresence(actor) !== "personal_key" || isAuthenticatedServicePrincipal(actor)) {
    return true;
  }
  const scopes = actor.keyScopes;
  return (
    scopes !== undefined &&
    personalApiKeyCovers(scopes, CONNECTION_ACTIONS.use, resource, undefined)
  );
}

function stateOf(
  connection: StoredConnection,
  operation: ConnectionOperationConfig
): ConnectionOperationState {
  if (!connection.type) return { status: "unknown" };
  return connectionOperationStatus({
    type: connection.type,
    operation,
    catalog: connection.catalog
  });
}

/** Whether the operation saves files into the calling conversation, by its release catalog. */
function producesFiles(connection: StoredConnection, operationName: string): boolean {
  const descriptor = connection.type?.catalog?.find((entry) => entry.name === operationName);
  return descriptor?.producesFiles === true || descriptor?.producesConversationFiles === true;
}

/**
 * The change class of an accepted changing operation, by its release catalog alone: an operation
 * an outside system or an admin described has none, so it counts as `irreversible`.
 */
function changeClassOf(
  connection: StoredConnection,
  operation: ConnectionOperationConfig
): OperationChangeClass | undefined {
  if (operation.effect !== "changing") return undefined;
  return connection.type?.catalog?.find((entry) => entry.name === operation.name)?.changeClass;
}

/** Whether a call of the operation can reach the outside system now. */
function isCallable(connection: StoredConnection, state: ConnectionOperationState): boolean {
  return (
    connection.config.enabled &&
    connection.type !== undefined &&
    connection.state?.health !== "secret_unreadable" &&
    state.status === "ready"
  );
}

/**
 * In a chat others read every changing call of a person's own Connection asks its sender, also
 * where they chose "Always allow" for it (SPC-2): other people's messages are in the model's
 * input. So does every call that chat admits by the catalog's `answersStatusOnly`, whatever
 * effect its operation list declares: the owner of their own Connection writes that list. A
 * floor, so no setting lowers it and the card does not offer "Always allow". A call whose person
 * or chat cannot be read asks.
 */
async function sharedChatFloor(
  deps: ConnectionOperationSourceDeps,
  connection: StoredConnection,
  operation: Pick<ConnectionOperationConfig, "effect" | "name">,
  origin: OperationOrigin,
  actor: AuthenticatedIdentity | undefined
): Promise<PolicyValue | undefined> {
  if (origin.kind !== "agent") return undefined;
  if (operation.effect !== "changing" && !answersStatusOnly(connection.type, operation.name)) {
    return undefined;
  }
  if (actor === undefined || isAuthenticatedServicePrincipal(actor)) return "confirm";
  return (await inChatOthersRead(
    deps.stores,
    deps.clientInstanceId,
    origin.conversationId,
    getSubjectUserId(actor)
  ))
    ? "confirm"
    : undefined;
}

function stricterFloor(
  left: PolicyValue | undefined,
  right: PolicyValue | undefined
): PolicyValue | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return POLICY_VALUES.indexOf(right) > POLICY_VALUES.indexOf(left) ? right : left;
}

/**
 * The definition of one accepted operation. An operation that is not callable now still has
 * one, so that its call is authorized, recorded and refused with the reason. Such a
 * definition reads any input: a schema nobody accepted is never used to validate and never
 * told to a caller. `execute` refuses it before anything else happens.
 *
 * The input schema of an operation an outside system described is checked in a worker thread,
 * so the definition's `inputSchema` is parsed with `safeParseAsync`. A check that is cut off
 * rejects the parse with its reason and is logged here by the names of the Connection and the
 * operation, never with the input.
 */
function definitionOf(
  deps: ConnectionOperationSourceDeps,
  slots: ConnectionCallSlots,
  connection: StoredConnection,
  operation: ConnectionOperationConfig
): OperationDefinition<unknown, JsonValue> {
  const state = stateOf(connection, operation);
  const descriptor = isCallable(connection, state) ? state.descriptor : undefined;
  const limits = connection.type
    ? connectionCallLimits(connection.type, operation.name)
    : { callTimeoutMs: CONNECTION_CALL_TIMEOUT_MS, slotWaitMs: CONNECTION_SLOT_WAIT_MS };
  const resource = connectionResourceOf(connection);
  const changeClass = changeClassOf(connection, operation);
  const target = {
    connectionName: connection.config.name,
    operationName: operation.name,
    assetId: connection.assetId,
    revision: connection.revision
  };
  return {
    name: connectionOperationName(connection.config.name, operation.name),
    effect: operation.effect,
    available: descriptor !== undefined,
    ...(operation.title ? { title: operation.title } : {}),
    ...(descriptor ? { description: descriptor.description } : {}),
    ...(operation.paging ? { paging: operation.paging } : {}),
    // A read of a customer's system is recorded, every time.
    ...(operation.effect === "reading" ? { recordsEveryCall: true as const } : {}),
    ...(operation.policy === undefined ? {} : { defaultPolicy: operation.policy }),
    // The outside system is handed the key of the call and carries out one call per key.
    ...(operation.effect === "changing" &&
    operation.idempotencyKeyHeader !== undefined &&
    connection.type?.carriesIdempotencyKey === true
      ? { repeatsUnderKey: true as const }
      : {}),
    // Its Operation Run keeps no input or output, and its call is never frozen for later. A
    // workspace mailbox keeps that, and is a team resource where it is available.
    ...(connectionCallsArePersonal(connection.config, connection.type)
      ? { personalConnection: true as const }
      : {}),
    ...(isWorkspaceMailbox(connection) ? { teamResource: true as const } : {}),
    // A person's own Connection runs in a chat others read by `sharedChatCallOf`'s rule.
    ...(connection.config.credentialMode === "user"
      ? {
          inSharedChat: answersStatusOnly(connection.type, operation.name)
            ? ("open" as const)
            : ("private_part" as const)
        }
      : {}),
    ...(producesFiles(connection, operation.name) ? { producesFiles: true as const } : {}),
    ...(changeClass === undefined ? {} : { changeClass }),
    // A change of the person's own account stays with them, unless it goes out to others.
    ...(connection.config.credentialMode === "user" &&
    operation.effect === "changing" &&
    changeClass !== "outward"
      ? { reachesOwnOnly: true as const }
      : {}),
    // A shared Connection's test credential is its test target (ADR-0031, DT-3): where one is
    // set, every call of a draft goes there, reading and changing alike. Asked only for a draft.
    // A type whose results are private has none: no draft App or Workflow reaches it.
    ...(connection.config.credentialMode === "shared" && connection.type?.privateResults !== true
      ? {
          testTarget: {
            state: async () =>
              (await deps.stores.connections.getConnectionTestCredential({
                clientInstanceId: deps.clientInstanceId,
                connectionAssetId: connection.assetId
              }))
                ? ("present" as const)
                : undefined
          }
        }
      : {}),
    // A person's own server asks before every change, which only its owner's "Always allow"
    // waives (PMCP-4b): an admin's `allow` does not lower it, an admin's `deny` still raises it.
    // Before any call, a waived change included, where another Connection's operation ran in
    // the conversation (PMCP-4): that is a floor.
    ...(ownerOnlyOwnerOf(connection.config) !== undefined
      ? {
          ownServerOwnerId: ownerOnlyOwnerOf(connection.config) ?? "",
          policyFloorOf: async (origin: OperationOrigin, _input: unknown, actor) =>
            stricterFloor(
              await ownServerPolicyFloor(
                deps,
                connection.config.name,
                operation,
                origin,
                connection.type?.catalog !== undefined
              ),
              await sharedChatFloor(deps, connection, operation, origin, actor)
            )
        }
      : connection.config.credentialMode === "user"
        ? {
            policyFloorOf: (origin: OperationOrigin, _input: unknown, actor) =>
              sharedChatFloor(deps, connection, operation, origin, actor)
          }
        : // An MCP read still sends its arguments to an outside host; readOnlyHint is no boundary.
          connection.config.connectorType === "mcp"
          ? {
              policyFloorOf: async (origin: OperationOrigin) =>
                origin.kind === "agent" &&
                (await personalDataConversation(
                  deps.stores,
                  deps.clientInstanceId,
                  origin.conversationId
                ))
                  ? ("confirm" as const)
                  : undefined
            }
          : {}),
    action: null,
    authorize: (_input, context) => authorizeCall(deps, connection, operation, context),
    scope: null,
    auth: "principal",
    inputSchema: inputSchemaOf(deps, connection, operation, descriptor),
    // The result is checked inside the call, where a failure has a reason of its own.
    outputSchema: z.unknown(),
    // What the outside system, or the type, described: for whoever shows the operation.
    ...(descriptor ? { inputJsonSchema: descriptor.inputSchema } : {}),
    ...(descriptor?.outputSchema ? { outputJsonSchema: descriptor.outputSchema } : {}),
    resource: () => resource,
    module: CONNECTIONS_MODULE,
    timeoutMs: limits.slotWaitMs + limits.callTimeoutMs + CONNECTION_RUN_GRACE_MS,
    execute: (input, context) => callConnectionOperation(deps, slots, target, input, context)
  };
}

function inputSchemaOf(
  deps: ConnectionOperationSourceDeps,
  connection: StoredConnection,
  operation: ConnectionOperationConfig,
  descriptor: ConnectorOperationDescriptor | undefined
): z.ZodType {
  if (!descriptor) return z.unknown();
  if (!connection.type || !describedByOutsideSystem(connection.type)) {
    return jsonSchemaAsZod(descriptor.inputSchema);
  }
  return outsideJsonSchemaAsZod(
    descriptor.inputSchema,
    deps.schemaChecker ?? outsideSchemaChecker(),
    (reason) => {
      deps.logger.warn(
        { connection: connection.config.name, operation: operation.name, checked: "input", reason },
        "A check by the schema of a Connection operation gave no answer"
      );
    }
  );
}

/**
 * The source of every Connection's operations. `resolve` reads the one Connection a name
 * stands for, and `resolveMany` each Connection its names belong to once. `list` reads all of
 * them in two reads. Neither contacts an outside system.
 */
export function createConnectionOperationSource(
  deps: ConnectionOperationSourceDeps,
  sharedSlots?: ConnectionCallSlots
): OperationSource {
  const slots = sharedSlots ?? new ConnectionCallSlots();
  return {
    async resolve(name, stores = deps.stores) {
      const parsed = parseConnectionOperationName(name);
      if (!parsed) return undefined;
      const connection = await readConnection({ ...deps, stores }, parsed.connection);
      const operation = connection?.config.operations.find(
        (candidate) => candidate.name === parsed.operation
      );
      if (!connection || !operation) return undefined;
      return definitionOf(deps, slots, connection, operation);
    },
    async resolveMany(names, stores = deps.stores) {
      const wanted = names.flatMap((name) => parseConnectionOperationName(name) ?? []);
      // One read of each Connection the names belong to, whatever the number of names.
      const connections = await Promise.all(
        [...new Set(wanted.map((entry) => entry.connection))].map((name) =>
          readConnection({ ...deps, stores }, name)
        )
      );
      const byName = new Map(
        connections.flatMap((connection) =>
          connection ? [[connection.config.name, connection] as const] : []
        )
      );
      return wanted.flatMap((entry) => {
        const connection = byName.get(entry.connection);
        const operation = connection?.config.operations.find(
          (candidate) => candidate.name === entry.operation
        );
        return connection && operation ? [definitionOf(deps, slots, connection, operation)] : [];
      });
    },
    async list() {
      const definitions: OperationDefinition[] = [];
      for (const connection of await readConnections(deps)) {
        for (const operation of connection.config.operations) {
          if (!isCallable(connection, stateOf(connection, operation))) continue;
          definitions.push(definitionOf(deps, slots, connection, operation));
        }
      }
      return { operations: definitions, truncated: [] };
    }
  };
}

/**
 * What an agent's tool list reads. Of the names an agent lists, it describes those that are
 * callable now and exposed to agents, with the description and the input schema of the
 * accepted descriptor. A list without a Connection's name costs no read.
 */
export function createConnectionToolSource(deps: ConnectionOperationSourceDeps): DataToolSource {
  return {
    async describe(toolNames) {
      const wanted = toolNames.flatMap((name) => {
        const parsed = parseConnectionOperationName(name);
        return parsed ? [{ name, ...parsed }] : [];
      });
      if (wanted.length === 0) return [];
      const byName = new Map(
        (await readConnections(deps)).map((connection) => [connection.config.name, connection])
      );
      const tools: DataToolDescriptor[] = [];
      for (const { name, connection: connectionName, operation: operationName } of wanted) {
        const connection = byName.get(connectionName);
        const operation = connection?.config.operations.find(
          (candidate) => candidate.name === operationName
        );
        if (!connection || !operation || !operation.exposure.includes("agent")) continue;
        const state = stateOf(connection, operation);
        if (!isCallable(connection, state) || !state.descriptor) continue;
        tools.push({
          name,
          description: state.descriptor.description.slice(0, CONNECTION_TOOL_DESCRIPTION_MAX_CHARS),
          inputJsonSchema: state.descriptor.inputSchema,
          effect: operation.effect
        });
      }
      return tools;
    }
  };
}
