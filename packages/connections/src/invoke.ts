import {
  CONNECTOR_TEST_STATUSES,
  connectionCallError,
  connectionCallReasonOf,
  isAppError,
  raceSignal,
  withDeadline,
  type ConnectionCallReason,
  type ConnectionHealth,
  type ConnectorContext,
  type ConnectorTestStatus,
  type ConnectorTypeDefinition,
  type Logger
} from "@work-shape/catalyst-core";
import type { ConnectionOperationSourceDeps, StoredConnection } from "./connection-reads";
import {
  NO_CREDENTIALS,
  openConnectorContext,
  type OpenConnectorContextInput
} from "./connector-context";

// The one way the platform asks a Connector type for anything: a call, a test, a probe of a
// person's own server, a discovery, or the opening of a document source. It holds the time
// limit together with the caller's signal, opens the context, keeps a type that ignores the
// signal from holding its caller, names the reason of a failure, and writes what the failure
// says about the Connection's health by one rule for all five.

/**
 * The longest one call of a Connection may take, in milliseconds, from the egress check to
 * the result. A Connector type may set a shorter time and never a longer one. A call that
 * takes longer is stopped and answers `upstream_timeout`.
 */
export const CONNECTION_CALL_TIMEOUT_MS = 30_000;

/**
 * How long a failed call waits for the write of the Connection's health. The call holds its
 * slot while it waits, so a store that does not answer costs a slot this long and no longer.
 */
export const CONNECTION_HEALTH_WRITE_TIMEOUT_MS = 2_000;

/** What the platform asks the type for. */
export type ConnectorPurpose = "call" | "test" | "probe" | "discover" | "source";

/**
 * What an invocation failed with, as the health reads it: the reason of an error, or the
 * answer of a test or a probe that was not `ready`.
 */
export type ConnectorFailure = ConnectionCallReason | Exclude<ConnectorTestStatus, "ready">;

/** The time one invocation of the type may take: the type's own, never beyond the platform's. */
export function connectorTimeLimitMs(type: Pick<ConnectorTypeDefinition, "limits">): number {
  return Math.min(type.limits.callTimeoutMs, CONNECTION_CALL_TIMEOUT_MS);
}

/**
 * Reasons that are about who asked, not about the Connection. Nothing is written for them,
 * whatever was asked: a person without a mapping or outside a region tells nobody else
 * anything.
 */
const ABOUT_THE_ASKER: ReadonlySet<string> = new Set<ConnectionCallReason>([
  "person_context_unmapped",
  "person_context_app_unavailable",
  "personal_connection_context",
  "personal_connection_region",
  "shared_chat_not_used"
]);

/**
 * The health a failure leaves, or nothing where the health stays as it is. The same reason
 * says the same everywhere:
 *
 * - The credential cannot be read: `secret_unreadable`.
 * - Nothing to call with is set up, no secret, no sign-in, or the server asks for a credential
 *   the request did not carry: `needs_configuration`.
 * - What is set up was refused, or the system cannot be reached: `failed`. The reason, kept as
 *   the error code, tells the page which, such as "sign in again".
 *
 * A test and a probe ask whether the Connection works, so anything else they meet is `failed`
 * too. A call, a discovery or a source that fails for anything else failed for itself: one
 * operation's refusal or one slow answer says nothing of the next.
 */
export function connectionHealthAfter(
  purpose: ConnectorPurpose,
  failure: ConnectorFailure | undefined
): ConnectionHealth | undefined {
  switch (failure) {
    case "secret_unreadable":
      return "secret_unreadable";
    case "connection_not_configured":
    case "connection_not_connected":
    case "oauth_required":
    case "token_required":
      return "needs_configuration";
    case "upstream_unauthorized":
    case "connection_needs_reconnect":
    case "connection_unavailable":
      return "failed";
    // An administrator turned it off; it is not broken.
    case "connection_disabled":
      return undefined;
  }
  if (failure !== undefined && ABOUT_THE_ASKER.has(failure)) return undefined;
  return purpose === "test" || purpose === "probe" ? "failed" : undefined;
}

