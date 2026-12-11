import {
  CONNECTION_ACTIONS,
  WORKFLOW_ASSET_KIND,
  availabilityOffersNowhere,
  connectionCallsArePersonal,
  isAgentAvailableInWorkspace,
  ownerOnlyOwnerOf,
  parseConnectionOperationName,
  type ActorAccess,
  type CollaborationWorkspaceId,
  type OperationOrigin
} from "@work-shape/catalyst-core";
import {
  connectionResourceOf,
  readConnections,
  type ConnectionOperationSourceDeps,
  type StoredConnection
} from "./connection-reads";

// Where and who for a shared Connection (CONN-ACCESS-1, access-and-permissions.md, "Who may use
// it"). Where: its "Available in"; never set is every workspace, and once set it is read as it
// stands, so nothing selected is nowhere. Who: `connection.use`,
// with one open default: a Connection on which no person, group or role holds a grant of it
// is used by the members where it is available (the access store's availability rule) and
// through an agent that carries its tool. A personal Connection and a person's own server keep
// their own rules.

/** The action a refusal names when a call is made in a workspace the Connection is not in. */
export const CONNECTION_AVAILABLE_IN_ACTION = "connection_available_in";

type Deps = Pick<ConnectionOperationSourceDeps, "clientInstanceId" | "stores">;

/** A Connection whose credential is one account others use: not a person's own. */
function isSharedAccount(connection: StoredConnection): boolean {
  return (
    connection.config.credentialMode === "shared" &&
    ownerOnlyOwnerOf(connection.config) === undefined
  );
}

/**
 * A workspace mailbox: a shared mailbox (a type whose results are private) whose "Available in"
 * is set. Where it is available it is a team resource, so its calls are not personal.
 */
export function isWorkspaceMailbox(connection: StoredConnection): boolean {
  return (
    isSharedAccount(connection) &&
    connection.type?.privateResults === true &&
    !availabilityOffersNowhere(connection.availability)
  );
}

/**
 * Whether the Connection's calls are personal calls (`connectionCallsArePersonal`), which a
 * workspace mailbox's are not: a call of it is refused outside its workspaces before this
 * matters.
 */
export function callsArePersonal(connection: StoredConnection): boolean {
  return (
    connectionCallsArePersonal(connection.config, connection.type) &&
    !isWorkspaceMailbox(connection)
  );
}

/**
 * Where: whether a call may use the Connection in the workspace it is made in. A shared
 * Connection whose "Available in" was never set, or is set to every workspace, is available
 * everywhere. Once set it is read as it stands: with nothing selected, also after its last
 * selected workspace was deleted, it is available nowhere until an admin chooses again. A
 * Workflow's step is made in the workspace that owns the Workflow. A call made in no workspace,
 * such as a key's or an instance Workflow's, is refused a Connection that is not everywhere.
 */
export async function availableWhereCalled(
  deps: Deps,
  connection: StoredConnection,
  workspaceId: CollaborationWorkspaceId | undefined,
  origin?: OperationOrigin
): Promise<boolean> {
  const { availability } = connection;
  if (!isSharedAccount(connection) || availability === undefined || availability.mode === "all") {
    return true;
  }
  const where = workspaceId ?? (origin && (await workflowWorkspaceOf(deps, origin)));
  if (where === undefined) return false;
  const workspace = await deps.stores.workspaces.getWorkspace(deps.clientInstanceId, where);
  return workspace !== undefined && isAgentAvailableInWorkspace(availability, workspace);
}

/**
 * The workspace that owns the Workflow a call comes from: a step's own, or an agent step's,
 * whose thread names no workspace. Nothing for an instance's Workflow and any other call.
 */
async function workflowWorkspaceOf(
  deps: Deps,
  origin: OperationOrigin
): Promise<CollaborationWorkspaceId | undefined> {
  const { clientInstanceId, stores } = deps;
  let workflowRunId = origin.kind === "workflow" ? origin.workflowRunId : undefined;
  if (origin.kind === "agent") {
    const run = await stores.agentRuns.getAgentRun({ clientInstanceId, runId: origin.agentRunId });
    const step =
      run?.workflowStepRunId === undefined
        ? undefined
        : await stores.workflowRuns.getStepRun({ clientInstanceId, id: run.workflowStepRunId });
    workflowRunId = step?.runId;
  }
  if (workflowRunId === undefined) return undefined;
  const run = await stores.workflowRuns.readRun({ clientInstanceId, id: workflowRunId });
  const workflow =
    run &&
    (await stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: WORKFLOW_ASSET_KIND,
      name: run.workflow
    }));
  return workflow?.scope.kind === "workspace" ? workflow.scope.workspaceId : undefined;
}

