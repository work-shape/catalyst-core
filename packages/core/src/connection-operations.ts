import type { ConnectionCredentialMode } from "@work-shape/catalyst-asset-schemas";
import { CONNECTION_OPERATION_STATUSES } from "@work-shape/catalyst-asset-schemas";
import {
  CONNECTION_NAME_MAX_LENGTH,
  CONNECTION_NAME_PATTERN,
  CONNECTION_OPERATION_NAME_MAX_LENGTH,
  CONNECTION_OPERATION_NAME_PATTERN,
  EGRESS_UNRESOLVED,
  type ConnectionExposure,
  type ConnectionOperationEffect,
  type ConnectorOperationDescriptor
} from "./connections";
import { AppError, isAppError, type AppErrorCode } from "./errors";
import { callerPresence, type AuthenticatedIdentity } from "./identity";
import type { OperationOrigin } from "./operations";

// What an accepted operation of a Connection is called, who may reach it from where, what a
// discovery leaves behind, and why a call of one is refused. The Connection itself, its
// Connector type, the egress check and the credential are in `connections.ts`.

/**
 * The prefix of every operation that comes from a Connection: `connection.<name>.<operation>`.
 * It is singular. Operations that manage Connections use the plural `connections.`.
 */
export const CONNECTION_OPERATION_PREFIX = "connection.";

/** The operation name an agent, an App and a Workflow hold for one accepted operation. */
export function connectionOperationName(connection: string, operation: string): string {
  return `${CONNECTION_OPERATION_PREFIX}${connection}.${operation}`;
}

/**
 * The Connection and the operation a name stands for, or nothing where the name is not one of
 * a Connection. Neither part holds a dot, so the name splits in one way only.
 */
export function parseConnectionOperationName(
  name: string
): { connection: string; operation: string } | undefined {
  if (!name.startsWith(CONNECTION_OPERATION_PREFIX)) return undefined;
  const rest = name.slice(CONNECTION_OPERATION_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot < 0) return undefined;
  const connection = rest.slice(0, dot);
  const operation = rest.slice(dot + 1);
  if (
    connection.length > CONNECTION_NAME_MAX_LENGTH ||
    !CONNECTION_NAME_PATTERN.test(connection) ||
    operation.length > CONNECTION_OPERATION_NAME_MAX_LENGTH ||
    !CONNECTION_OPERATION_NAME_PATTERN.test(operation)
  ) {
    return undefined;
  }
  return { connection, operation };
}

/**
 * The action a refusal names when an operation is not exposed to the surface that called it:
 * `connection_exposure:<exposure>`. No grant carries it. It exists so the refusal says what
 * was asked, as `agent_tool:<name>` does for a tool an agent does not list.
 */
export const CONNECTION_EXPOSURE_ACTION_PREFIX = "connection_exposure:";

/**
 * The exposure an operation needs to be called from an origin. An agent needs `agent`, an App
 * `bridge`, a Workflow `workflow`, the CLI and an MCP client `outside`. Nothing is answered for
 * an origin no exposure admits, which is refused: a person in the browser outside an App and a
 * schedule reach a Connection's operation only through an agent, an App or a Workflow.
 */
export function exposureOfOrigin(origin: OperationOrigin): ConnectionExposure | undefined {
  switch (origin.kind) {
    case "agent":
      return "agent";
    case "app":
      return "bridge";
    case "workflow":
      return "workflow";
    case "cli":
    case "mcp":
      return "outside";
    case "user":
    case "schedule":
      return undefined;
  }
}

/**
 * Whether a call is an outside client's: it came over an API credential (origin `cli` or
 * `mcp`), or it is made for a person's API key from any origin, as a step of a test run the key
 * started is. What such a call answers leaves the instance for a computer the instance does
 * not control, so a Connection's data reaches it only through an operation exposed to
 * `outside` (connections-and-secrets.md, Exposure to outside clients).
 */
export function isOutsideCall(actor: AuthenticatedIdentity, origin: OperationOrigin): boolean {
  return exposureOfOrigin(origin) === "outside" || callerPresence(actor) === "personal_key";
}

/**
 * The mode of a Connection's credential: `shared`, one credential for everyone who may use it,
 * or `user`, a personal connection on which each person acts with their own account (CS-9).
 */
export type { ConnectionCredentialMode } from "@work-shape/catalyst-asset-schemas";