/** Whether a refusal says the sign-in lacks a scope, which leaves it connected. */
export function lacksScope(error: unknown): boolean {
  return (
    isAppError(error) &&
    typeof error.details === "object" &&
    error.details !== null &&
    "cause" in error.details &&
    error.details.cause === "insufficient_scope"
  );
}

/** What a caller adds to the context beyond the Connection, the egress and the credential. */
type ConnectorContextInput = Omit<
  OpenConnectorContextInput,
  "type" | "connection" | "egress" | "credentials" | "signal"
>;

/** One invocation as its work sees it. */
export interface ConnectorSession {
  /** Ends at the time limit or when the caller stops. The context is handed it. */
  readonly signal: AbortSignal;
  /**
   * Throws `upstream_timeout` once the time is up or the caller stopped. It reads the clock,
   * so work that gives the timer no turn, such as compiling schemas, is ended by it too.
   */
  check(): void;
  /**
   * Waits for work of the platform's own under the time limit, such as a store read. What it
   * refuses says nothing about the Connection.
   */
  race<T>(work: Promise<T>): Promise<T>;
  /** Opens the context: settings, then egress, then the credential. */
  open(input?: ConnectorContextInput): Promise<ConnectorContext>;
  /** Waits for the type's own work under the time limit. Its failure is the Connection's. */
  connector<T>(work: Promise<T>): Promise<T>;
}

export type InvokeConnectorDeps = Pick<
  ConnectionOperationSourceDeps,
  "clientInstanceId" | "stores" | "egress" | "credentials"
> & { logger?: Pick<Logger, "warn">; now?: () => Date };

/** The Connection as it was read, with the type it is invoked through. */
export type ConnectorTarget = Pick<
  StoredConnection,
  "assetId" | "revision" | "config" | "state"
> & {
  type: ConnectorTypeDefinition;
};

export interface InvokeConnectorOptions {
  /** The caller's signal. A stop by the caller says nothing about the Connection. */
  signal?: AbortSignal;
  /** Instead of the type's time limit: a discovery's, which bounds what it does with the answer too. */
  timeoutMs?: number;
  /**
   * `false` writes nothing: a call sent to the test credential, whose failure is not the live
   * credential's, or a person's own discovery. A function writes a failure instead of the
   * default, as a discovery does under the revision it read.
   */
  record?:
    | false
    | ((failure: {
        health: ConnectionHealth | undefined;
        reason: ConnectionCallReason | undefined;
      }) => Promise<void>);
}

export type ConnectorOutcome<T> =
  | { ok: true; value: T; recordedAt?: string }
  | {
      ok: false;
      error: unknown;
      reason: ConnectionCallReason | undefined;
      /** The caller stopped it. */
      stopped: boolean;
      recordedAt?: string;
    };

function isTestStatus(value: unknown): value is ConnectorTestStatus {
  return CONNECTOR_TEST_STATUSES.some((status) => status === value);
}

/**
 * Runs `work` against the Connector type of `connection` for `purpose` and writes what its
 * outcome says about the Connection's health. Never throws for anything the type or the
 * outside system did; an error of the health write of a test or a probe leaves as it is.
 *
 * The time limit is the type's, or `options.timeoutMs`, joined to `options.signal`. The whole
 * work is raced against it, so it never outlives its time. Only what the context or the type
 * refused (`session.open`, `session.connector`) says something of a call's, a discovery's or
 * a source's Connection; a test and a probe are about the Connection whatever they meet. The
 * deadline of a source is the session of its capability, which outlives this function: it
 * ends with its time, not when the source is open.
 */
