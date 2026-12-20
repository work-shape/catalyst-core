import { createHash, randomUUID } from "node:crypto";
import { bindingAuditSubject, credentialSubject } from "./personal-bindings";
import { resolveConnectionPersonContext } from "./person-context";
import { retryAfterSecondsOf } from "./retry-after";
import {
  AppError,
  CONNECTION_AUTH_SCHEME_OAUTH_CLIENT,
  CONNECTION_CALL_REASONS,
  CONNECTION_TRANSIENT_CALL_REASONS,
  EGRESS_UNRESOLVED,
  signInSecretSubject,
  connectionCallError,
  connectionCallFailure,
  connectionCallReasonOf,
  CONNECTION_CONVERSATION_FILE_MAX_BYTES,
  CONNECTION_INPUT_FILE_LIST_MAX,
  CONNECTION_FILE_TRANSFER_TIMEOUT_MS,
  CONNECTION_INPUT_FILE_MAX_BYTES,
  CONNECTION_OUTPUT_FILE_MAX_BYTES,
  CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES,
  connectionOperationName,
  isAppError,
  operationDenialError,
  personContextHeaderOf,
  type ConnectionCallReason,
  type ConnectionOperationEffect,
  type ConnectorContext,
  type ConnectorConversationFiles,
  type ConnectorInputFile,
  type ConnectorOperationDescriptor,
  type ConnectorOutputFiles,
  type ConnectorTypeDefinition,
  type JsonValue,
  type OperationLimits,
  type SavedConversationFile,
  requirePersonalConnectionContext,
  requireTeamResourceContext,
  type OperationExecutionContext
} from "@work-shape/catalyst-core";
import { connectionOperationStatus, describedByOutsideSystem } from "./catalog";
import {
  readConnection,
  type ConnectionOperationSourceDeps,
  type StoredConnection
} from "./connection-reads";
import { sharedChatCallOf } from "./shared-chats";
import { callsArePersonal, isWorkspaceMailbox } from "./access-rules";
import { takesOwnSecret, type OpenConnectorContextInput } from "./connector-context";
import { connectorTimeLimitMs, invokeConnector, lacksScope } from "./invoke";
import { ownTokenRefusedError, refuseOwnToken } from "./own-secret-refusal";
import { compileJsonSchema } from "./json-schema";
import { jsonOfCheckedValue, outsideSchemaChecker } from "./schema-check";

// One call of one accepted operation of a Connection, from the point where the operations
// layer has authorized it, resolved its policy and written its run. The order below is fixed:
// read the Connection again, take a slot, check egress, resolve the credential, call the
// Connector type, check the result. A refusal before the type is called contacts no outside
// system, and a refusal before the egress check passed resolves no credential.

export { CONNECTION_CALL_TIMEOUT_MS, CONNECTION_HEALTH_WRITE_TIMEOUT_MS } from "./invoke";

/**
 * The largest result of one call, in bytes of its JSON. A Connector type may set a smaller
 * bound and never a larger one. A larger result answers `output_invalid`.
 */
export const CONNECTION_RESULT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * How many calls of one Connection run side by side in one process. It protects the outside
 * system, which sees one account. A Connector type may set fewer and never more. A further
 * call waits for a slot.
 */
export const CONNECTION_MAX_PARALLEL_CALLS = 8;

/**
 * How long a call waits for a slot of its Connection, in milliseconds, and never longer than
 * the call itself may take. After it the call answers `connection_busy`.
 */
export const CONNECTION_SLOT_WAIT_MS = 10_000;

/**
 * How many calls of one Connection wait for a slot in one process. It bounds what a slow
 * outside system can pile up here. A further call answers `connection_busy` at once.
 */
export const CONNECTION_MAX_WAITING_CALLS = 64;

/**
 * The shortest credential a result is searched for. A shorter one, such as a four-digit
 * code, would be found in ordinary data.
 */
export const CONNECTION_SECRET_ECHO_MIN_CHARS = 8;

/**
 * Whether a call of the operation streams the files it is handed (`streamsInputFiles`), by its
 * release's static catalog alone.
 */
function streamsInputFiles(
  type: Pick<ConnectorTypeDefinition, "catalog"> | undefined,
  operationName: string
): boolean {
  return type?.catalog?.find((entry) => entry.name === operationName)?.streamsInputFiles === true;
}

/**
 * The bounds of a call of one type: the type's own, never beyond the platform's. A call of an
 * operation that streams the files it is handed (`operationName`, `streamsInputFiles`) has the
 * time of a file transfer instead.
 */
export function connectionCallLimits(
  type: Pick<ConnectorTypeDefinition, "limits" | "catalog">,
  operationName?: string
): {
  callTimeoutMs: number;
  resultMaxBytes: number;
  maxParallelCalls: number;
  slotWaitMs: number;
} {
  const callTimeoutMs =
    operationName !== undefined && streamsInputFiles(type, operationName)
      ? CONNECTION_FILE_TRANSFER_TIMEOUT_MS
      : connectorTimeLimitMs(type);
  return {
    callTimeoutMs,
    resultMaxBytes: Math.min(type.limits.resultMaxBytes, CONNECTION_RESULT_MAX_BYTES),
    maxParallelCalls: Math.max(
      1,
      Math.min(type.limits.maxParallelCalls, CONNECTION_MAX_PARALLEL_CALLS)
    ),
    slotWaitMs: Math.min(CONNECTION_SLOT_WAIT_MS, connectorTimeLimitMs(type))
  };
}

interface Waiter {
  grant(): void;
}

/**
 * The slots of every Connection of this process. It holds one entry per Connection that has
 * a call running or waiting and none for any other, so it grows with the Connections in use
 * and never with the calls made.
 */
export class ConnectionCallSlots {
  private readonly byConnection = new Map<string, { active: number; waiting: Waiter[] }>();

