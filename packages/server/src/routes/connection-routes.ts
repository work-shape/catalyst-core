import { apiOperations, connectionNameParamsSchema } from "@work-shape/catalyst-api-contract";
import { resolveConfigLocale, resolveLocalizedString } from "@work-shape/catalyst-config-schema";
import {
  AppError,
  CONNECTION_ACTIONS,
  CONNECTION_ASSET_KIND,
  CONNECTION_EXPOSURE_ACTION_PREFIX,
  auditActorFromIdentity,
  connectionAdminConsentReturnOf,
  connectionCallReasonOf,
  connectionOperationName,
  connectionOAuthError,
  personalConnectionBrowserError,
  connectionOAuthReasonOf,
  getSubjectUserId,
  isAppError,
  isAuthenticatedServicePrincipal,
  callerPresence,
  isFirstPartyPerson,
  isPersonInOwnSession,
  isOutsideCall,
  personalConnectionContextError,
  requirePersonalDiscoveryContext,
  type AccessResource,
  type ActorAccess,
  type AuthenticatedIdentity,
  type OperationAuthorization,
  type OperationExecutionContext,
  type OperationResource
} from "@work-shape/catalyst-core";
import { decide } from "../assets/asset-access";
import { readableAgents } from "../assets/readable-agents";
import { readConnectionAccess } from "../connections/connection-access";
import { requestConnectionDiscovery } from "../connections/connection-jobs";
import type { ConnectionManagementPort } from "../connections/connection-management-port";
import type { Route } from "../http/route";

type OAuthCallbackQuery = Parameters<ConnectionManagementPort["oauthComplete"]>[0]["query"];
import type { ChatServerOptions } from "../types";
import { getWorkspaceAssetSnapshot } from "../workspaces/agent-availability";

/** The module these operations belong to. */
const CONNECTIONS_MODULE = "connections";
/** Bounds the published-consumer scan; the page offers retry after a timed-out read. */
const CONNECTION_DETAIL_TIMEOUT_MS = 15_000;
/** What the run of a secret write keeps in the value's place. */
const SECRET_MARK = "[secret]";

/**
 * What a Connection's page and the agent editor read beyond the asset, and the test. Each is
 * an operation of the registry. The right is the Connection's own and is decided on the
 * Connection the call names, so every operation brings its check. Every field these routes
 * read is declared: `name` is the one path field, and only the source folders take a query.
 */