/** The only exposure a personal connection accepts: its owner's token is used in an agent run. */
const PERSONAL_CONNECTION_EXPOSURE: ConnectionExposure = "agent";

/**
 * Why a Connection of the mode may not list the exposure, or nothing where it may. A personal
 * connection accepts `agent` only, so its data never reaches an App, a Workflow or a tool
 * outside the instance.
 */
export function connectionExposureRefusal(
  credentialMode: ConnectionCredentialMode,
  exposure: ConnectionExposure
): string | undefined {
  if (credentialMode !== "user" || exposure === PERSONAL_CONNECTION_EXPOSURE) return undefined;
  return exposure === "outside"
    ? "A personal connection cannot be exposed to outside clients (CLI, MCP): it accepts only the exposure 'agent'"
    : `A personal connection accepts only the exposure 'agent', not '${exposure}'`;
}

/** One tool as the last discovery read it. Untrusted data. */
export interface ConnectionCatalogEntry extends Omit<
  ConnectorOperationDescriptor,
  | "conversationFileFields"
  | "producesFiles"
  | "producesConversationFiles"
  | "streamsInputFiles"
  | "answersStatusOnly"
  | "changeClass"
> {
  /**
   * sha256, hex, over the canonical JSON of name, description, inputSchema, outputSchema and
   * proposedEffect.
   */
  fingerprint: string;
}

/** What `connection_state.catalog` holds. A stored value of another shape is read as none. */
export interface ConnectionCatalog {
  version: 1;
  discoveredAt: string;
  entries: ConnectionCatalogEntry[];
  /**
   * The fingerprint each accepted operation was pinned to at its first discovery, by operation
   * name. A later discovery never changes a pin.
   */
  pinned: Record<string, string>;
}

/** Whether an accepted operation can be called now, and if not, why. Only `ready` is callable. */
export type ConnectionOperationStatus = (typeof CONNECTION_OPERATION_STATUSES)[number];

/**
 * Why a call of a Connection is refused or fails, each with the error code it travels under.
 * The reason is the `details.reason` of the `AppError`. It is also the first word of the
 * message where the platform speaks to an administrator (a test, a discovery). The error a
 * call of an operation ends with says `CONNECTION_CALL_SENTENCES` instead.
 */