  /**
   * Takes a slot of the Connection, waiting for one where all are taken. Answers the release
   * of the slot and whether the call waited for it. Throws `connection_busy` when the wait
   * ends without one: after `slotWaitMs`, or when the caller stops the call, which takes its
   * place in the line away at once.
   */
  async acquire(
    connectionAssetId: string,
    limits: { maxParallelCalls: number; slotWaitMs: number },
    signal?: AbortSignal
  ): Promise<{ release: () => void; waited: boolean }> {
    if (signal?.aborted) throw connectionCallError("connection_busy");
    let entry = this.byConnection.get(connectionAssetId);
    if (!entry) {
      entry = { active: 0, waiting: [] };
      this.byConnection.set(connectionAssetId, entry);
    }
    const held = entry;
    if (held.active < limits.maxParallelCalls) {
      held.active += 1;
      return { release: this.releaseOf(connectionAssetId, held), waited: false };
    }
    if (held.waiting.length >= CONNECTION_MAX_WAITING_CALLS) {
      // A Connection without a slot to give, such as one whose bound is zero, keeps no entry.
      if (held.active === 0 && held.waiting.length === 0) {
        this.byConnection.delete(connectionAssetId);
      }
      throw connectionCallError("connection_busy");
    }
    await new Promise<void>((resolve, reject) => {
      const leave = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", leave);
        const position = held.waiting.indexOf(waiter);
        if (position >= 0) held.waiting.splice(position, 1);
        if (held.active === 0 && held.waiting.length === 0) {
          this.byConnection.delete(connectionAssetId);
        }
        reject(connectionCallError("connection_busy"));
      };
      const waiter: Waiter = {
        grant() {
          clearTimeout(timer);
          signal?.removeEventListener("abort", leave);
          resolve();
        }
      };
      const timer = setTimeout(leave, limits.slotWaitMs);
      signal?.addEventListener("abort", leave, { once: true });
      held.waiting.push(waiter);
    });
    // The slot was handed over by the call that ended: `active` stayed as it was.
    return { release: this.releaseOf(connectionAssetId, held), waited: true };
  }

  /** The calls of a Connection that wait for a slot now. */
  waiting(connectionAssetId: string): number {
    return this.byConnection.get(connectionAssetId)?.waiting.length ?? 0;
  }

  private releaseOf(
    connectionAssetId: string,
    entry: { active: number; waiting: Waiter[] }
  ): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = entry.waiting.shift();
      if (next) {
        next.grant();
        return;
      }
      entry.active -= 1;
      if (entry.active === 0) this.byConnection.delete(connectionAssetId);
    };
  }
}

/** A host as DNS writes one, or an address. Anything else is not repeated in an error. */
const HOST_PATTERN = /^[A-Za-z0-9.:_[\]-]{1,255}$/u;

/** Host and port of a target the egress checker refused, where they may be repeated. */
function refusedTargetOf(
  details: unknown,
  secret: string | undefined
): { host: string; port: number; unresolved?: true } | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  if (!("host" in details && "port" in details)) return undefined;
  const { host, port } = details;
  if (
    typeof host !== "string" ||
    !HOST_PATTERN.test(host) ||
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    namesSecret(`${host}:${port}`, secret)
  ) {
    return undefined;
  }
  const unresolved = "reason" in details && details.reason === EGRESS_UNRESOLVED;
  return unresolved ? { host, port, unresolved } : { host, port };
}

/**
 * The error a failed call leaves with. Only a reason passes: the sentence is this module's
 * own, so no text an outside system sent and no text a Connector type composed reaches a run,
 * an audit row, a log or a caller. A refused target keeps its host and port, which the egress
 * checker names, unless they hold the credential of the call: a Connector type may have asked
 * for a target it built from the secret. Any other error becomes an internal failure that
 * says nothing.
 */
function safeCallError(
  error: unknown,
  reason: ConnectionCallReason | undefined,
  secret: string | undefined
): AppError {
  if (reason === undefined) {
    return new AppError("INTERNAL", "The connector failed");
  }
  const target = isAppError(error) ? refusedTargetOf(error.details, secret) : undefined;
  if (reason === "egress_denied" && target) {
    return new AppError(
      "FORBIDDEN",
      `${reason}: ${target.host}:${target.port} is not allowed by the instance's egress list`,
      { reason, ...target }
    );
  }
  // The checker's own reason for a listed host without an address. The list is not the cause.
  if (reason === "connection_unavailable" && target?.unresolved === true) {
    return new AppError(
      CONNECTION_CALL_REASONS[reason],
      `${reason}: the host ${target.host}:${target.port} did not resolve to an address`,
      { reason, cause: EGRESS_UNRESOLVED, host: target.host, port: target.port },
      { exposeMessage: true }
    );
  }
  if (reason === "connection_needs_reconnect" && lacksScope(error)) {
    const scopes = isAppError(error) ? missingScopesOf(error.details, secret) : undefined;
    return new AppError(
      CONNECTION_CALL_REASONS[reason],
      `${reason}: the sign-in lacks a scope the call needs`,
      {
        reason,
        cause: "insufficient_scope",
        ...(scopes === undefined ? {} : { missingScopes: scopes })
      }
    );
  }
  if (
    reason === "connection_needs_reconnect" &&
    isAppError(error) &&
    typeof error.details === "object" &&
    error.details !== null &&
    "cause" in error.details &&
    (error.details.cause === "invalid_grant" || error.details.cause === "invalid_client")
  ) {
    return new AppError(CONNECTION_CALL_REASONS[reason], `${reason}: sign in again`, {
      reason,
      cause: error.details.cause
    });
  }
  return connectionCallError(reason, undefined, retryAfterSecondsOf(error));
}

function base64Forms(secret: string): string[] {
  const bytes = Buffer.from(secret, "utf8");
  const forms: string[] = [];
  // A value inside a longer text is encoded at one of three byte offsets. The characters that
  // also depend on the text before and after it are cut off.
  for (const offset of [0, 1, 2]) {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64");
    const start = Math.ceil((offset * 8) / 6);
    const end = Math.floor(((offset + bytes.length) * 8) / 6);
    const form = encoded.slice(start, end);
    if (form.length >= CONNECTION_SECRET_ECHO_MIN_CHARS) {
      forms.push(form, form.replaceAll("+", "-").replaceAll("/", "_"));
    }
  }
  return forms;
}

/** A text without its backslashes, which is the same however often it was escaped as JSON. */
function unescaped(text: string): string {
  return text.replaceAll("\\", "");
}

/**
 * Whether the result's JSON holds the credential of the call: as it is, escaped as JSON once
 * or several times over, in base64 of either alphabet, in hex or percent-encoded. A discovery
 * searches what it was answered with it too.
 */
export function holdsSecret(serialized: string, secret: string): boolean {
  if (secret.length < CONNECTION_SECRET_ECHO_MIN_CHARS) return false;
  // JSON inside a string of the result escapes a quote or a backslash of the secret again.
  const bare = unescaped(secret);
  if (bare.length >= CONNECTION_SECRET_ECHO_MIN_CHARS && unescaped(serialized).includes(bare)) {
    return true;
  }
  return encodedForms(secret).some((form) => serialized.includes(form));
}

/** The credential as it is and in the encodings a result or a host may carry it in. */
function encodedForms(secret: string): string[] {
  const hex = Buffer.from(secret, "utf8").toString("hex");
  return [
    secret,
    JSON.stringify(secret).slice(1, -1),
    hex,
    hex.toUpperCase(),
    encodeURIComponent(secret),
    ...base64Forms(secret)
  ];
}

/**
 * Whether a host and port hold the credential. A host is written in lower case by whoever
 * checks it, so the search does not depend on case, in any encoding.
 */
