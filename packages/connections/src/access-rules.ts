import {
  CONNECTION_ACTIONS,
  availabilityOffersNowhere,
  connectionCallsArePersonal,
  isAgentAvailableInWorkspace,
  ownerOnlyOwnerOf,
  parseConnectionOperationName,
  type ActorAccess,
  type CollaborationWorkspaceId
} from "@work-shape/catalyst-core";
import {
  connectionResourceOf,
  readConnections,
  type ConnectionOperationSourceDeps,
  type StoredConnection
} from "./connection-reads";

// Where and who for a shared Connection (CONN-ACCESS-1, access-and-permissions.md, "Who may use
// it"). Where: its "Available in"; nothing selected is every workspace. Who: `connection.use`,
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
 * Where: whether a call made in the workspace may use the Connection. A shared Connection with
 * nothing selected, and a call made in no workspace, are asked who alone.
 */
export async function availableWhereCalled(
  deps: Deps,
  connection: StoredConnection,
  workspaceId: CollaborationWorkspaceId | undefined
): Promise<boolean> {
  const { availability } = connection;
  if (
    !isSharedAccount(connection) ||
    workspaceId === undefined ||
    availabilityOffersNowhere(availability) ||
    availability?.mode === "all"
  ) {
    return true;
  }
  const workspace = await deps.stores.workspaces.getWorkspace(deps.clientInstanceId, workspaceId);
  return workspace !== undefined && isAgentAvailableInWorkspace(availability, workspace);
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
   */
  unusable(input: {
    toolNames: readonly string[];
    workspaceId: CollaborationWorkspaceId;
    access: ActorAccess;
  }): Promise<string[]>;
}

export function createConnectionToolAccess(
  deps: Pick<ConnectionOperationSourceDeps, "clientInstanceId" | "stores" | "connectorTypes">
): ConnectionToolAccess {
  return {
    async unusable({ toolNames, workspaceId, access }) {
      const listed = toolNames.flatMap((name) => {
        const parsed = parseConnectionOperationName(name);
        return parsed ? [{ name, connection: parsed.connection }] : [];
      });
      if (listed.length === 0) return [];
      const wanted = new Set(listed.map((entry) => entry.connection));
      const refused = new Set<string>();
      for (const connection of await readConnections(deps)) {
        if (!wanted.has(connection.config.name) || !isSharedAccount(connection)) continue;
        if (!(await usableBy(deps, connection, workspaceId, access))) {
          refused.add(connection.config.name);
        }
      }
      return listed.filter((entry) => refused.has(entry.connection)).map((entry) => entry.name);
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