export const CONNECTION_CALL_REASONS = {
  /** The Connection is disabled, cannot be reached, or its secret cannot be read. */
  connection_unavailable: "CONFLICT",
  connection_disabled: "CONFLICT",
  connection_not_configured: "CONFLICT",
  person_context_unmapped: "FORBIDDEN",
  /** An App called a Connection that sends person context, which Apps do not send yet. */
  person_context_app_unavailable: "FORBIDDEN",
  secret_unreadable: "CONFLICT",
  /** The Connection signs in at the outside system, and no sign-in is connected for it. */
  personal_connection_context: "FORBIDDEN",
  personal_connection_region: "FORBIDDEN",
  /**
   * In a chat others read, the person or the administration keeps the person's own Connection
   * out (SPC-2). The details name who: `setBy` is `person` or `admin`.
   */
  shared_chat_not_used: "FORBIDDEN",
  connection_not_connected: "CONFLICT",
  /** The outside system refused the Connection's sign-in; someone has to sign in again. */
  connection_needs_reconnect: "CONFLICT",
  /**
   * A call of a draft was sent to the Connection's test credential (ADR-0031), which is gone or
   * no longer fits the Connection. It is never made with the live credential instead.
   */
  test_target_missing: "CONFLICT",
  operation_unknown: "NOT_FOUND",
  operation_disabled: "CONFLICT",
  operation_needs_review: "CONFLICT",
  egress_denied: "FORBIDDEN",
  input_invalid: "VALIDATION_FAILED",
  /** The result is larger than the type allows or does not fit the output schema. */
  output_invalid: "CONFLICT",
  /** The result holds the credential the call injected. */
  output_rejected: "CONFLICT",
  upstream_unauthorized: "CONFLICT",
  upstream_rate_limited: "RATE_LIMITED",
  /**
   * The operation's own `limits` on the Connection are full for the whole instance: as many
   * calls are running, or as many started within the period, as they allow. Nothing was sent.
   */
  rate_limited: "RATE_LIMITED",
  upstream_timeout: "TIMEOUT",
  /** The outside system reported a failure. Its text is not passed on. */
  upstream_error: "CONFLICT",
  /**
   * The outside system answered 409: what the call would change conflicts with what is there,
   * or with another call under the same key. The same call again is answered the same.
   */
  upstream_conflict: "CONFLICT",
  /** Every slot of the Connection stayed taken for as long as a call waits for one. */
  connection_busy: "CONFLICT",
  /**
   * Checking the input or the result by the schema the outside system gave the operation took
   * longer than a check may. The check was stopped.
   */
  schema_check_timeout: "TIMEOUT",
  /** No check by the outside system's schema could be made: none was free, or its thread ended. */
  schema_check_unavailable: "CONFLICT",
  /**
   * The stored schema of the operation is over a bound of a schema an outside system may
   * give: its size, its depth, its `$ref`, its regular expressions or the length of one. The
   * operation is not called until the outside system lists a schema within the bounds.
   */
  schema_too_large: "CONFLICT",
  schema_too_deep: "CONFLICT",
  schema_too_many_refs: "CONFLICT",
  schema_too_many_patterns: "CONFLICT",
  schema_pattern_too_long: "CONFLICT",
  /** A mailbox folder the call names is not in the Connection's folders, or not on the server. */
  folder_not_found: "NOT_FOUND",
  /** A message the call names is outside the Connection's folders, or no longer there. */
  message_not_found: "NOT_FOUND",
  /** A paging cursor of an earlier call no longer fits the folder: start again without it. */
  cursor_expired: "CONFLICT",
  /**
   * The mail server can move a message neither with MOVE nor by removing that one message after
   * a copy (UIDPLUS). Nothing was moved.
   */
  move_unsupported: "CONFLICT",
  /**
   * A mail attachment is larger than one call saves (25 MiB each, 50 MiB together). Answered
   * per attachment beside the ones that were saved.
   */
  attachment_too_large: "VALIDATION_FAILED",
  /** A draft would carry more than 25 MiB of attachments, forwarded ones included. */
  draft_too_large: "VALIDATION_FAILED",
  /** A file or folder the call names is outside the Connection's boundary, or is gone. */
  item_not_found: "NOT_FOUND",
  /**
   * A Workflow's write granted `within` (AW-3) in a run its connector event did not start, or
   * that names no container: the grant applies only inside the container of that event.
   */
  outside_run_container: "FORBIDDEN",
  /** The conversation file the input names is not one the caller may open in this conversation. */
  input_file_unavailable: "NOT_FOUND",
  /** The conversation file the input names is over `CONNECTION_INPUT_FILE_MAX_BYTES`. */
  input_file_too_large: "VALIDATION_FAILED",
  /**
   * The conversation file an operation that `streamsInputFiles` is handed is over
   * `CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES`.
   */
  input_file_over_transfer_limit: "VALIDATION_FAILED",
  /** Something else already has the name the call would write. Nothing was changed. */
  target_exists: "CONFLICT",
  /** The item changed since the call read it, so the call did not replace or delete it. */
  target_changed: "CONFLICT",
  /** The item is one the Connection never changes, such as an allowed folder itself. */
  item_protected: "CONFLICT",
  /** The operation saves a file, and this call has no conversation to save it in. */
  output_file_unavailable: "CONFLICT",
  /**
   * The file is over `CONNECTION_OUTPUT_FILE_MAX_BYTES` or the room the workspace has left, or,
   * into the conversation's files, over `CONNECTION_CONVERSATION_FILE_MAX_BYTES`.
   */
  output_file_too_large: "VALIDATION_FAILED"
} as const satisfies Record<string, AppErrorCode>;

export type ConnectionCallReason = keyof typeof CONNECTION_CALL_REASONS;

/**
 * The reasons a call may fail for today and not tomorrow: the outside system was not there,
 * was busy, reported a failure of its own or did not answer in time. A changing call that
 * carried its key to the outside system and failed for one of them is made again under the
 * key. A conflict, a refused credential and everything the platform refuses itself are none.
 */
export const CONNECTION_TRANSIENT_CALL_REASONS: ReadonlySet<ConnectionCallReason> = new Set([
  "connection_unavailable",
  "connection_busy",
  "upstream_error",
  "upstream_timeout",
  "upstream_rate_limited",
  "rate_limited"
]);