export function registerConnectionRoutes(route: Route, options: ChatServerOptions): void {
  const { connections } = options;
  // An operation is not told its caller's language: an agent is named in the instance's own.
  const instanceLocale = resolveConfigLocale(options.config.localization, {});

  /** Decided on the stored Connection, or on the name alone where none carries it. */
  async function authorizeOn(
    access: ActorAccess,
    action: string,
    name: string
  ): Promise<OperationAuthorization> {
    const resource: AccessResource = (await connections?.resource(name)) ?? {
      kind: CONNECTION_ASSET_KIND,
      name
    };
    const decision = decide(access, action, resource);
    // A person's own server is tested, rediscovered and given a secret by its owner alone: an
    // instance admin's write right on it switches it off and nothing more (PMCP).
    if (!decision.allowed || resource.ownerOnly === undefined) return decision;
    if (action !== CONNECTION_ACTIONS.write) return decision;
    const own = access.authorize(action, resource);
    return own.allowed && own.source === "owner"
      ? decision
      : { allowed: false, action, reason: "not_owner" };
  }

  function requestDiscovery(connectionName: string, personalOwner?: string): Promise<void> {
    return requestConnectionDiscovery(options.stores.jobs, {
      clientInstanceId: options.clientInstanceId,
      connectionName,
      ...(personalOwner === undefined ? {} : { personalOwner })
    });
  }

  /**
   * The owner whose own sign-in reads a personal Connection's tools (CS-9b exception), or
   * nothing for a shared Connection. Anyone else is refused before anything is queued.
   */
  async function personalOwnerOf(
    name: string,
    context: Pick<OperationExecutionContext, "actor" | "origin">
  ): Promise<string | undefined> {
    const port = required();
    if ((await port.credentialMode(name)) !== "user") return undefined;
    if (!port.ownership) {
      throw personalConnectionContextError("this instance reads no personal Connection's tools");
    }
    return requirePersonalDiscoveryContext({
      actor: context.actor,
      origin: context.origin,
      connection: await port.ownership(name)
    });
  }

  function required(): ConnectionManagementPort {
    if (!connections) {
      throw new AppError("NOT_FOUND", "This instance has no Connections");
    }
    return connections;
  }

  async function authorizeSignIn(access: ActorAccess, name: string) {
    return authorizeOn(
      access,
      (await required().credentialMode(name)) === "user"
        ? CONNECTION_ACTIONS.use
        : CONNECTION_ACTIONS.write,
      name
    );
  }
  route.operation(apiOperations["connections.mine"], {
    authorize: () => ({ allowed: true }),
    module: CONNECTIONS_MODULE,
    execute: async (_input, context) =>
      required().myConnections(
        context.actor.id,
        (resource) => context.access.authorize(CONNECTION_ACTIONS.use, resource).allowed,
        // Who may add an MCP server for themselves, as the self-add create decides it; the
        // operator's switch is read with the list.
        isFirstPartyPerson(context.actor) &&
          context.access.authorize(CONNECTION_ACTIONS.addOwn).allowed,
        // A person's own account is used in their private chats: the agents named as using a
        // Connection are the ones offered to the caller there, by availability and `agent.use`.
        (await getWorkspaceAssetSnapshot(options, { kind: "personal" }, context.access)).agents.map(
          (agent) => ({
            title: resolveLocalizedString(agent.displayName, instanceLocale, "en"),
            toolNames: agent.toolNames,
            ...(agent.personalConnections === undefined
              ? {}
              : { personalConnections: agent.personalConnections })
          })
        ),
        // A named mail server's user name starts as the person's own address.
        isAuthenticatedServicePrincipal(context.actor) ? undefined : context.actor.email,
        // The mail server of an own mailbox is typed only by who administers Connections.
        context.access.authorize(CONNECTION_ACTIONS.write).allowed
      )
  });
  route.operation(apiOperations["connections.people"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.write, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    execute: (input) => required().connectionPeople(input.name)
  });
  route.operation(apiOperations["connections.revoke_person"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.write, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    execute: (input, context) =>
      required().revokePerson(input.name, input.userId, {
        actor: auditActorFromIdentity(context.actor),
        correlationId: context.correlationId
      })
  });

  route.operation(apiOperations["connections.person_context"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.write, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    execute: (input) => required().getPersonContext(input.name, input)
  });
  route.operation(apiOperations["connections.set_person_context"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.write, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    changeClass: "reversible",
    inputWithoutSecrets: (input) => ({ ...input, value: null }),
    execute: (input, context) =>
      required().setPersonContext(input.name, input, {
        actor: auditActorFromIdentity(context.actor),
        correlationId: context.correlationId
      })
  });

  route.operation(apiOperations["connections.get"], {
    timeoutMs: CONNECTION_DETAIL_TIMEOUT_MS,
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.read, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    execute: async (input, context) =>
      required().get(
        input.name,
        await readableAgents(options, context.access),
        (resource) => {
          const kind = options.configAssets.kinds.get(resource.kind ?? "");
          return (
            kind !== undefined &&
            options.modules.offModuleOf("kind", kind.kind) === undefined &&
            [kind.actions.read, kind.actions.use].some(
              (right) => right !== undefined && context.access.authorize(right, resource).allowed
            )
          );
        },
        isAuthenticatedServicePrincipal(context.actor) ? undefined : context.actor.id
      )
  });

  // Who may use the Connection, under the right that reads its page.
  route.operation(apiOperations["connections.access"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.read, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    execute: async (input, context) => {
      const { actor, access } = context;
      if (isAuthenticatedServicePrincipal(actor)) {
        throw new AppError("FORBIDDEN", "A service principal reads no holders of a Connection");
      }
      const assetId = (await required().resource(input.name))?.assetId;
      if (assetId === undefined) {
        throw new AppError("NOT_FOUND", "Connection not found");
      }
      return readConnectionAccess(options, { actor, access }, assetId);
    }
  });

  route.operation(apiOperations["connections.test"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.write, input.name),
    resource: connectionResource,
    // A test changes nothing outside. It writes the health, which the next test overwrites.
    changeClass: "reversible",
    module: CONNECTIONS_MODULE,
    execute: (input, context) => required().test(input.name, context.runtime.signal, context.actor)
  });

  // A code tool's handler run locally calls a declared operation as a draft would (TOOL-2d):
  // the call runs as `connection.<name>.<operation>` itself, with its right, its exposure (an
  // API credential needs `outside`), its key scope, its policy and its audit, and goes to the
  // test credential where one is set. A draft of `tool_run` has no Run live once, so the
  // context names nothing a switch could be found on.
  route.resourceOperation(apiOperations["connections.try_call"], {
    target: ({ name, operation, input }) => ({
      operation: connectionOperationName(name, operation),
      input,
      draft: {
        kind: "tool_run",
        asset: { kind: CONNECTION_ASSET_KIND, id: name, name },
        revisionId: "local",
        part: operation
      }
    }),
    right: CONNECTION_ACTIONS.use,
    notFound: "The Connection has no such operation"
  });

  // Who may use the Connection may choose its folders: the right a source's publish needs.
  route.operation(apiOperations["connections.source_folders"], {
    authorize: (input, { access, actor, origin }) =>
      // Folder names are data of the outside system, and listing them is no operation with an
      // exposure: nothing exposes them to `outside`, so an API credential is refused as a call
      // of an operation not exposed to it is.
      isOutsideCall(actor, origin)
        ? {
            allowed: false,
            action: `${CONNECTION_EXPOSURE_ACTION_PREFIX}outside`,
            reason: "no_grant"
          }
        : authorizeOn(access, CONNECTION_ACTIONS.use, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    execute: async (input, context) => {
      const port = required();
      if (!(await port.resource(input.name))) {
        throw new AppError("NOT_FOUND", `Connection '${input.name}' does not exist`);
      }
      if (!port.sourceFolders) {
        throw new AppError("CONFLICT", "This instance offers no folder choice");
      }
      return port.sourceFolders(
        input.name,
        {
          ...(input.parent === undefined ? {} : { parentId: input.parent }),
          ...(input.pageToken === undefined ? {} : { pageToken: input.pageToken })
        },
        context.runtime.signal ?? new AbortController().signal
      );
    }
  });

  route.operation(apiOperations["connections.set_secret"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.write, input.name),
    resource: connectionResource,
    // A secret that was replaced cannot be brought back.
    inputWithoutSecrets: (input) => ({ ...input, value: SECRET_MARK }),
    module: CONNECTIONS_MODULE,
    execute: async (input) => {
      const secret = await required().setSecret(input.name, {
        value: input.value,
        expectedVersion: input.expectedVersion,
        expectedRevision: input.expectedRevision
      });
      // What the system offers may depend on whose key asks. A Connection with nothing to
      // discover ends that discovery at once. A personal Connection's tools are read only on
      // its owner's request (CS-9b exception).
      if ((await required().credentialMode(input.name)) !== "user") {
        await requestDiscovery(input.name);
      }
      return secret;
    }
  });

  route.operation(apiOperations["connections.set_oauth_app"], {
    // The app serves every Connection of its server and client id (OAUTH-APP): set by whoever
    // may write every Connection of the instance, and may write the one it is set from.
    authorize: async (input, { access }) => {
      const everywhere = decide(access, CONNECTION_ACTIONS.write, { kind: CONNECTION_ASSET_KIND });
      return everywhere.allowed
        ? authorizeOn(access, CONNECTION_ACTIONS.write, input.name)
        : everywhere;
    },
    resource: connectionResource,
    // An app secret that was replaced cannot be brought back.
    inputWithoutSecrets: (input) =>
      input.value === undefined ? input : { ...input, value: SECRET_MARK },
    module: CONNECTIONS_MODULE,
    execute: (input) =>
      required().setOAuthApp(input.name, {
        ...(input.value === undefined ? {} : { value: input.value }),
        expectedVersion: input.expectedVersion,
        expectedRevision: input.expectedRevision
      })
  });

  route.operation(apiOperations["connections.set_test_credential"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.write, input.name),
    resource: connectionResource,
    // A test credential that was replaced cannot be brought back.
    inputWithoutSecrets: (input) => ({ ...input, value: SECRET_MARK }),
    module: CONNECTIONS_MODULE,
    execute: (input, context) =>
      required().setTestCredential(
        input.name,
        {
          value: input.value,
          ...(input.endpoint === undefined ? {} : { endpoint: input.endpoint }),
          ...(input.account === undefined ? {} : { account: input.account }),
          expectedVersion: input.expectedVersion,
          expectedRevision: input.expectedRevision
        },
        { actor: auditActorFromIdentity(context.actor), correlationId: context.correlationId }
      )
  });
  route.operation(apiOperations["connections.set_own_secret"], {
    // Each person's own token on a personal Connection: the right to use it, which on an own
    // server only its owner holds (PMCP-6).
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.use, input.name),
    resource: connectionResource,
    // A token that was replaced cannot be brought back.
    inputWithoutSecrets: (input) => ({ ...input, value: SECRET_MARK }),
    module: CONNECTIONS_MODULE,
    execute: (input, context) => {
      // A person in their own signed-in browser: no key, CLI, service or embedding host.
      if (!isFirstPartyPerson(context.actor)) {
        throw new AppError(
          "FORBIDDEN",
          "user_only: a person sets their own token in their own signed-in session",
          { reason: "user_only" }
        );
      }
      return required().setOwnSecret(
        input.name,
        { value: input.value, expectedVersion: input.expectedVersion },
        { actor: auditActorFromIdentity(context.actor), correlationId: context.correlationId }
      );
    }
  });
  route.operation(apiOperations["connections.set_in_my_chats"], {
    // The person's own switch on a Connection they may use; on an own server only its owner
    // holds the right (PCONN-FOLLOW).
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.use, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    // A switch is turned back as easily as it was turned off.
    changeClass: "reversible",
    execute: async (input, context) => {
      // A person in their own signed-in browser: no key, CLI, service or embedding host.
      // As the person's other switches for their own chats (`me.chat_skills.set`).
      if (!isPersonInOwnSession(context.actor) || context.origin.kind !== "user") {
        throw new AppError(
          "FORBIDDEN",
          "user_only: a person switches their own Connections for their chats in their own signed-in session",
          { reason: "user_only" }
        );
      }
      const userId = getSubjectUserId(context.actor);
      const switched = await required().setInMyChats(input.name, userId, input.inMyChats);
      // Who switched which Connection on or off for their chats, nothing else.
      await context.audit.record("user.connection_in_my_chats_changed", {
        subject: userId,
        payload: { connectionName: switched.name, inMyChats: switched.inMyChats }
      });
      return switched;
    }
  });
  route.operation(apiOperations["connections.set_in_shared_chats"], {
    // The person's own choice on a Connection they may use; on an own server or mailbox only its
    // owner holds the right (SPC-2).
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.use, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    changeClass: "reversible",
    execute: async (input, context) => {
      // As "Use in my chats": the person themself, in their own signed-in browser.
      if (!isPersonInOwnSession(context.actor) || context.origin.kind !== "user") {
        throw new AppError(
          "FORBIDDEN",
          "user_only: a person sets their own Connections for chats others read in their own signed-in session",
          { reason: "user_only" }
        );
      }
      const userId = getSubjectUserId(context.actor);
      const set = await required().setInSharedChats(input.name, userId, input.inSharedChats);
      // Who set which Connection to what for chats others read, nothing else.
      await context.audit.record("user.connection_in_shared_chats_changed", {
        subject: userId,
        payload: { connectionName: set.name, inSharedChats: set.inSharedChats }
      });
      return set;
    }
  });
  route.operation(apiOperations["connections.shared_chat_limits"], {
    // The administration's limits: a holder of `connection.write` at instance scope (SPC-2).
    authorize: (_input, { access }) => instanceWrite(access),
    module: CONNECTIONS_MODULE,
    execute: () => (connections ? connections.sharedChatLimits() : { limits: [] })
  });
  route.operation(apiOperations["connections.set_shared_chat_limit"], {
    authorize: (_input, { access }) => instanceWrite(access),
    resource: (input) => ({
      kind: CONNECTION_ASSET_KIND,
      id: `${input.kind}:${input.key}`,
      name: input.key
    }),
    module: CONNECTIONS_MODULE,
    changeClass: "reversible",
    execute: async (input, context) => {
      const set = await required().setSharedChatLimit(input.kind, input.key, input.use);
      // The key and the value, nothing else.
      await context.audit.record("connection.shared_chat_limit_set", {
        subject: `${set.kind}:${set.key}`,
        payload: { kind: set.kind, key: set.key, use: set.use }
      });
      return set;
    }
  });
  route.operation(apiOperations["connections.remove_test_credential"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.write, input.name),
    resource: connectionResource,
    // The secret is deleted: setting it again is the way back.
    module: CONNECTIONS_MODULE,
    execute: (input, context) =>
      required().removeTestCredential(input.name, {
        actor: auditActorFromIdentity(context.actor),
        correlationId: context.correlationId
      })
  });

  route.operation(apiOperations["connections.discover"], {
    authorize: (input, { access }) => authorizeOn(access, CONNECTION_ACTIONS.write, input.name),
    resource: connectionResource,
    // A discovery stores what the system offers now and accepts nothing.
    changeClass: "reversible",
    module: CONNECTIONS_MODULE,
    execute: async (input, context) => {
      if (!(await required().resource(input.name))) {
        throw new AppError("NOT_FOUND", `Connection '${input.name}' does not exist`);
      }
      await required().requireOwnServersOn(input.name);
      await requestDiscovery(input.name, await personalOwnerOf(input.name, context));
      return { status: "queued" as const };
    }
  });

  route.operation(apiOperations["connections.oauth_start"], {
    authorize: (input, { access }) => authorizeSignIn(access, input.name),
    resource: connectionResource,
    // A start keeps a sign-in session that ends by itself, and registers a client where the
    // provider has none for the instance. Nothing is connected before the callback.
    changeClass: "reversible",
    module: CONNECTIONS_MODULE,
    execute: async (input, context) => {
      const starter = signInStarter(context.actor);
      if (
        (await required().credentialMode(input.name)) === "user" &&
        starter.authSessionId.startsWith("key:")
      ) {
        throw personalConnectionBrowserError();
      }
      return required().oauthStart(input.name, {
        starter,
        audit: signInAudit(context),
        signal: context.runtime.signal
      });
    }
  });

  /** The audit of a sign-in's step: the run's recorder and the person. */
  function signInAudit(context: OperationExecutionContext) {
    return { audit: context.audit, actor: auditActorFromIdentity(context.actor) };
  }

  route.operation(apiOperations["connections.oauth_sign_in"], {
    authorize: (input, { access }) => authorizeSignIn(access, input.name),
    resource: connectionResource,
    module: CONNECTIONS_MODULE,
    execute: async (input, context) => ({
      state: (await required().oauthWaiting(input.name, {
        signInId: input.signInId,
        userId: context.actor.id
      }))
        ? ("waiting" as const)
        : ("ended" as const)
    })
  });

  /**
   * A callback: at the instance's address `name` is unset and the state's setup session names
   * the Connection; at a Connection's own address the session must name that Connection.
   */
  async function completeSignIn(
    { name, ...query }: OAuthCallbackQuery & { name?: string },
    context: OperationExecutionContext
  ): Promise<{ location: string }> {
    const { actor } = context;
    const firstParty = isFirstPartyPerson(actor);
    // An administrator back from the admin-consent link: nothing to complete, the landing
    // says the app is approved. People sign in afterwards as before.
    const returned = connectionAdminConsentReturnOf(query);
    const approved =
      returned === undefined ? undefined : required().oauthLandingUrl(returned, name);
    if (approved !== undefined) return { location: approved };
    const completed = await required().oauthComplete({
      ...(name === undefined ? {} : { connectionName: name }),
      query,
      completer: isAuthenticatedServicePrincipal(actor)
        ? undefined
        : {
            userId: actor.id,
            firstPartySessionId: firstParty ? actor.sessionId : undefined
          },
      mayUse: (resource) => context.access.authorize(CONNECTION_ACTIONS.use, resource).allowed,
      mayWrite: (resource) => context.access.authorize(CONNECTION_ACTIONS.write, resource).allowed,
      audit: signInAudit(context),
      signal: context.runtime.signal
    });
    // What the outside system offers may depend on the account that signed in.
    if ((await required().credentialMode(completed.connectionName)) === "shared")
      await requestDiscovery(completed.connectionName);
    return { location: completed.location };
  }

  for (const id of [
    "connections.oauth_complete",
    "connections.oauth_complete_connection"
  ] as const) {
    route.operation(apiOperations[id], {
      // Whose sign-in it is and the right on the Connection are checked once the state is read.
      authorize: () => ({ allowed: true }),
      module: CONNECTIONS_MODULE,
      execute: (input, context) => completeSignIn(input, context),
      // The administrator who approved has no session on the instance as a rule: the return is
      // told by its query before the call was let in.
      redirectOnError: (error, request) =>
        connections?.oauthLandingUrl(
          ...(adminConsentReturnOf(request) ?? signInOutcomeOf(error, request))
        )
    });
  }

  route.operation(apiOperations["connections.disconnect"], {
    authorize: (input, { access }) => authorizeSignIn(access, input.name),
    resource: connectionResource,
    // The tokens are deleted and the grant revoked at the provider: a new sign-in is the way
    // back, never a revert.
    module: CONNECTIONS_MODULE,
    execute: async (input, context) => {
      if ((await required().credentialMode(input.name)) === "user") {
        const starter = signInStarter(context.actor);
        if (starter.authSessionId.startsWith("key:")) throw personalConnectionBrowserError();
      }
      return required().disconnect(input.name, {
        actor: auditActorFromIdentity(context.actor),
        correlationId: context.correlationId
      });
    }
  });

  route.operation(apiOperations["connections.list_tools"], {
    // The list decides the right per Connection. A caller without one receives an empty list.
    authorize: () => ({ allowed: true }),
    module: CONNECTIONS_MODULE,
    execute: (_input, context) =>
      connections
        ? connections.listTools(
            (resource) => context.access.authorize(CONNECTION_ACTIONS.read, resource).allowed
          )
        : { connections: [] }
  });

  route.operation(apiOperations["connections.connector_types"], {
    // What a Connection can be made of, for whoever may make one or change one: a writer of a
    // single Connection reads its type's form on the Connection's page. The list names the
    // build's types and the catalogue's entries, nothing of any Connection.
    authorize: (_input, { access }) =>
      access.holdsGrantAt(CONNECTION_ACTIONS.write, ["asset"])
        ? { allowed: true }
        : decide(access, CONNECTION_ACTIONS.write, { kind: CONNECTION_ASSET_KIND }),
    module: CONNECTIONS_MODULE,
    execute: (_input, context) =>
      connections
        ? connections.connectorTypes(
            decide(context.access, CONNECTION_ACTIONS.write, { kind: CONNECTION_ASSET_KIND })
              .allowed
          )
        : { types: [] }
  });
}

