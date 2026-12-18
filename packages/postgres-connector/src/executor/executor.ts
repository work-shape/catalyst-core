import { z } from "zod";
import type { JsonObject, ScopedSecretResolver } from "@work-shape/catalyst-core";
import { describePostgres, type PostgresDescribeResult } from "./describe";
import { PostgresExecutorError, toPostgresExecutorError } from "./errors";
import {
  POSTGRES_CURSOR_BATCH_ROWS,
  POSTGRES_DEADLINE_GRACE_MS,
  POSTGRES_READ_MARGIN_BYTES,
  resolvePostgresLimits,
  type PostgresLimits,
  type ResolvedPostgresLimits
} from "./limits";
import {
  bindPostgresParameters,
  textParameter,
  type BoundPostgresParameter,
  type PostgresParameter
} from "./parameters";
import {
  PostgresConnection,
  PostgresPool,
  type PostgresSession,
  type PostgresTextRow
} from "./pool";
import { readPostgresPrivileges, type PostgresPrivileges } from "./privileges";
import { screenPostgresQuery } from "./screen";
import type { PinPostgresAddress, PostgresLocation } from "./socket";
import {
  postgresRowKeys,
  postgresValueReader,
  readPostgresRow,
  type PostgresValueReader
} from "./values";

/** Which database a call goes to, under which credential and limits. */
export interface PostgresTarget {
  location: PostgresLocation;
  /** The name the password is resolved by. Never the password. */
  credentialHandle: string;
  /**
   * Where the password is read if this call opens a connection, such as the rows of a
   * transaction the caller holds. Left out, the executor's own resolver.
   */
  secrets?: ScopedSecretResolver;
  limits?: PostgresLimits;
  /** Aborting it cancels the query on the server. */
  signal?: AbortSignal;
}

export interface PostgresQueryInput extends PostgresTarget {
  sql: string;
  parameters?: readonly PostgresParameter[];
}

export interface PostgresQueryResult {
  /**
   * The columns in the order of the query, present even when no row is. `name` is the key of
   * the column in every row. It is the database's name of the column, and where an earlier
   * column has that name already it carries the next free number: `id`, `id_2`, `id_3`.
   * `type` is the database's name of the column type.
   */
  columns: { name: string; type: string }[];
  rows: JsonObject[];
  rowCount: number;
  truncated: boolean;
  /**
   * Which cap ended the result. `bytes` with fewer rows than the byte cap holds means that the
   * next batch of rows passed what a call may read from its socket. Its rows were not read.
   */
  truncatedBy?: "rows" | "bytes";
}

export interface PostgresDescribeInput extends PostgresTarget {
  /** A relation name, alone or qualified by its schema. Omit it to list the relations. */
  relation?: string;
}

/** A change of a database the platform manages itself: which database, as whom, how long. */
export interface PostgresChangeInput extends PostgresTarget {
  /**
   * How long this platform-owned change may take before it is cancelled. The caller
   * derives this from operator settings; the role's statement timeout applies beside it.
   */
  timeoutMs: number;
  /** `false` for statements the database refuses inside a transaction, such as `create database`. */
  transaction?: false;
}

/** The statements of one change. Each runs on the connection and in the transaction of the change. */
export interface PostgresChangeStatements {
  /** Runs one statement with bound parameters and returns its rows. */
  run(sql: string, parameters?: readonly PostgresParameter[]): Promise<JsonObject[]>;
  /**
   * Read up to `batchRows` rows at a time (1 to 2,147,483,647, default POSTGRES_CURSOR_BATCH_ROWS).
   * The socket byte counter resets at loop start and after each batch, so the total can
   * exceed one call's read cap.
   * All batches share the change's deadline. End the loop before issuing another statement.
   */
  batches(
    sql: string,
    parameters?: readonly PostgresParameter[],
    batchRows?: number
  ): AsyncIterable<JsonObject[]>;
  /** Runs a text of one or more statements that binds nothing, such as a migration file. */
  script(sql: string): Promise<void>;
}