/**
 * Who: whether the Connection is open, as no person, group or role holds a grant of
 * `connection.use` on it. A grant to a service principal, for a Workflow, does not close it,
 * and a deny refuses its holder either way. A mailbox is never open through an agent.
 */
export async function isOpenToAgentUsers(
  deps: Deps,
  connection: StoredConnection
): Promise<boolean> {
  if (!isSharedAccount(connection) || connection.type?.privateResults === true) return false;
  const grants = await deps.stores.access.listGrants({
    clientInstanceId: deps.clientInstanceId,
    action: CONNECTION_ACTIONS.use,
    scopeKind: "asset",
    scopeId: connection.assetId,
    excludeServicePrincipalHolders: true
  });
  return !grants.some((grant) => grant.effect === "allow");
}

/** What a run's start asks of the Connection tools its agent lists. */
export interface ConnectionToolAccess {
  /**
   * Of the named tools, those of a shared Connection the person whose access this is cannot
   * call in the workspace (CONN-ACCESS-1): it is not available there, or it is not theirs to
   * use and no agent hands it on. A run withholds them from its model; its call would be
   * refused. Tools of personal Connections and own servers are left to their own offer.
   *
   * With `outside`, for a run a personal key started (RUN-OUT), every named tool of a Connection
   * is unusable unless its operation is exposed to `outside` and the access itself, the key's
   * scope with it, allows `connection.use`: no agent hands a tool on to a key, and a personal
   * Connection or own server is never open to it. A call of one is refused, naming no Connection.
   */
  unusable(input: {
    toolNames: readonly string[];
    workspaceId: CollaborationWorkspaceId;
    access: ActorAccess;
    outside?: boolean;
  }): Promise<string[]>;
}

export function createConnectionToolAccess(
  deps: Pick<ConnectionOperationSourceDeps, "clientInstanceId" | "stores" | "connectorTypes">
): ConnectionToolAccess {
  return {
    async unusable({ toolNames, workspaceId, access, outside = false }) {
      const listed = toolNames.flatMap((name) => {
        const parsed = parseConnectionOperationName(name);
        return parsed ? [{ name, ...parsed }] : [];
      });
      if (listed.length === 0) return [];
      const wanted = new Set(listed.map((entry) => entry.connection));
      const refused = new Set<string>();
      // For a key's run, the operations exposed to outside clients, by Connection; a Connection
      // that is not read, and so not here, keeps every tool of it unusable.
      const openToOutside = new Map<string, ReadonlySet<string>>();
      for (const connection of await readConnections(deps)) {
        if (!wanted.has(connection.config.name)) continue;
        if (outside) {
          if (
            !isSharedAccount(connection) ||
            !(await availableWhereCalled(deps, connection, workspaceId)) ||
            !access.authorize(CONNECTION_ACTIONS.use, connectionResourceOf(connection)).allowed
          ) {
            refused.add(connection.config.name);
            continue;
          }
          openToOutside.set(
            connection.config.name,
            new Set(
              connection.config.operations
                .filter((operation) => operation.exposure.includes("outside"))
                .map((operation) => operation.name)
            )
          );
          continue;
        }
        if (!isSharedAccount(connection)) continue;
        if (!(await usableBy(deps, connection, workspaceId, access))) {
          refused.add(connection.config.name);
        }
      }
      return listed
        .filter(
          (entry) =>
            refused.has(entry.connection) ||
            (outside && openToOutside.get(entry.connection)?.has(entry.operation) !== true)
        )
        .map((entry) => entry.name);
    }
  };
}

/** Where and who for one listed shared Connection, as its agent's call would be asked them. */
async function usableBy(
  deps: Deps,
  connection: StoredConnection,
  workspaceId: CollaborationWorkspaceId,
  access: ActorAccess
): Promise<boolean> {
  if (!(await availableWhereCalled(deps, connection, workspaceId))) return false;
  const decision = access.authorize(CONNECTION_ACTIONS.use, connectionResourceOf(connection));
  if (decision.allowed) return true;
  return decision.reason === "no_grant" && (await isOpenToAgentUsers(deps, connection));
}