/** What each reason says where the caller adds nothing. No sentence holds a value of a call. */
const CONNECTION_CALL_MESSAGES: Record<ConnectionCallReason, string> = {
  connection_unavailable: "the Connection cannot be used now",
  connection_disabled: "the Connection is disabled",
  connection_not_configured: "the Connection has no usable credential or settings",
  person_context_unmapped: "the acting identity has no person context on this Connection",
  person_context_app_unavailable: "person context is not available in Apps yet",
  secret_unreadable: "the stored secret of the Connection cannot be read",
  personal_connection_context:
    "personal connections require an owner-authorized agent in an owner-only conversation",
  personal_connection_region:
    "personal connections require model routes in a region the instance allows for them",
  shared_chat_not_used: "the personal connection is not used in chats others read",
  connection_not_connected: "nobody has signed in to the outside system for the Connection",
  connection_needs_reconnect: "the outside system refused the Connection's sign-in",
  test_target_missing:
    "the Connection's test credential is gone or no longer fits its settings; the call was not made",
  operation_unknown: "the Connection has no such operation now",
  operation_disabled: "the operation is disabled",
  operation_needs_review: "the outside system changed the operation and the change is not accepted",
  egress_denied: "the target is not allowed by the instance's egress list",
  input_invalid: "the input does not fit the operation's schema",
  output_invalid: "the result is too large or does not fit the operation's schema",
  output_rejected: "the result holds the Connection's credential and was discarded",
  upstream_unauthorized: "the outside system refused the Connection's credential",
  upstream_rate_limited: "the outside system limits the rate of calls",
  rate_limited: "the operation's limits on the Connection allow no further call now",
  upstream_timeout: "the outside system did not answer in time",
  upstream_error: "the outside system reported a failure",
  upstream_conflict: "the outside system answered 409 Conflict",
  connection_busy: "too many calls of the Connection are running",
  schema_check_timeout: "the check against the operation's schema took too long and was stopped",
  schema_check_unavailable: "the check against the operation's schema could not be made now",
  schema_too_large: "the operation's schema is larger than the platform takes",
  schema_too_deep: "the operation's schema is nested deeper than the platform takes",
  schema_too_many_refs: "the operation's schema holds more references than the platform takes",
  schema_too_many_patterns:
    "the operation's schema holds more regular expressions than the platform takes",
  schema_pattern_too_long:
    "a regular expression of the operation's schema is longer than the platform takes",
  folder_not_found: "the folder is not one of the Connection's folders or is not on the server",
  message_not_found: "the message is not in the Connection's folders or is gone",
  cursor_expired: "the cursor no longer fits the folder",
  move_unsupported: "the mail server cannot move a single message; nothing was moved",
  attachment_too_large: "the attachment is larger than a call saves",
  draft_too_large: "the draft would carry more attachments than a draft holds; nothing was written",
  item_not_found: "the item is outside the Connection's boundary or is gone",
  outside_run_container:
    "granted writes run only in a run its connector event started, inside that event's container",
  input_file_unavailable: "the file is not available to this call in this conversation",
  input_file_too_large: "the file is larger than a Connection call takes",
  input_file_over_transfer_limit: "the file is larger than one file transfer of a Connection takes",
  target_exists: "something else already has this name; nothing was changed",
  target_changed: "the item changed since it was read; nothing was changed",
  item_protected: "the connection never changes this item",
  output_file_unavailable: "the call has no conversation to save a file in",
  output_file_too_large: "the file is larger than a Connection call may save"
};

/**
 * The error of a refused or failed Connection call. It carries the reason and nothing else:
 * no upstream body, no address, no raw header and no setting. Numeric retry advice may
 * travel with it. `message` is a sentence of the
 * platform's own code, never text an outside system sent.
 */
export function connectionCallError(
  reason: ConnectionCallReason,
  message?: string,
  retryAfterSeconds?: number
): AppError {
  return new AppError(
    CONNECTION_CALL_REASONS[reason],
    `${reason}: ${message ?? CONNECTION_CALL_MESSAGES[reason]}`,
    {
      reason,
      ...(retryAfterSeconds !== undefined &&
      Number.isFinite(retryAfterSeconds) &&
      retryAfterSeconds >= 0
        ? { retryAfterSeconds }
        : {})
    }
  );
}

function isConnectionCallReason(value: unknown): value is ConnectionCallReason {
  return typeof value === "string" && Object.hasOwn(CONNECTION_CALL_REASONS, value);
}