export async function invokeConnector<T>(
  deps: InvokeConnectorDeps,
  connection: ConnectorTarget,
  purpose: ConnectorPurpose,
  work: (session: ConnectorSession) => Promise<T>,
  options: InvokeConnectorOptions = {}
): Promise<ConnectorOutcome<T>> {
  const deadline = withDeadline(
    options.signal,
    options.timeoutMs ?? connectorTimeLimitMs(connection.type)
  );
  const timeout = () => connectionCallError("upstream_timeout");
  const refusedByConnector = new Set<unknown>();
  const connectorStep = async <V>(step: Promise<V>): Promise<V> => {
    try {
      return await raceSignal(step, deadline.signal, timeout);
    } catch (error) {
      refusedByConnector.add(error);
      throw error;
    }
  };
  const session: ConnectorSession = {
    signal: deadline.signal,
    check() {
      if (deadline.signal.aborted || deadline.timedOut()) throw timeout();
    },
    race: (step) => raceSignal(step, deadline.signal, timeout),
    open: (input = {}) =>
      connectorStep(
        openConnectorContext({
          ...input,
          type: connection.type,
          connection: {
            id: connection.assetId,
            revision: connection.revision,
            config: connection.config
          },
          egress: deps.egress,
          credentials: deps.credentials ?? NO_CREDENTIALS,
          signal: deadline.signal
        })
      ),
    connector: connectorStep
  };

  let outcome: ConnectorOutcome<T>;
  try {
    outcome = { ok: true, value: await raceSignal(work(session), deadline.signal, timeout) };
  } catch (error) {
    outcome = {
      ok: false,
      error,
      // Only the reason is read. The text of the error is the type's or the outside system's.
      reason: deadline.signal.aborted ? "upstream_timeout" : connectionCallReasonOf(error),
      stopped: options.signal?.aborted === true
    };
  }
  if (purpose !== "source" || !outcome.ok) deadline.dispose();

  const tests = purpose === "test" || purpose === "probe";
  const answered = tests && outcome.ok && isTestStatus(outcome.value) ? outcome.value : undefined;
  if (outcome.ok && !tests) return outcome;
  if (options.record === false) return outcome;
  if (!outcome.ok && (outcome.stopped || (outcome.reason && ABOUT_THE_ASKER.has(outcome.reason)))) {
    return outcome;
  }
  const reason = outcome.ok ? undefined : outcome.reason;
  const failure: ConnectorFailure | undefined =
    answered === "ready" ? undefined : (reason ?? answered);
  const saysSomething = tests || (!outcome.ok && refusedByConnector.has(outcome.error));
  const health =
    outcome.ok && answered === "ready"
      ? "ok"
      : !saysSomething || (!outcome.ok && lacksScope(outcome.error))
        ? undefined
        : connectionHealthAfter(purpose, failure);

  if (typeof options.record === "function") {
    if (!outcome.ok) await options.record({ health, reason });
    return outcome;
  }
  if (tests) {
    const recordedAt = (deps.now?.() ?? new Date()).toISOString();
    await deps.stores.connections.putConnectionState({
      clientInstanceId: deps.clientInstanceId,
      connectionAssetId: connection.assetId,
      health: health ?? connection.state?.health ?? "unknown",
      lastTestedAt: recordedAt,
      lastErrorCode: answered === "ready" ? null : (failure ?? "unavailable")
    });
    return { ...outcome, recordedAt };
  }
  if (health !== undefined && reason !== undefined) {
    await recordFailedHealth(deps, connection, health, reason);
  }
  return outcome;
}

/**
 * Writes what a failed call or source says about the Connection. A row that says it already
 * is left alone, so an outage costs one write and not one per call. A write that fails, or
 * one that is not answered within `CONNECTION_HEALTH_WRITE_TIMEOUT_MS`, changes nothing about
 * how the call ends.
 */
async function recordFailedHealth(
  deps: InvokeConnectorDeps,
  connection: ConnectorTarget,
  health: ConnectionHealth,
  reason: ConnectionCallReason
): Promise<void> {
  if (connection.state?.health === health && connection.state.lastErrorCode === reason) return;
  const deadline = withDeadline(undefined, CONNECTION_HEALTH_WRITE_TIMEOUT_MS);
  try {
    await raceSignal(
      deps.stores.connections.putConnectionState({
        clientInstanceId: deps.clientInstanceId,
        connectionAssetId: connection.assetId,
        health,
        lastErrorCode: reason
      }),
      deadline.signal,
      () => new Error("The write took too long")
    );
  } catch {
    deps.logger?.warn(
      { connection: connection.config.name, reason },
      "The health of a Connection could not be written after a failed call"
    );
  } finally {
    deadline.dispose();
  }
}