function namesSecret(target: string, secret: string | undefined): boolean {
  if (secret === undefined || secret.length < CONNECTION_SECRET_ECHO_MIN_CHARS) return false;
  const lowered = target.toLowerCase();
  return (
    holdsSecret(target, secret) ||
    encodedForms(secret).some((form) => lowered.includes(form.toLowerCase()))
  );
}

/** What a call found when it read its Connection. */
interface Callable {
  connection: StoredConnection;
  type: ConnectorTypeDefinition;
  descriptor: ConnectorOperationDescriptor;
}

/**
 * A check by a schema an outside system wrote, in a worker thread. One that gives no answer
 * is logged by the names of the Connection and the operation, never with what was checked,
 * and leaves with its reason: `schema_check_timeout` or `schema_check_unavailable`.
 */
async function outsideCheck<Answer>(
  deps: ConnectionOperationSourceDeps,
  found: Callable,
  checked: "input" | "output",
  check: () => Promise<Answer>
): Promise<Answer> {
  try {
    return await check();
  } catch (error) {
    deps.logger.warn(
      {
        connection: found.connection.config.name,
        operation: found.descriptor.name,
        checked,
        reason: connectionCallReasonOf(error)
      },
      "A check by the schema of a Connection operation gave no answer"
    );
    throw error;
  }
}

/**
 * Refuses an input that does not fit the operation's schema. For an operation an outside
 * system described, the output schema is compiled here too, before anything is sent: a call
 * whose answer could not be checked is not made.
 */
async function checkInput(
  deps: ConnectionOperationSourceDeps,
  found: Callable,
  input: unknown
): Promise<void> {
  const { descriptor, type } = found;
  if (!describedByOutsideSystem(type)) {
    const compiled = compileJsonSchema(descriptor.inputSchema);
    if (!compiled.ok || compiled.validate(input).length > 0) {
      throw connectionCallError("input_invalid");
    }
    return;
  }
  const serialized = jsonOfCheckedValue(input);
  if (serialized === undefined) throw connectionCallError("input_invalid");
  const checker = deps.schemaChecker ?? outsideSchemaChecker();
  const { outputSchema } = descriptor;
  const issues = await outsideCheck(deps, found, "input", async () => {
    const fits = await checker.check(descriptor.inputSchema, serialized);
    if (fits === "uncompilable") return fits;
    if (outputSchema !== undefined && (await checker.check(outputSchema)) === "uncompilable") {
      return "uncompilable";
    }
    return fits;
  });
  // A stored schema no thread compiles is no operation, as one the catalog never took.
  if (issues === "uncompilable") throw connectionCallError("operation_unknown");
  if (issues.length > 0) throw connectionCallError("input_invalid");
}

/** Refuses a result that does not fit the operation's output schema. */
async function checkOutput(
  deps: ConnectionOperationSourceDeps,
  found: Callable,
  result: JsonValue,
  serialized: string
): Promise<void> {
  const { outputSchema } = found.descriptor;
  if (outputSchema === undefined) return;
  if (!describedByOutsideSystem(found.type)) {
    const compiled = compileJsonSchema(outputSchema);
    if (!compiled.ok || compiled.validate(result).length > 0) {
      throw connectionCallError("output_invalid");
    }
    return;
  }
  const checker = deps.schemaChecker ?? outsideSchemaChecker();
  const issues = await outsideCheck(deps, found, "output", () =>
    checker.check(outputSchema, serialized)
  );
  if (issues === "uncompilable" || issues.length > 0) throw connectionCallError("output_invalid");
}

/** The files of one call, by the marked field that names each. */
interface OpenedInputFiles {
  inputFiles?: Record<string, ConnectorInputFile>;
  inputFileLists?: Record<string, ConnectorInputFile[]>;
}

/**
 * Opens the conversation files the input names by the operation's marked fields, before anything
 * outside is contacted. Only a release's static catalog marks a field, and only an agent's call
 * in a conversation has a file to name. A string field names one file, an array of strings up
 * to `CONNECTION_INPUT_FILE_LIST_MAX`, each checked alike, and a field left out none. A file the
 * caller may not open there answers as one that does not exist. The reader holds the size
 * bound, whatever the record of the file says: a whole read `CONNECTION_INPUT_FILE_MAX_BYTES`,
 * a stream the operation's, which is `CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES` for one that
 * `streamsInputFiles`.
 */
async function openInputFiles(
  deps: ConnectionOperationSourceDeps,
  found: Callable,
  input: JsonValue,
  context: ConnectionCallContext
): Promise<OpenedInputFiles | undefined> {
  const marked = found.type.catalog ? (found.descriptor.conversationFileFields ?? []) : [];
  if (marked.length === 0) return undefined;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw connectionCallError("input_invalid");
  }
  // A call that names no file needs no conversation, such as a draft without attachments.
  const fields = marked.filter(
    (field) => Object.hasOwn(input, field) && input[field] !== undefined
  );
  if (fields.length === 0) return undefined;
  const { origin, actor } = context;
  if (origin?.kind !== "agent" || actor === undefined || deps.conversationFiles === undefined) {
    throw connectionCallError("input_file_unavailable");
  }
  const conversationFiles = deps.conversationFiles;
  const streams = found.descriptor.streamsInputFiles === true;
  const maxBytes = streams
    ? CONNECTION_STREAMED_INPUT_FILE_MAX_BYTES
    : CONNECTION_INPUT_FILE_MAX_BYTES;
  const tooLarge = () =>
    connectionCallError(streams ? "input_file_over_transfer_limit" : "input_file_too_large");
  const open = async (fileId: JsonValue | undefined): Promise<ConnectorInputFile> => {
    if (typeof fileId !== "string") throw connectionCallError("input_invalid");
    const file = await conversationFiles.open(actor, {
      conversationId: origin.conversationId,
      agentRunId: origin.agentRunId,
      fileId
    });
    if (file === undefined) throw connectionCallError("input_file_unavailable");
    if (file.byteSize > maxBytes) throw tooLarge();
    const read = async () => {
      if (file.byteSize > CONNECTION_INPUT_FILE_MAX_BYTES) {
        throw connectionCallError("input_file_too_large");
      }
      const bytes = await file.read();
      if (bytes.byteLength > CONNECTION_INPUT_FILE_MAX_BYTES) {
        throw connectionCallError("input_file_too_large");
      }
      return bytes;
    };
    return {
      byteSize: file.byteSize,
      ...(file.name === undefined ? {} : { name: file.name }),
      ...(file.mediaType === undefined ? {} : { mediaType: file.mediaType }),
      read,
      async *stream() {
        let streamed = 0;
        for await (const piece of file.stream?.() ?? [await file.read()]) {
          streamed += piece.byteLength;
          if (streamed > maxBytes) throw tooLarge();
          yield piece;
        }
      }
    };
  };
  const opened: OpenedInputFiles = {};
  for (const field of fields) {
    const value = input[field];
    if (!Array.isArray(value)) {
      (opened.inputFiles ??= {})[field] = await open(value);
      continue;
    }
    if (value.length > CONNECTION_INPUT_FILE_LIST_MAX) throw connectionCallError("input_invalid");
    const list: ConnectorInputFile[] = [];
    for (const fileId of value) list.push(await open(fileId));
    (opened.inputFileLists ??= {})[field] = list;
  }
  return opened;
}