/**
 * Runs every query against a database outside the platform. Each call takes a connection from
 * a bounded pool, works in a read-only transaction under a statement timeout and the
 * configured search path, and ends with a rollback. The platform's own timer cancels a call
 * the database did not end. Every failure is a `PostgresExecutorError`.
 *
 * `change` is the one call that writes, for a database the platform manages itself.
 */
export interface PostgresExecutor {
  query(input: PostgresQueryInput): Promise<PostgresQueryResult>;
  /** Consumes the whole read-only cursor inside its transaction, with bounded batches. */
  stream<T>(
    input: PostgresQueryInput & { rowBytes: number; timeoutMs?: number },
    consume: (result: {
      columns: PostgresQueryResult["columns"];
      rows: AsyncIterable<JsonObject>;
    }) => Promise<T>
  ): Promise<T>;
  /**
   * Await every statement and promise chain within `work`. By default, any refusal or
   * statement failure in `work` prevents commit, even after rollback to a savepoint.
   * If `work` resolves despite a failure, `change` rejects with the first such error
   * marked `changeRolledBack`.
   * The handles expire when `work` ends. Detection of late chained statements is
   * best-effort. Only refusals detected before pending statements finish settling
   * can still prevent commit.
   * With `transaction: false`, `work` can recover from statement failures.
   * Nothing screens its statements: its caller is platform code on a database of the
   * platform, and the role of the target is what bounds it.
   */
  change<T>(
    input: PostgresChangeInput,
    work: (statements: PostgresChangeStatements) => Promise<T>
  ): Promise<T>;
  describe(input: PostgresDescribeInput): Promise<PostgresDescribeResult>;
  /** What the account may read and change. Data about the role only, never a business row. */
  readPrivileges(target: PostgresTarget): Promise<PostgresPrivileges>;
  ping(target: PostgresTarget): Promise<void>;
  /** Closes the idle connections. Call it when no call is in flight. */
  close(): Promise<void>;
}

export interface CreatePostgresExecutorInput {
  secrets: ScopedSecretResolver;
  pinAddress: PinPostgresAddress;
  /**
   * The most connections one pool of this executor holds, for an executor whose databases the
   * platform runs itself and sizes from release config. Left out, the ceiling that protects a
   * customer's database applies: `POSTGRES_POOL_MAX_CONNECTIONS`.
   */
  poolMaxConnections?: number;
}