/** Where an administrator looks after a Connection, as the sentences name it. */
const WHERE = "Studio > Connections";

/** Where an administrator gives a right, as the sentence of a missing right names it. */
const WHERE_RIGHTS = "Settings > All workspaces > Access";

/** The longest display name a sentence repeats. A longer one is cut. */
export const CONNECTION_NAME_IN_SENTENCE_MAX_LENGTH = 80;

/**
 * What a failed call of a Connection operation tells the caller, one entry per reason. The
 * reader is an agent's model that words the answer for a person, or the person. Each entry
 * says what happened, whether trying again makes sense and who can act. `c` is the Connection
 * by its display name ("the connection Sample business"). `effect` is the effect of the
 * operation where the call knows it. No entry holds a host, a port, a reason code, the value
 * of a credential or text an outside system sent.
 */
/**
 * The sentence of an operation whose stored description is over a limit. The limits are those
 * of `connections/src/json-schema.ts`; a test holds the two together.
 */
const overLimit =
  (limit: string) =>
  (c: string): string =>
    `This action of ${c} cannot be used because its description is over a limit of the platform: ${limit}. Trying again will not help until the outside system describes the action within the limit. An administrator can check the action under ${WHERE}.`;

const CONNECTION_CALL_SENTENCES: Record<
  ConnectionCallReason,
  (c: string, effect: ConnectionOperationEffect | undefined) => string