/** The files a call of an operation that `producesFiles` saves, over all its attempts. */
interface CallOutputFiles {
  /** The saver one attempt of the call is handed. */
  attempt(): ConnectorOutputFiles;
  /**
   * Ends the call's saving: a call that did not succeed keeps none of the files it saved. A
   * save that ends after this is removed and refused. Never throws and never waits for a
   * removal, so a store that does not answer cannot hold the call.
   */
  end(kept: boolean): void;
}

/**
 * Where an operation that `producesFiles` saves, for each attempt of the call: the execution
 * workspace of the agent's conversation the call is made in. Only a release's static catalog
 * marks an operation, and a call with nowhere to save is refused before anything outside is
 * contacted. A file over the bound is refused before the port sees it, so nothing of it is kept.
 * An attempt made again after a refused token saves over the paths the attempt before saved
 * under the same names, so a retry leaves no second copy. Nothing is saved once the call's
 * `signal` ended, and a save the deadline overtook is removed: the call failed, and nobody
 * would know the file's path.
 */
function openOutputFiles(
  deps: ConnectionOperationSourceDeps,
  found: Callable,
  target: ConnectionCallTarget,
  context: ConnectionCallContext,
  signal: AbortSignal
): CallOutputFiles | undefined {
  if (!found.type.catalog || found.descriptor.producesFiles !== true) return undefined;
  const { origin, actor } = context;
  const workspaceFiles = deps.workspaceFiles;
  if (origin?.kind !== "agent" || actor === undefined || workspaceFiles === undefined) {
    throw connectionCallError("output_file_unavailable");
  }
  const ref = {
    conversationId: origin.conversationId,
    operation: connectionOperationName(target.connectionName, target.operationName)
  };
  const saved: { name: string; path: string; version: string }[] = [];
  let ended = false;
  const over = () => ended || signal.aborted;
  const refusal = () =>
    connectionCallError(signal.aborted ? "upstream_timeout" : "output_file_unavailable");
  const remove = (file: { path: string; version: string }) => {
    // Started on a later turn, so a port that throws at once cannot replace the call's error.
    Promise.resolve()
      .then(() => workspaceFiles.remove(ref, file))
      .catch(() => {
        deps.logger.warn(
          { connection: target.connectionName, operation: target.operationName },
          "A file of a Connection call that did not succeed could not be removed"
        );
      });
  };
  return {
    attempt() {
      const savedNow = new Set<string>();
      return {
        maxBytes: CONNECTION_OUTPUT_FILE_MAX_BYTES,
        async save(file) {
          if (file.bytes.byteLength > CONNECTION_OUTPUT_FILE_MAX_BYTES) {
            throw connectionCallError("output_file_too_large");
          }
          if (over()) throw refusal();
          const earlier = saved.find(
            (entry) => entry.name === file.name && !savedNow.has(entry.path)
          );
          const answer = await workspaceFiles.save(actor, ref, {
            name: file.name,
            ...(file.mediaType === undefined ? {} : { mediaType: file.mediaType }),
            bytes: file.bytes,
            ...(earlier ? { replaces: earlier.path } : {})
          });
          if (ended) {
            // The call already ended without this file: whatever it saved is removed.
            remove(answer);
            throw refusal();
          }
          savedNow.add(answer.path);
          if (earlier) earlier.version = answer.version;
          else saved.push({ name: file.name, path: answer.path, version: answer.version });
          if (signal.aborted) throw refusal();
          return { path: answer.path, byteSize: answer.byteSize };
        }
      };
    },
    end(kept) {
      if (ended) return;
      ended = true;
      if (!kept) for (const file of saved) remove(file);
    }
  };
}

/** The longest name a file saved into a conversation's files keeps, in characters. */
const CONVERSATION_FILE_NAME_MAX = 200;

/**
 * The name a file is saved under in a conversation: its last path part, without control
 * characters, at most `CONVERSATION_FILE_NAME_MAX` characters with its extension kept. A name
 * that is left empty, `.` or `..` becomes `attachment`.
 */
function conversationFileName(name: string): string {
  const last = name.split(/[\\/]/u).at(-1) ?? "";
  const clean = [...last]
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code > 0x1f && (code < 0x7f || code > 0x9f);
    })
    .join("")
    .trim();
  if (clean === "" || clean === "." || clean === "..") return "attachment";
  const characters = [...clean];
  if (characters.length <= CONVERSATION_FILE_NAME_MAX) return clean;
  const extension = /\.[^.]{1,16}$/u.exec(clean)?.[0] ?? "";
  const kept = CONVERSATION_FILE_NAME_MAX - [...extension].length;
  return `${characters.slice(0, kept).join("")}${extension}`;
}

/**
 * Where an operation that `producesConversationFiles` saves, for each attempt of the call: the
 * files of the root conversation of the agent's call, as if the person had attached them. Only
 * a release's static catalog marks an operation, and a call with nowhere to save is refused
 * before anything outside is contacted. A file over the bound is refused before the port sees
 * it, so nothing of it is kept. An attempt made again after a refused token answers a file the
 * attempt before saved with the same name and bytes by what was saved then, so a retry leaves
 * no second copy.
 */
function openConversationFiles(
  deps: ConnectionOperationSourceDeps,
  found: Callable,
  target: ConnectionCallTarget,
  context: ConnectionCallContext
): (() => ConnectorConversationFiles) | undefined {
  if (!found.type.catalog || found.descriptor.producesConversationFiles !== true) return undefined;
  const { origin, actor } = context;
  const attachments = deps.conversationAttachments;
  if (origin?.kind !== "agent" || actor === undefined || attachments === undefined) {
    throw connectionCallError("output_file_unavailable");
  }
  const ref = {
    conversationId: origin.conversationId,
    agentRunId: origin.agentRunId,
    operation: connectionOperationName(target.connectionName, target.operationName)
  };
  const saved = new Map<string, SavedConversationFile>();
  return () => {
    const savedNow = new Set<string>();
    return {
      maxBytes: CONNECTION_CONVERSATION_FILE_MAX_BYTES,
      async save(file) {
        if (file.bytes.byteLength > CONNECTION_CONVERSATION_FILE_MAX_BYTES) {
          throw connectionCallError("output_file_too_large");
        }
        const name = conversationFileName(file.name);
        const key = `${name}\u0000${createHash("sha256").update(file.bytes).digest("hex")}`;
        const earlier = savedNow.has(key) ? undefined : saved.get(key);
        savedNow.add(key);
        if (earlier) return earlier;
        const answer = await attachments.save(actor, ref, {
          name,
          ...(file.mediaType === undefined ? {} : { mediaType: file.mediaType }),
          bytes: file.bytes
        });
        saved.set(key, answer);
        return answer;
      }
    };
  };
}