/**
 * `connection.write` at instance scope: a grant on one Connection or in one workspace does not
 * set what holds for everybody's own Connections.
 */
function instanceWrite(access: ActorAccess): OperationAuthorization {
  const decision = access.authorize(CONNECTION_ACTIONS.write);
  return decision.allowed
    ? { allowed: true }
    : { allowed: false, action: CONNECTION_ACTIONS.write, reason: decision.reason };
}

/** What the call touches, as its run and its events name it. */
function connectionResource(input: { name: string }): OperationResource {
  return { kind: CONNECTION_ASSET_KIND, id: input.name, name: input.name };
}

/**
 * Who starts a sign-in: a person in their first-party session, or through their personal API
 * key. A service principal, a Workflow Run and an embedding host's session token are refused:
 * the account a Connection signs in to is chosen by a person in a browser.
 */
function signInStarter(actor: AuthenticatedIdentity): { userId: string; authSessionId: string } {
  if (!isAuthenticatedServicePrincipal(actor)) {
    if (callerPresence(actor) === "personal_key" && actor.delegatedActor?.kind === "api_key") {
      return { userId: actor.id, authSessionId: `key:${actor.delegatedActor.id}` };
    }
    if (isFirstPartyPerson(actor) && actor.sessionId !== undefined) {
      return { userId: actor.id, authSessionId: actor.sessionId };
    }
  }
  throw connectionOAuthError("oauth_requires_person");
}