> = {
  connection_disabled: (c) =>
    `${c} is switched off. Trying again will not help. An administrator can enable it under ${WHERE}.`,
  connection_unavailable: (c) =>
    `${c} cannot be used right now. Trying again later may work. If it keeps failing, an administrator can check it under ${WHERE}.`,
  connection_not_configured: (c) =>
    `${c} is not set up completely, so it cannot be used. Trying again will not help. An administrator can see what is missing under ${WHERE}.`,
  person_context_unmapped: (c) =>
    `${c} cannot be used because the account making this call has no person context. Trying again will not help until an administrator maps it under ${WHERE}.`,
  person_context_app_unavailable: (c) =>
    `${c} sends the person context of whoever calls it, which is not available in Apps yet. Trying again will not help. An administrator can remove App exposure or the person context header under ${WHERE}.`,
  secret_unreadable: (c) =>
    `${c} cannot be used because its stored credential cannot be read. Trying again will not help. An administrator can see what to do under ${WHERE}.`,
  personal_connection_context: () =>
    "A personal connection needs an owner-authorized agent run in a conversation only that person can read.",
  personal_connection_region: () =>
    "This instance cannot use personal Connections with its model setup.",
  shared_chat_not_used: () =>
    "This personal connection is not used in chats others read. It works in the person's own chats.",
  connection_not_connected: (c) =>
    `${c} cannot be used because nobody has signed in to the outside system for it. Trying again will not help until an administrator signs in under ${WHERE}.`,
  connection_needs_reconnect: (c) =>
    `${c} cannot be used because its sign-in at the outside system has ended. Trying again will not help until an administrator signs in again under ${WHERE}.`,
  test_target_missing: (c) =>
    `This test of a draft was not sent to ${c}: its test credential was removed, or no longer fits the connection's address or auth scheme. Nothing was sent with the live credential instead. Trying again will not help until an administrator sets the test credential again, or removes it, under ${WHERE}.`,
  operation_unknown: (c) =>
    `${c} does not offer this action at the moment. Trying again will not help. An administrator can check the actions of the connection under ${WHERE}.`,
  operation_disabled: (c) =>
    `This action of ${c} is switched off. Trying again will not help. An administrator can check it under ${WHERE}.`,
  operation_needs_review: (c) =>
    `This action of ${c} changed in the outside system and waits for a review. Trying again will not help until an administrator has accepted the change. The details are under ${WHERE}.`,
  egress_denied: (c) =>
    `The network path from this instance to the outside system of ${c} has not been allowed yet. The connection itself is switched on. Trying again will not help until an administrator allows the path. The state is shown under ${WHERE}.`,
  input_invalid: (c) =>
    `${c} did not run this action because the input does not fit what the action expects. Correct the input and try again.`,
  output_invalid: (c) =>
    `The answer of ${c} was too large or not in the expected form and was discarded. Asking for less may work. If it keeps failing, an administrator can check it under ${WHERE}.`,
  output_rejected: (c) =>
    `The answer of ${c} was discarded because it contained the connection's credential. Trying again will not help. An administrator can check it under ${WHERE}.`,
  upstream_unauthorized: (c) =>
    `The outside system refused the credential of ${c}. Trying again will not help. An administrator can see what to do under ${WHERE}.`,
  upstream_rate_limited: (c) =>
    `The outside system behind ${c} accepts no more calls for the moment. Wait a little before trying again.`,
  rate_limited: (c) =>
    `This action of ${c} has reached the number of calls this instance allows toward the outside system for now. Wait a little before trying again.`,
  // Only a call known to read is safe to repeat. Any other may have changed something.
  upstream_timeout: (c, effect) =>
    effect === "reading"
      ? `${c} did not answer in time. This action only reads, so trying again is safe. If it keeps failing, an administrator can check it under ${WHERE}.`
      : `${c} did not answer in time. If the action changes something, it is not known whether the change happened, so check before trying again. If it keeps failing, an administrator can check it under ${WHERE}.`,
  upstream_error: (c) =>
    `The outside system behind ${c} reported an error. Trying again later may work. If it keeps failing, an administrator can check it under ${WHERE}.`,
  upstream_conflict: (c) =>
    `The outside system behind ${c} refused the call with a conflict (HTTP 409): what it would change does not fit what is there. Trying again will not help.`,
  connection_busy: (c) => `Too many calls of ${c} are waiting right now. Try again in a moment.`,
  // The check of the input stops a call before it is sent, the check of the answer after.
  schema_check_timeout: (c, effect) =>
    effect === "reading"
      ? `Checking this action of ${c} against its description took too long, so the call was stopped. Trying again will not help for now. An administrator can check the action under ${WHERE}.`
      : `Checking this action of ${c} against its description took too long, so the call was stopped. If the action changes something, the change may have happened, so check before trying again. An administrator can check the action under ${WHERE}.`,
  schema_check_unavailable: (c, effect) =>
    effect === "reading"
      ? `This action of ${c} could not be checked against its description right now. Try again in a moment.`
      : `This action of ${c} could not be checked against its description right now. If the action changes something, the change may have happened, so check before trying again.`,
  schema_too_large: overLimit("it may take at most 256 KiB and 20,000 parts"),
  schema_too_deep: overLimit("it may be nested at most 64 levels deep"),
  schema_too_many_refs: overLimit("it may hold at most 200 references"),
  schema_too_many_patterns: overLimit("it may hold at most 100 text patterns"),
  schema_pattern_too_long: overLimit("a text pattern may have at most 1,000 characters"),
  folder_not_found: (c) =>
    `${c} does not read this folder: it is not one of the connection's folders, or the server no longer has it. Trying again will not help. An administrator can check the folders under ${WHERE}.`,
  message_not_found: (c) =>
    `${c} cannot find this message: it is outside the connection's folders, or it was moved or deleted. Trying again will not help; a new search finds the messages there now.`,
  cursor_expired: (c) =>
    `The page of results from ${c} cannot be continued because the folder changed on the server. Trying again with it will not help; a new search without it starts over.`,
  move_unsupported: (c) =>
    `${c} did not move the message because its mail server cannot move a single message without risking others. Nothing was moved, and trying again will not help; the person can move it in their mail program.`,
  attachment_too_large: (c) =>
    `${c} did not save this attachment because it is larger than one call saves: 25 MiB each, 50 MiB together. A file over 25 MiB cannot be saved, and the person can open it in their mail program; one left out because the call reached 50 MiB is saved by a call that names its part alone.`,
  draft_too_large: (c) =>
    `${c} did not write the draft because its attachments, forwarded ones included, come to more than the 25 MiB a draft holds. Nothing was written; leave out files or send them another way.`,
  item_not_found: (c) =>
    `${c} cannot reach this file or folder: it is outside the folders the connection may use, or it is gone. Trying again will not help. An administrator can check the folders under ${WHERE}.`,
  outside_run_container: (c) =>
    `This Workflow may change ${c} without asking only in a run its event started, and only inside the container of that event. This run was started another way, so nothing was changed. Trying again will not help.`,
  input_file_unavailable: (c) =>
    `${c} did not run this action because the file is not one that can be used from this conversation. Only a file attached to this conversation can be used. Nothing was sent, and trying again will not help.`,
  input_file_too_large: (c) =>
    `${c} did not run this action because the file is larger than the 25 MiB an action takes. Nothing was sent, and trying again will not help.`,
  input_file_over_transfer_limit: (c) =>
    `${c} did not run this action because the file is larger than the 256 MiB one file transfer takes. Nothing was sent, and trying again will not help. The file can be sent in smaller parts, such as a document split in two.`,
  target_exists: (c) =>
    `${c} did not write the file because a different item already has this name there. Nothing was changed, and trying again will not help. Choose another name, or ask the person what to do.`,
  target_changed: (c) =>
    `${c} changed nothing because the item was changed by someone else after it was read. Read it again, and ask the person whether to go on.`,
  item_protected: (c) =>
    `${c} does not change this item: it is a folder the connection is limited to, or a folder that holds items the connection keeps out. Trying again will not help; work on single files inside it instead.`,
  output_file_unavailable: (c) =>
    `${c} did not run this action because it saves a file, and only an agent in a conversation can receive one. Nothing was read.`,
  output_file_too_large: (c) =>
    `${c} did not save the file because it is larger than an action may save (50 MiB into the workspace, 25 MiB into the conversation's files), or than the room left in the workspace. Nothing was kept; remove files that are no longer needed, or ask the person to share a smaller file.`
};