/** The Connection and the operation of a call as the source resolved them. */
export interface ConnectionCallTarget {
  connectionName: string;
  operationName: string;
  /** The asset and the revision the caller was authorized on. */
  assetId: string;
  revision: number;
}

/**
 * What the operation is now, read again inside the call. The rights and the policy were
 * decided on the revision the source resolved: a Connection that changed since is refused,
 * so nothing is called under an exposure, an effect or a policy that was not the one checked.
 */
function callable(
  connection: StoredConnection | undefined,
  target: ConnectionCallTarget
): Callable {
  if (
    !connection ||
    connection.assetId !== target.assetId ||
    connection.revision !== target.revision ||
    !connection.type ||
    connection.state?.health === "secret_unreadable"
  ) {
    throw connectionCallError("connection_unavailable");
  }
  if (!connection.config.enabled) throw connectionCallError("connection_disabled");
  const operation = connection.config.operations.find(
    (candidate) => candidate.name === target.operationName
  );
  if (!operation) throw connectionCallError("operation_unknown");
  const { status, descriptor, schemaRefusal } = connectionOperationStatus({
    type: connection.type,
    operation,
    catalog: connection.catalog
  });
  switch (status) {
    case "disabled":
      throw connectionCallError("operation_disabled");
    case "needs_review":
      throw connectionCallError("operation_needs_review");
    case "awaiting_discovery":
      throw connectionCallError("operation_unknown");
    case "unknown":
      // A stored schema over a bound is said by the bound, not as an operation that is gone.
      throw connectionCallError(schemaRefusal ?? "operation_unknown");
    case "ready":
      if (!descriptor) throw connectionCallError("operation_unknown");
      return { connection, type: connection.type, descriptor };
  }
}

/** What a sentence says of the Connection and the operation a call was authorized on. */
interface Named {
  displayName?: string;
  personal?: StoredConnection["config"];
  /** The call carried its idempotency key to the outside system. */
  keyed?: boolean;
  /** The effect of the operation, which decides whether a call that timed out is repeated. */
  effect?: ConnectionOperationEffect;
}

/**
 * The error as the caller reads it: the sentence of its reason, which names the Connection by
 * its display name, and the reason as `details.reason`. The host and the port of a refused
 * target stay in the details, where `safeCallError` put them, and never enter the sentence.
 * An error without a reason leaves as it is.
 */
function inSentence(error: unknown, named: Named): unknown {
  const reason = connectionCallReasonOf(error);
  if (
    reason === undefined ||
    reason === "personal_connection_context" ||
    reason === "personal_connection_region" ||
    reason === "shared_chat_not_used" ||
    !isAppError(error)
  )
    return error;
  if (
    named.personal &&
    (reason === "connection_not_connected" || reason === "connection_needs_reconnect")
  ) {
    const config = named.personal;
    const scopes = missingScopesOf(error.details, undefined);
    return new AppError(error.code, `${reason}: connect under Settings > You > Verbindungen`, {
      reason,
      connection: {
        name: config.name,
        title: config.displayName,
        ...(config.service === undefined ? {} : { service: config.service }),
        ...(config.catalogue === undefined ? {} : { catalogue: config.catalogue })
      },
      state: reason === "connection_needs_reconnect" ? "needs_reconnect" : "not_connected",
      ...(typeof error.details === "object" &&
      error.details !== null &&
      "cause" in error.details &&
      ["invalid_grant", "invalid_client", "insufficient_scope"].includes(
        String(error.details.cause)
      )
        ? { stateReason: String(error.details.cause) }
        : {}),
      ...(scopes === undefined ? {} : { missingScopes: scopes })
    });
  }
  const details: unknown = error.details;
  const refused =
    typeof details === "object" && details !== null && "host" in details && "port" in details
      ? details
      : undefined;
  // A listed host without an address keeps its cause beside the reason it is told as.
  const unresolved =
    typeof details === "object" &&
    details !== null &&
    "cause" in details &&
    details.cause === EGRESS_UNRESOLVED;
  const retryAfterSeconds = retryAfterSecondsOf(error);
  const scopes = lacksScope(error) ? missingScopesOf(details, undefined) : undefined;
  return connectionCallFailure(
    reason,
    named.displayName,
    {
      ...(typeof refused?.host === "string" && typeof refused.port === "number"
        ? { host: refused.host, port: refused.port }
        : {}),
      ...(unresolved ? { cause: EGRESS_UNRESOLVED } : {}),
      ...(lacksScope(error) ? { cause: "insufficient_scope" } : {}),
      ...(scopes === undefined ? {} : { missingScopes: scopes }),
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds })
    },
    named.effect
  );
}

/**
 * The key of a changing call and the header the operation's entry names for it, as the type
 * is handed them. Nothing where the call has no key, the entry names no header, or the type
 * sends none.
 */
function idempotencyKeyOf(
  found: Callable,
  target: ConnectionCallTarget,
  key: string | undefined
): Pick<OpenConnectorContextInput, "idempotencyKey"> {
  const operation = found.connection.config.operations.find(
    (candidate) => candidate.name === target.operationName
  );
  const header = operation?.idempotencyKeyHeader;
  if (
    key === undefined ||
    header === undefined ||
    operation?.effect !== "changing" ||
    found.type.carriesIdempotencyKey !== true
  ) {
    return {};
  }
  return { idempotencyKey: { header, value: key } };
}

/**
 * What a call is handed of its run. A call made outside a run, as a test makes one, has no
 * run to read and no recorder.
 */
export type ConnectionCallContext = Pick<OperationExecutionContext, "runtime" | "idempotencyKey"> &
  Partial<
    Pick<
      OperationExecutionContext,
      "runId" | "correlationId" | "audit" | "actor" | "origin" | "byAppAction" | "target"
    >
  >;

/**
 * The test credential a call of a draft goes to, where `runOperation()` sent it there (target
 * `test`, ADR-0031): read for each attempt, so a rotation in between is used and a removal
 * refuses. Without one the call is refused with `test_target_missing`; it never falls back to
 * the live credential. Nothing for any other call, which never reaches the test credential.
 */