export function createPostgresExecutor(input: CreatePostgresExecutorInput): PostgresExecutor {
  const pools = new Map<string, PostgresPool>();

  /** One pool per target and credential handle. The schemas and limits of a call do not split it. */
  function poolFor(location: PostgresLocation, credentialHandle: string): PostgresPool {
    const key = JSON.stringify([
      location.host,
      location.port,
      location.database,
      location.user,
      location.tls,
      location.caBundle ?? null,
      credentialHandle
    ]);
    let pool = pools.get(key);
    if (!pool) {
      pool = new PostgresPool(
        () => new PostgresConnection({ ...input, location, credentialHandle })
      );
      pools.set(key, pool);
    }
    return pool;
  }

  async function guarded<T>(
    target: PostgresTarget,
    work: (
      session: PostgresConnection,
      limits: ResolvedPostgresLimits,
      location: PostgresLocation
    ) => Promise<T>,
    shape: CallShape = READ_ONLY_CALL
  ): Promise<T> {
    // Read once, before anything is awaited. What the address check saw is what is dialled,
    // whatever the caller does to its object meanwhile.
    const location = frozenLocation(target.location);
    const limits = resolvePostgresLimits(target.limits, input.poolMaxConnections);
    const { signal, secrets } = target;
    const pool = poolFor(location, target.credentialHandle);
    const connection = await pool.acquire(limits.maxConnections, signal);
    connection.useSecrets(secrets);
    const timeoutMs = shape.timeoutMs ?? limits.statementTimeoutMs;
    const interruption = watchInterruption(timeoutMs + POSTGRES_DEADLINE_GRACE_MS, signal);
    const first = await Promise.race([
      interruption.raised,
      transacted(connection, limits.maxBytes + POSTGRES_READ_MARGIN_BYTES, shape, async () => {
        // A change runs under the settings of its role, which the platform set on it.
        if (shape.opening === READ_ONLY_CALL.opening) {
          await applySettings(
            connection,
            location.schemas,
            shape.timeoutMs ?? limits.statementTimeoutMs
          );
        }
        return work(connection, limits, location);
      })
    ]);
    interruption.stop();
    if (typeof first === "string") {
      await connection.cancelRunningQuery(POSTGRES_DEADLINE_GRACE_MS);
      pool.discard(connection);
      throw new PostgresExecutorError(first);
    }
    if (first.clean) pool.release(connection);
    else {
      // The server may still be producing what the executor stopped reading.
      if (connection.readLimitPassed) {
        await connection.cancelRunningQuery(POSTGRES_DEADLINE_GRACE_MS);
      }
      pool.discard(connection);
    }
    if (first.outcome.ok) return first.outcome.value;
    const { error } = first.outcome;
    const rolledBack = error instanceof ChangeRolledBack;
    const options = rolledBack ? { changeRolledBack: true as const } : undefined;
    const failure = rolledBack ? error.failure : error;
    if (connection.readLimitPassed)
      throw new PostgresExecutorError("failed", undefined, undefined, options);
    throw failure instanceof CallerStatementFailure
      ? toPostgresExecutorError(failure.error, true, options)
      : toPostgresExecutorError(failure, false, options);
  }

  return {
    async query(query) {
      const { sql } = query;
      screenPostgresQuery(sql);
      const parameters = bindPostgresParameters(query.parameters ?? []);
      return guarded(query, async (session, limits) => {
        const described = await callerStatement(() => session.columns(sql, parameters));
        const columns = await resultColumns(session, described);
        const batchRows = Math.min(POSTGRES_CURSOR_BATCH_ROWS, limits.maxRows + 1);
        const batches = session.cursor(sql, parameters, batchRows);
        const read = await callerStatement(() =>
          readCapped(batches, columns, limits, () => session.readLimitPassed)
        );
        return {
          columns: columns.map(({ key, type }) => ({ name: key, type })),
          rows: read.rows,
          rowCount: read.rows.length,
          truncated: read.truncatedBy !== undefined,
          ...(read.truncatedBy === undefined ? {} : { truncatedBy: read.truncatedBy })
        };
      });
    },
    async stream(query, consume) {
      screenPostgresQuery(query.sql);
      const parameters = bindPostgresParameters(query.parameters ?? []);
      return guarded(
        query,
        async (session) => {
          const described = await callerStatement(() => session.columns(query.sql, parameters));
          const columns = await resultColumns(session, described);
          async function* rows() {
            const batches = session.cursor(query.sql, parameters, POSTGRES_CURSOR_BATCH_ROWS);
            const bytes = query.rowBytes * POSTGRES_CURSOR_BATCH_ROWS + POSTGRES_READ_MARGIN_BYTES;
            for await (const batch of boundedBatches(session, batches, bytes, query.signal)) {
              for (const raw of batch) yield readPostgresRow(raw, columns);
            }
          }
          // The consumer is awaited here: its failure rolls back and releases the cursor.
          return consume({
            columns: columns.map(({ key, type }) => ({ name: key, type })),
            rows: rows()
          });
        },
        {
          ...READ_ONLY_CALL,
          ...(query.timeoutMs === undefined ? {} : { timeoutMs: query.timeoutMs })
        }
      );
    },
    change(change, work) {
      const timeoutMs = Math.max(1, Math.trunc(change.timeoutMs));
      const transactional = change.transaction !== false;
      return guarded(
        change,
        (session, limits) =>
          withChangeStatements(session, limits, change.signal, transactional, work),
        transactional
          ? { opening: "begin", onSuccess: "commit", onFailure: "rollback", timeoutMs }
          : { opening: "select 1", timeoutMs }
      );
    },
    describe(describe) {
      const { relation } = describe;
      return guarded(describe, (session, limits, location) =>
        describePostgres(session, {
          schemas: location.schemas,
          maxRelations: limits.maxRows,
          ...(relation === undefined ? {} : { relation })
        })
      );
    },
    readPrivileges: (target) => guarded(target, (session) => readPostgresPrivileges(session)),
    async ping(target) {
      await guarded(target, (session) => session.run("select 1"));
    },
    async close() {
      await Promise.all([...pools.values()].map((pool) => pool.close()));
      pools.clear();
    }
  };
}