/**
 * The outcome a refused callback lands with: its reason, never the text of an error, and the
 * Connection's name where the refusal knows it.
 */
/** The landing of a return from the admin-consent link, read from the unchecked request. */
function adminConsentReturnOf(request: {
  query: unknown;
  params: unknown;
}): [outcome: string, connectionName?: string] | undefined {
  const query =
    typeof request.query === "object" && request.query !== null ? request.query : undefined;
  if (query === undefined) return undefined;
  const returned = connectionAdminConsentReturnOf({
    state: Reflect.get(query, "state"),
    error: Reflect.get(query, "error")
  });
  if (returned === undefined) return undefined;
  const named = connectionNameParamsSchema.safeParse(request.params);
  return named.success ? [returned, named.data.name] : [returned];
}

function signInOutcomeOf(
  error: unknown,
  request: { params: unknown }
): [outcome: string, connectionName?: string] {
  const outcome =
    connectionOAuthReasonOf(error) ??
    connectionCallReasonOf(error) ??
    (!isAppError(error)
      ? "failed"
      : error.code === "UNAUTHENTICATED"
        ? "oauth_requires_person"
        : error.code === "FORBIDDEN"
          ? "forbidden"
          : "failed");
  const details = isAppError(error) ? error.details : undefined;
  const named =
    typeof details === "object" && details !== null && "connection" in details
      ? connectionNameParamsSchema.shape.name.safeParse(details.connection)
      : undefined;
  if (named?.success) return [outcome, named.data];
  // Signed in nowhere here: the Connection's own callback address names it, so the landing
  // offers to start its sign-in again once the person is signed in.
  const own =
    outcome === "oauth_requires_person"
      ? connectionNameParamsSchema.safeParse(request.params)
      : undefined;
  return own?.success ? [outcome, own.data.name] : [outcome];
}