async function testCredentialOf(
  deps: ConnectionOperationSourceDeps,
  connection: StoredConnection,
  context: ConnectionCallContext
): Promise<OpenConnectorContextInput["test"]> {
  if (context.target !== "test") return undefined;
  const stored = await deps.stores.connections.getConnectionTestCredential({
    clientInstanceId: deps.clientInstanceId,
    connectionAssetId: connection.assetId
  });
  if (!stored) throw connectionCallError("test_target_missing");
  return {
    secretHandle: stored.secretHandle,
    ...(stored.endpoint === undefined ? {} : { endpoint: stored.endpoint })
  };
}

/**
 * Refuses a call an App action makes of a Connection that sends person context, before
 * anything is sent, whoever called the action: a frame, an agent carrying it as a tool, or
 * anything else. Apps do not keep one person's outside data from another yet (APP-16). The
 * save of App exposure on such a Connection is refused too; this holds for a row stored before
 * that refusal and for a Connection an action reaches by another exposure.
 */
function refuseAppPersonContext(found: Callable, context: ConnectionCallContext): void {
  if (
    (context.byAppAction === true || context.origin?.kind === "app") &&
    personContextHeaderOf(found.type, found.connection.config.settings) !== undefined
  ) {
    throw connectionCallError("person_context_app_unavailable");
  }
}

/** The auth scheme of a Connection that signs in at its outside system. */
const AUTH_SCHEME_OAUTH = "oauth";
/** The auth schemes whose token is obtained anew after the outside system refused it. */
const RENEWED_TOKEN_SCHEMES: ReadonlySet<string> = new Set([
  AUTH_SCHEME_OAUTH,
  CONNECTION_AUTH_SCHEME_OAUTH_CLIENT
]);

/**
 * Refuses a call that waited for a decision while the Connection's sign-in changed: a call
 * confirmed or approved before a new sign-in would act through an account nobody looked at
 * when it was decided. It fails as stale and the caller asks again (CS-4b3).
 */
async function heldSignInCheck(
  deps: ConnectionOperationSourceDeps,
  connection: StoredConnection,
  context: ConnectionCallContext
): Promise<{ check: () => Promise<void>; stale: AppError } | undefined> {
  if (connection.config.authScheme !== AUTH_SCHEME_OAUTH || context.runId === undefined) return;
  const run = await deps.stores.operationRuns.get({
    clientInstanceId: deps.clientInstanceId,
    id: context.runId
  });
  if (run?.decision === undefined || run.decision.mode === "direct") return;
  const stale = operationDenialError({
    kind: "policy",
    operation: run.operation,
    reason: "approval_stale"
  });
  const check = async () => {
    const binding = await deps.stores.connections.getConnectionBinding({
      clientInstanceId: deps.clientInstanceId,
      connectionAssetId: connection.assetId,
      subject: credentialSubject(connection.config, context.actor)
    });
    if (binding !== undefined && Date.parse(binding.connectedAt) > Date.parse(run.createdAt)) {
      throw stale;
    }
  };
  await check();
  return { check, stale };
}

/** The scopes a refusal for `insufficient_scope` names, where they may be repeated. */
const SCOPES_PATTERN =
  /^[\x21\x23-\x5B\x5D-\x7E]{1,256}(?: [\x21\x23-\x5B\x5D-\x7E]{1,256}){0,63}$/u;

function missingScopesOf(details: unknown, secret: string | undefined): string | undefined {
  if (typeof details !== "object" || details === null || !("missingScopes" in details)) {
    return undefined;
  }
  const scopes = details.missingScopes;
  return typeof scopes === "string" && SCOPES_PATTERN.test(scopes) && !namesSecret(scopes, secret)
    ? scopes
    : undefined;
}

/**
 * Executes one call. The caller is `runOperation`, which has authorized the actor on the
 * Connection, resolved the policy and written the run. Answers the result of the Connector
 * type once it passed the size bound, the search for the credential and the output schema.
 * A call that fails for a reason ends with the sentence of that reason.
 */
export async function callConnectionOperation(
  deps: ConnectionOperationSourceDeps,
  slots: ConnectionCallSlots,
  target: ConnectionCallTarget,
  input: unknown,
  context: ConnectionCallContext
): Promise<JsonValue> {
  const named: Named = {};
  try {
    return await call(deps, slots, target, input, context, named);
  } catch (error) {
    const failure = inSentence(error, named);
    const reason = connectionCallReasonOf(failure);
    // The outside system carries out one call per key, so a call that carried its key and
    // failed for a reason that passes may be made again under the key: the call path runs
    // such a run again as it does one that changed nothing.
    if (
      named.keyed &&
      failure instanceof AppError &&
      reason !== undefined &&
      CONNECTION_TRANSIENT_CALL_REASONS.has(reason)
    ) {
      throw new AppError(failure.code, failure.message, failure.details, {
        exposeMessage: failure.exposeMessage,
        changedNothing: true
      });
    }
    throw failure;
  }
}