/** How a call opens and ends on its connection. */
interface CallShape {
  /** The first statement of the call. It begins the transaction where the call has one. */
  opening: string;
  /** What ends the transaction of a call whose work went through, and of one whose work failed. */
  onSuccess?: string;
  onFailure?: string;
  /** The platform's own deadline, where it is not the statement timeout of the limits. */
  timeoutMs?: number;
}

const READ_ONLY_CALL: CallShape = {
  opening: "begin read only",
  onSuccess: "rollback",
  onFailure: "rollback"
};

class ChangeRolledBack {
  constructor(readonly failure: unknown) {}
}

/** The statements of a change, with their parameters bound and their failures the caller's. */
async function withChangeStatements<T>(
  session: PostgresConnection,
  limits: ResolvedPostgresLimits,
  signal: AbortSignal | undefined,
  transactional: boolean,
  work: (statements: PostgresChangeStatements) => Promise<T>
): Promise<T> {
  let ended = false;
  let openCursor: AsyncGenerator<JsonObject[], void> | undefined;
  let firstFailure: ChangeRolledBack | undefined;
  const pending = new Set<Promise<unknown>>();

  function requireAvailable() {
    if (ended) throw new PostgresExecutorError("query_rejected", "The change has ended.");
    if (openCursor) {
      throw new PostgresExecutorError(
        "query_rejected",
        "End the batches loop before issuing another statement."
      );
    }
  }

  function rememberFailure(error: unknown) {
    firstFailure ??= new ChangeRolledBack(error);
  }

  function execute<R>(run: () => Promise<R>): Promise<R> {
    const result = attempt();
    pending.add(result);
    const settled = () => pending.delete(result);
    result.then(settled, settled);
    return result;

    // Record synchronous refusals before another statement can fail in the same turn.
    async function attempt() {
      try {
        requireAvailable();
        return await run();
      } catch (error) {
        rememberFailure(error);
        throw error;
      }
    }
  }

  const statements: PostgresChangeStatements = {
    run: (sql, parameters = []) =>
      execute(() => {
        const bound = bindPostgresParameters(parameters);
        return callerStatement(() => session.run(sql, bound));
      }),
    batches(sql, parameters = [], batchRows = POSTGRES_CURSOR_BATCH_ROWS) {
      const cursor = read();
      return cursor;

      async function* read() {
        try {
          requireAvailable();
          // PostgreSQL treats a nonpositive signed Execute row count as fetch-all.
          if (!Number.isInteger(batchRows) || batchRows <= 0 || batchRows > 2_147_483_647) {
            throw new PostgresExecutorError(
              "query_rejected",
              "batchRows must be a positive integer no greater than 2147483647."
            );
          }
          const bound = bindPostgresParameters(parameters);
          openCursor = cursor;
          const described = await callerStatement(() => session.columns(sql, bound));
          const columns = await resultColumns(session, described).catch((error: unknown) => {
            // The catalog query can abort the transaction, but its message is internal.
            throw toPostgresExecutorError(error);
          });
          const batches = session.cursor(sql, bound, batchRows);
          const bytes = limits.maxBytes + POSTGRES_READ_MARGIN_BYTES;
          for await (const batch of boundedBatches(session, batches, bytes, signal)) {
            yield batch.map((raw) => readPostgresRow(raw, columns));
          }
        } catch (error) {
          rememberFailure(error);
          throw error;
        } finally {
          if (openCursor === cursor) openCursor = undefined;
        }
      }
    },
    script: (sql) => execute(() => callerStatement(() => session.script(sql)))
  };
  let value: T;
  try {
    value = await work(statements);
  } finally {
    ended = true;
    // A caller using next() directly may leave the cursor suspended at a yield.
    try {
      await openCursor?.return();
    } catch (error) {
      if (!transactional) throw error;
      rememberFailure(error);
    } finally {
      if (pending.size) await Promise.allSettled(pending);
    }
  }
  // PostgreSQL accepts COMMIT on an aborted transaction as a rollback.
  if (transactional && firstFailure) throw firstFailure;
  return value;
}