/** The display name as one word group of a sentence: one line, no control character, bounded. */
function nameInSentence(displayName: string | undefined): string | undefined {
  const plain = (displayName ?? "")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim()
    .slice(0, CONNECTION_NAME_IN_SENTENCE_MAX_LENGTH)
    .trim();
  return plain === "" ? undefined : plain;
}

/** The Connection as a sentence names it. A caller that may not learn its name reads none. */
function connectionInSentence(displayName: string | undefined): string {
  const name = nameInSentence(displayName);
  return name === undefined ? "this connection" : `the connection ${name}`;
}

/**
 * The sentence of a reason for the Connection of that display name. A call that found no
 * Connection names none, and a call that does not know its effect is told as a changing one.
 */
export function connectionCallSentence(
  reason: ConnectionCallReason,
  displayName: string | undefined,
  effect?: ConnectionOperationEffect
): string {
  const sentence = CONNECTION_CALL_SENTENCES[reason](connectionInSentence(displayName), effect);
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}

/**
 * What a caller without the right `connection.use` is told. It is a refusal and reads as
 * one: nothing is broken and nothing is switched off, so no word of an outage is in it. The
 * right and the action stay in the denial beside this text.
 */
export function connectionUseDeniedSentence(displayName: string | undefined): string {
  return `The person making this request does not hold the right to use ${connectionInSentence(displayName)}. Nothing is wrong with the connection, and trying again will not help. An administrator can give the right under ${WHERE_RIGHTS}.`;
}

/**
 * Why a call made in a workspace a shared Connection is not available in was refused
 * (CONN-ACCESS-1): its "Available in" decides where it is used, whoever calls.
 */
export function connectionNotAvailableHereSentence(displayName: string | undefined): string {
  return `${capitalized(connectionInSentence(displayName))} is not available in this workspace. Nothing is wrong with the connection, and trying again will not help. An administrator can add the workspace under "Available in" on the connection's page.`;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The error a call of a Connection operation ends with: the code of the reason, the sentence
 * as its message and the reason as `details.reason`. The message reaches the caller whatever
 * the status, since it is the platform's own.
 */
export function connectionCallFailure(
  reason: ConnectionCallReason,
  displayName: string | undefined,
  details: Record<string, string | number> = {},
  effect?: ConnectionOperationEffect
): AppError {
  return new AppError(
    CONNECTION_CALL_REASONS[reason],
    connectionCallSentence(reason, displayName, effect),
    { ...details, reason },
    { exposeMessage: true }
  );
}

/**
 * The reason an error of a Connection call carries, or nothing for any other error. A listed
 * target that did not resolve (`egress_unresolved`) is `connection_unavailable` to a caller,
 * as a target is that resolves and does not answer.
 */
export function connectionCallReasonOf(error: unknown): ConnectionCallReason | undefined {
  if (!isAppError(error)) return undefined;
  const { details } = error;
  if (typeof details !== "object" || details === null || !("reason" in details)) return undefined;
  if (details.reason === EGRESS_UNRESOLVED) return "connection_unavailable";
  return isConnectionCallReason(details.reason) ? details.reason : undefined;
}