async function call(
  deps: ConnectionOperationSourceDeps,
  slots: ConnectionCallSlots,
  target: ConnectionCallTarget,
  input: unknown,
  context: ConnectionCallContext,
  /** Receives what a sentence says of the Connection the call was authorized on, once read. */
  named: Named
): Promise<JsonValue> {
  // Refused without a wait where the Connection or the input says so already.
  const read = async () => {
    const stored = await readConnection(deps, target.connectionName);
    // Only the asset and the revision the caller was authorized on lend their name to a
    // refusal. A Connection that took the same name since is not the caller's to learn of.
    if (stored?.assetId === target.assetId && stored.revision === target.revision) {
      named.displayName = stored.config.displayName;
      named.personal = stored.config.credentialMode === "user" ? stored.config : undefined;
      named.effect = stored.config.operations.find(
        (candidate) => candidate.name === target.operationName
      )?.effect;
    }
    const found = callable(stored, target);
    refuseAppPersonContext(found, context);
    await checkInput(deps, found, input);
    return found;
  };
  const first = await read();
  // A personal connection, or a type whose results are its caller's alone (`privateResults`),
  // which a workspace mailbox is not (CONN-ACCESS-1).
  if (callsArePersonal({ ...first.connection, type: first.type })) {
    await requirePersonalConnectionContext({
      ...deps,
      modelRoutes: context.runtime.modelRoutes,
      actor: context.actor,
      origin: context.origin,
      byAppAction: context.byAppAction,
      sharedChat: sharedChatCallOf(deps, first.connection, target.operationName)
    });
  } else if (isWorkspaceMailbox({ ...first.connection, type: first.type })) {
    await requireTeamResourceContext({
      ...deps,
      actor: context.actor,
      origin: context.origin,
      byAppAction: context.byAppAction
    });
  }

  const heldSignIn = await heldSignInCheck(deps, first.connection, context);
  const jsonInput = toJsonInput(input);
  const limits = connectionCallLimits(first.type, target.operationName);

  const { release } = await slots.acquire(first.connection.assetId, limits, context.runtime.signal);
  let sourceLease: Promise<() => Promise<void>> | undefined;
  let outputFiles: CallOutputFiles | undefined;
  /** The call answered: the files it saved are kept. */
  let succeeded = false;
  /** The type was asked: a failure from here on is said by its reason alone (`safeCallError`). */
  let calling = false;
  let secret: string | undefined;
  const invoked = { ...first.connection, type: first.type };
  try {
    const outcome = await invokeConnector(
      deps,
      invoked,
      "call",
      async (session) => {
        // The Connection is read again now that the call has its slot, so it runs on the
        // revision and the state of that moment whether it waited or not. The read is inside
        // the deadline of the call: a store that does not answer costs the slot that long and
        // no longer. Its refusal says nothing about the outside system, so no health is
        // written for it.
        const found = await session.race(read());
        const { connection, type } = found;
        // A failure is compared with the health of this moment, not of before the wait.
        invoked.state = connection.state;
        const sourceLimits = connection.config.operations.find(
          (candidate) => candidate.name === target.operationName
        )?.limits;
        if (sourceLimits) {
          sourceLease = admitSourceCall(deps, connection.assetId, target.operationName, {
            limits: sourceLimits,
            leaseMs: limits.callTimeoutMs
          });
          await session.race(sourceLease);
        }
        // Asked of every call, one an approval let through later too, before the type is.
        const callScope = await session.race(
          deps.callScope?.({
            origin: context.origin,
            connection: target.connectionName,
            operation: target.operationName
          }) ?? Promise.resolve(undefined)
        );
        const files = await session.race(openInputFiles(deps, found, jsonInput, context));
        outputFiles = openOutputFiles(deps, found, target, context, session.signal);
        const conversationFiles = openConversationFiles(deps, found, target, context);
        const key = idempotencyKeyOf(found, target, context.idempotencyKey);
        named.keyed = key.idempotencyKey !== undefined;
        /** Opens the context of the call; `refused` names a token a 401 refused. */
        const open = async (refused?: string): Promise<ConnectorContext> => {
          const test = await session.race(testCredentialOf(deps, connection, context));
          // Egress first, then the credential: `openConnectorContext` keeps that order.
          return session.open({
            ...(test === undefined ? {} : { test }),
            ...(callsArePersonal({ ...connection, type })
              ? {
                  personalCall: async () => {
                    const admitted = await requirePersonalConnectionContext({
                      ...deps,
                      modelRoutes: context.runtime.modelRoutes,
                      actor: context.actor,
                      origin: context.origin,
                      byAppAction: context.byAppAction,
                      sharedChat: sharedChatCallOf(deps, connection, target.operationName)
                    });
                    // A call in a chat others read answers status and ids alone and marks
                    // nothing (SPC-2): the mark would keep the chat from its readers.
                    if (admitted.sharedChat) return;
                    await deps.stores.conversations.markPersonalData({
                      clientInstanceId: deps.clientInstanceId,
                      conversationId: admitted.conversation.id,
                      userId: admitted.conversation.createdByUserId,
                      at: new Date().toISOString()
                    });
                  }
                }
              : {}),
            actor: context.actor,
            ...(heldSignIn === undefined ? {} : { checkSignIn: heldSignIn.check }),
            resolvePersonContext: (header, origin) =>
              resolveConnectionPersonContext(
                deps,
                connection.assetId,
                header,
                origin,
                context.actor
              ),
            ...key,
            ...(refused === undefined ? {} : { refused })
          });
        };
        const attempt = async (refused?: string): Promise<JsonValue> => {
          const connectorContext = await open(refused);
          secret = connectorContext.credentialFor(connectorContext.target)?.secret;
          return session.connector(
            type.execute(target.operationName, jsonInput, {
              ...connectorContext,
              ...(files?.inputFiles === undefined ? {} : { inputFiles: files.inputFiles }),
              ...(files?.inputFileLists === undefined
                ? {}
                : { inputFileLists: files.inputFileLists }),
              ...(outputFiles === undefined ? {} : { outputFiles: outputFiles.attempt() }),
              ...(conversationFiles === undefined
                ? {}
                : { conversationFiles: conversationFiles() }),
              ...(context.runtime.pageAddress ? { pageAddress: context.runtime.pageAddress } : {}),
              ...(context.runtime.previousPageAddress
                ? { previousPageAddress: context.runtime.previousPageAddress }
                : {}),
              ...(context.runtime.notePageAddress
                ? { notePageAddress: context.runtime.notePageAddress }
                : {}),
              ...(callScope === undefined ? {} : { callScope })
            })
          );
        };
        calling = true;
        let result: JsonValue;
        try {
          result = await attempt();
        } catch (error) {
          // A person's own token the server refused (PMCP-6) is deleted and its binding asks
          // for a new one. No call is made again: there is no other token to make it with.
          if (
            takesOwnSecret(connection.config) &&
            secret !== undefined &&
            !session.signal.aborted &&
            connectionCallReasonOf(error) === "upstream_unauthorized"
          ) {
            await refuseOwnToken(deps, {
              connectionAssetId: connection.assetId,
              connectionName: connection.config.name,
              connectionRevision: connection.revision,
              subject: credentialSubject(connection.config, context.actor),
              refused: secret,
              correlationId: context.runId ?? "connection_call"
            }).catch(() => {
              deps.logger.warn(
                { connection: connection.config.name },
                "A refused own token of a Connection was not recorded"
              );
            });
            throw ownTokenRefusedError();
          }
          // A sign-in's token, or one of the client credentials grant, the outside system
          // refused although it was believed valid is obtained anew once. A reading call is
          // made once more with the new token; a changing call is never made again, since the
          // system may have carried it out.
          const refusedToken = secret;
          if (
            !RENEWED_TOKEN_SCHEMES.has(connection.config.authScheme) ||
            refusedToken === undefined ||
            session.signal.aborted ||
            connectionCallReasonOf(error) !== "upstream_unauthorized"
          ) {
            throw error;
          }
          const effect = connection.config.operations.find(
            (candidate) => candidate.name === target.operationName
          )?.effect;
          if (effect !== "reading") {
            await open(refusedToken).catch(() => undefined);
            throw error;
          }
          result = await attempt(refusedToken);
        }
        calling = false;

        const serialized = serializedOrUndefined(result);
        if (
          serialized === undefined ||
          Buffer.byteLength(serialized, "utf8") > limits.resultMaxBytes
        ) {
          throw connectionCallError("output_invalid");
        }
        if (secret !== undefined && holdsSecret(serialized, secret)) {
          throw connectionCallError("output_rejected");
        }
        await checkOutput(deps, found, result, serialized);
        return result;
      },
      {
        signal: context.runtime.signal,
        timeoutMs: limits.callTimeoutMs,
        // The health is the live credential's: what a test credential met says nothing of it.
        record: context.target === "test" ? false : undefined
      }
    );
    if (outcome.ok) {
      succeeded = true;
      return outcome.value;
    }
    const { error: caught, reason } = outcome;
    // A refusal before the type was asked, or of what it answered, leaves as it is.
    if (!calling) throw caught;
    // This refusal came from our approval gate, not the connector or provider. Keep its
    // policy reason without allowing an outside error to bypass credential redaction.
    if (heldSignIn !== undefined && caught === heldSignIn.stale) throw caught;
    let error = caught;
    if (reason === "connection_needs_reconnect" && lacksScope(caught)) {
      error = await withoutGrantedScopes(deps, first.connection, context, caught);
      await recordMissingScope(
        deps,
        first.connection,
        context,
        missingScopesOf(errorDetails(error), secret)
      );
    }
    if (reason === undefined) {
      // Nothing of the error is logged: its text may be the outside system's.
      deps.logger.error(
        { connection: first.connection.config.name, operation: target.operationName },
        "A connector failed without a reason"
      );
    }
    throw safeCallError(error, reason, secret);
  } finally {
    release();
    outputFiles?.end(succeeded);
    // An admission that ends after the call stopped waiting for it is released all the same;
    // a lease nobody releases ends with its call's timeout.
    sourceLease
      ?.then(
        (releaseSource) => releaseSource(),
        () => undefined
      )
      .catch(() => {
        deps.logger.warn(
          { connection: target.connectionName, operation: target.operationName },
          "A source call admission could not be released"
        );
      });
  }
}