async function* boundedBatches(
  session: PostgresConnection,
  batches: AsyncIterable<PostgresTextRow[]>,
  bytes: number,
  signal: AbortSignal | undefined
) {
  session.resetReadLimit(bytes);
  const cursor = batches[Symbol.asyncIterator]();
  try {
    for (;;) {
      const { done, value: batch } = await callerStatement(() => cursor.next());
      if (done) return;
      signal?.throwIfAborted();
      // The chunk that crossed the socket cap may also have completed the batch.
      // Reject it before the consumer can use it or stop the cursor early.
      if (session.readLimitPassed) throw new PostgresExecutorError("failed");
      // The consumer may stop early and issue another statement on the same connection.
      session.resetReadLimit(bytes);
      yield batch;
    }
  } finally {
    await cursor.return?.();
  }
}

/** A failure of the statement the caller wrote, on a session that had authenticated. */
class CallerStatementFailure {
  constructor(readonly error: unknown) {}
}

async function callerStatement<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new CallerStatementFailure(error);
  }
}

function frozenLocation(location: PostgresLocation): PostgresLocation {
  return Object.freeze({
    host: location.host,
    port: location.port,
    database: location.database,
    user: location.user,
    tls: location.tls,
    ...(location.caBundle === undefined ? {} : { caBundle: location.caBundle }),
    schemas: Object.freeze([...location.schemas])
  });
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Runs `work` in the transaction of its call shape. A read-only call always ends with a
 * rollback, so nothing a query set on the session outlives it. What the end of a transaction
 * leaves on a session, such as an advisory lock a query took for the session, is discarded
 * after it. It never rejects. `clean` says whether both went through, which is what makes the
 * connection fit for the next call. A commit the database refuses is the failure of the call.
 */
async function transacted<T>(
  connection: PostgresConnection,
  readLimitBytes: number,
  shape: CallShape,
  work: () => Promise<T>
): Promise<{ outcome: Outcome<T>; clean: boolean }> {
  try {
    await connection.begin(shape.opening, readLimitBytes);
  } catch (error) {
    return { outcome: { ok: false, error }, clean: false };
  }
  let outcome: Outcome<T>;
  try {
    outcome = { ok: true, value: await work() };
  } catch (error) {
    outcome = { ok: false, error };
  }
  // A connection that read too much is closed, and asking it again would open another.
  if (connection.readLimitPassed) {
    if (outcome.ok && shape.onSuccess === "commit") {
      // guarded supplies the read-limit error.
      outcome = { ok: false, error: new ChangeRolledBack(undefined) };
    }
    return { outcome, clean: false };
  }
  const ending = outcome.ok ? shape.onSuccess : shape.onFailure;
  try {
    // Sent together, so that the two cost one round trip.
    await Promise.all([
      ...(ending === undefined ? [] : [connection.run(ending)]),
      connection.run("discard all")
    ]);
    return { outcome, clean: true };
  } catch (error) {
    return {
      outcome: outcome.ok && ending === "commit" ? { ok: false, error } : outcome,
      clean: false
    };
  }
}

/** Both settings last for the transaction only, and the rollback removes them. */
async function applySettings(
  session: PostgresSession,
  schemas: readonly string[],
  statementTimeoutMs: number
): Promise<void> {
  const timeout = textParameter(String(statementTimeoutMs));
  if (schemas.length === 0) {
    await session.run("select set_config('statement_timeout', $1, true)", [timeout]);
    return;
  }
  const searchPath = schemas.map((schema) => `"${schema.replaceAll('"', '""')}"`).join(", ");
  await session.run(
    "select set_config('statement_timeout', $1, true), set_config('search_path', $2, true)",
    [timeout, textParameter(searchPath)]
  );
}

/**
 * The platform's own end of a call: the deadline, or the caller's abort. It resolves with the
 * kind of error the call then fails with. No setting a query can change reaches it.
 */
function watchInterruption(
  deadlineMs: number,
  signal: AbortSignal | undefined
): { raised: Promise<"timeout" | "cancelled">; stop(): void } {
  let stop = (): void => undefined;
  const raised = new Promise<"timeout" | "cancelled">((resolve) => {
    const onAbort = () => resolve("cancelled");
    const timer = setTimeout(() => resolve("timeout"), deadlineMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
  });
  return { raised, stop };
}

const typeRow = z.object({
  oid: z.string(),
  name: z.string(),
  element_oid: z.string().nullable(),
  delimiter: z.string().nullable()
});

/** The name of each type of a result and, for an array type, what its elements are. */
const RESULT_TYPES = `
  select
    type.oid::text as oid,
    pg_catalog.format_type(type.oid, null) as name,
    element.oid::text as element_oid,
    element.typdelim::text as delimiter
  from pg_catalog.pg_type type
  left join pg_catalog.pg_type element
    on element.oid = type.typelem and type.typcategory = 'A'
  where type.oid = any($1::oid[])
`;

interface ResultColumn {
  /** The key of the column in a row. */
  key: string;
  type: string;
  read: PostgresValueReader;
}

async function resultColumns(
  session: PostgresSession,
  columns: readonly { name: string; typeOid: number }[]
): Promise<ResultColumn[]> {
  if (columns.length === 0) return [];
  const oids: BoundPostgresParameter = {
    oid: 0,
    text: `{${[...new Set(columns.map((column) => column.typeOid))].join(",")}}`
  };
  const types = new Map(
    z
      .array(typeRow)
      .parse(await session.run(RESULT_TYPES, [oids]))
      .map((type) => [type.oid, type])
  );
  const keys = postgresRowKeys(columns.map((column) => column.name));
  return columns.map((column, index) => {
    const type = types.get(String(column.typeOid));
    const element =
      type?.element_oid && type.delimiter
        ? { element: { oid: Number(type.element_oid), delimiter: type.delimiter } }
        : {};
    return {
      key: keys[index] ?? column.name,
      type: type?.name ?? "unknown",
      read: postgresValueReader({ oid: column.typeOid, ...element })
    };
  });
}

/**
 * Reads batches until a cap is reached and then stops reading, which closes the cursor. A row
 * counts with the bytes of its JSON form, and the row that would cross the byte cap is left out.
 *
 * The driver holds a batch whole before it hands it on. A batch that passes what the call may
 * read from its socket therefore never arrives: the connection has been ended, and the result
 * is the rows of the batches before it, cut by bytes.
 */
async function readCapped(
  batches: AsyncIterable<PostgresTextRow[]>,
  columns: readonly ResultColumn[],
  limits: ResolvedPostgresLimits,
  readLimitPassed: () => boolean
): Promise<{ rows: JsonObject[]; truncatedBy?: "rows" | "bytes" }> {
  const rows: JsonObject[] = [];
  let bytes = 0;
  try {
    for await (const batch of batches) {
      for (const raw of batch) {
        if (rows.length === limits.maxRows) return { rows, truncatedBy: "rows" };
        const row = readPostgresRow(raw, columns);
        bytes += Buffer.byteLength(JSON.stringify(row));
        if (bytes > limits.maxBytes) return { rows, truncatedBy: "bytes" };
        rows.push(row);
      }
    }
  } catch (error) {
    if (!readLimitPassed()) throw error;
    return { rows, truncatedBy: "bytes" };
  }
  return { rows };
}