/**
 * Takes room under an accepted operation's `limits` for the whole instance: across processes,
 * runs and every page of a paged step. A call that finds none is answered `rate_limited` with
 * the seconds until there is room, and nothing is sent; a Workflow step is queued again for
 * then without spending an attempt. Answers the release of the room.
 */
async function admitSourceCall(
  deps: ConnectionOperationSourceDeps,
  connectionAssetId: string,
  operationName: string,
  admission: { limits: OperationLimits; leaseMs: number }
): Promise<() => Promise<void>> {
  const leaseId = randomUUID();
  const admitted = await deps.stores.transaction((stores) =>
    stores.connections.admitSourceCall({
      clientInstanceId: deps.clientInstanceId,
      connectionAssetId,
      operationName,
      leaseId,
      ...admission
    })
  );
  if (!admitted.admitted)
    throw connectionCallError(
      "rate_limited",
      undefined,
      Math.max(1, Math.ceil(admitted.retryAfterMs / 1000))
    );
  return () =>
    deps.stores.connections.releaseSourceCall({
      clientInstanceId: deps.clientInstanceId,
      connectionAssetId,
      operationName,
      leaseId
    });
}

function errorDetails(error: unknown): unknown {
  return isAppError(error) ? error.details : undefined;
}

/**
 * The refusal with only the scopes the sign-in lacks: a challenge names every scope the
 * resource needs (RFC 6750 3), the ones the binding was granted among them. A binding that
 * cannot be read leaves the refusal as it is.
 */
async function withoutGrantedScopes(
  deps: ConnectionOperationSourceDeps,
  connection: StoredConnection,
  context: ConnectionCallContext,
  error: unknown
): Promise<unknown> {
  if (!isAppError(error) || typeof error.details !== "object" || error.details === null) {
    return error;
  }
  const details: Record<string, unknown> = { ...error.details };
  const named = details.missingScopes;
  const binding = await deps.stores.connections
    .getConnectionBinding({
      clientInstanceId: deps.clientInstanceId,
      connectionAssetId: connection.assetId,
      subject: credentialSubject(connection.config, context.actor)
    })
    .catch(() => undefined);
  if (binding === undefined) return error;
  const granted = new Set(binding.grantedScopes);
  const missing =
    typeof named === "string" ? named.split(" ").filter((scope) => !granted.has(scope)) : [];
  if (connection.config.credentialMode === "user") {
    await deps.stores.transaction(async (stores) => {
      const changed = await stores.connections.changeConnectionBindingState({
        clientInstanceId: deps.clientInstanceId,
        connectionAssetId: connection.assetId,
        subject: binding.subject,
        expectedRowVersion: binding.rowVersion,
        state: "needs_reconnect",
        reason: "insufficient_scope"
      });
      if (changed !== undefined)
        await stores.connections.deleteSecrets({
          clientInstanceId: deps.clientInstanceId,
          connectionAssetId: connection.assetId,
          subject: signInSecretSubject(binding.subject)
        });
    });
  }
  if (missing.length === 0) delete details.missingScopes;
  else details.missingScopes = missing.join(" ");
  return new AppError(error.code, error.message, details, {
    exposeMessage: error.exposeMessage
  });
}

/**
 * Records that the sign-in lacked a scope a call needed. The binding stays connected and the
 * health as it is: the Connection works for what it was granted. A failure is not the call's.
 */
async function recordMissingScope(
  deps: ConnectionOperationSourceDeps,
  connection: StoredConnection,
  context: ConnectionCallContext,
  scopes: string | undefined
): Promise<void> {
  // A call outside a run, as a test makes one, is not audited.
  if (context.audit === undefined) return;
  await deps.stores.audit
    .recorder({
      clientInstanceId: deps.clientInstanceId,
      correlationId: context.correlationId ?? context.runId ?? "connection_call",
      runId: context.runId
    })
    .record("connection.binding_needs_reconnect", {
      status: "failed",
      subject: connection.config.name,
      reason: "insufficient_scope",
      payload: {
        connectionName: connection.config.name,
        connectionRevision: connection.revision,
        ...bindingAuditSubject(credentialSubject(connection.config, context.actor)),
        ...(scopes === undefined || connection.config.credentialMode === "user"
          ? {}
          : { missingScopes: scopes.split(" ") })
      }
    })
    .catch(() => undefined);
}

/**
 * The value as JSON text, or nothing where it has none: a value that is no JSON, one nested
 * too deeply for the stack, one that refers to itself. None of those is an internal error.
 */
function serializedOrUndefined(value: unknown): string | undefined {
  try {
    const serialized: string | undefined = JSON.stringify(value);
    return serialized;
  } catch {
    return undefined;
  }
}

/** The validated input as the JSON a Connector type is handed. */
function toJsonInput(input: unknown): JsonValue {
  if (input === undefined) return null;
  const serialized = serializedOrUndefined(input);
  if (serialized === undefined) throw connectionCallError("input_invalid");
  const value: JsonValue = JSON.parse(serialized);
  return value;
}
