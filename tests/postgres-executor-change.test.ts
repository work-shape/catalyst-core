import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import {
  createPostgresExecutor,
  type PostgresChangeInput,
  type PostgresExecutor
} from "@work-shape/catalyst-postgres-connector";
import { changeWhole } from "../packages/data-stores/src/verbs";
import { required } from "./support/assertions";
import { executorFailure as failure, useCustomerDatabase } from "./support/customer-database";
import { beforeAllWithPostgres as beforeAll } from "./support/postgres-hooks";

// The one call of the executor that writes: `change`, for a database the platform manages
// itself. The account here may insert into `reporting.visits` and nothing else.

describe("a change through the Postgres executor", () => {
  const customer = useCustomerDatabase();
  let executor: PostgresExecutor | undefined;

  const calls = () => required(executor);
  const asWriter = (further: Partial<PostgresChangeInput> = {}): PostgresChangeInput => ({
    location: {
      host: customer.host,
      port: customer.port,
      database: customer.database,
      user: customer.writer,
      tls: "off",
      schemas: []
    },
    credentialHandle: "writer-password",
    timeoutMs: 5_000,
    ...further
  });
  const visits = async () =>
    z
      .array(z.object({ note: z.string() }))
      .parse(await customer.sql`select note from reporting.visits order by id`)
      .map((row) => row.note);

  beforeAll(() => {
    executor = createPostgresExecutor({
      secrets: { getSecret: (name) => Promise.resolve(customer.passwords.get(name)) },
      pinAddress: () => Promise.resolve({ allowed: true, address: customer.address })
    });
  });

  afterAll(async () => {
    await executor?.close();
  });

  it("commits the statements of one change together and answers what they return", async () => {
    const counted = await calls().change(asWriter(), async (change) => {
      await change.run("insert into reporting.visits (note) values ($1)", ["first"]);
      await change.script("insert into reporting.visits (note) values ('second'); select 1;");
      return change.run("select count(*)::integer as count from reporting.visits");
    });

    expect(counted).toEqual([{ count: 2 }]);
    expect(await visits()).toEqual(["first", "second"]);
  });

  it("rolls back everything when the work throws or a statement fails", async () => {
    const before = await visits();
    const thrown = calls().change(asWriter(), async (change) => {
      await change.run("insert into reporting.visits (note) values ($1)", ["lost"]);
      throw new Error("the work gave up");
    });
    const refused = calls().change(asWriter(), async (change) => {
      await change.run("insert into reporting.visits (note) values ($1)", ["lost"]);
      await change.script("insert into reporting.nowhere (note) values ('x')");
    });

    // Whatever the work throws leaves the executor as its own error, without the cause.
    expect(await failure(thrown)).toMatchObject({ kind: "failed" });
    expect(await failure(refused)).toMatchObject({ kind: "query_rejected", sqlState: "42P01" });
    expect(await visits()).toEqual(before);
  });

  it("rolls back a write when the callback catches a statement failure and restores a savepoint", async () => {
    const before = await visits();
    const writing = calls().change(asWriter(), async (change) => {
      await change.run("insert into reporting.visits (note) values ('before savepoint')");
      await change.run("savepoint attempt");
      try {
        await change.run("select 1 / 0");
      } catch {
        // Make the earlier write committable again.
        await change.run("rollback to savepoint attempt");
      }
    });

    await expect.soft(writing).rejects.toMatchObject({
      kind: "failed",
      sqlState: "22012",
      changeRolledBack: true
    });
    expect(await visits()).toEqual(before);
  });

  it("rolls back a write when the callback catches a parameter binding refusal and returns", async () => {
    const before = await visits();
    const writing = calls().change(asWriter(), async (change) => {
      await change.run("insert into reporting.visits (note) values ('before refusal')");
      try {
        await change.run("select $1", [{ type: "integer", value: "invalid" }]);
      } catch {
        return;
      }
    });

    await expect.soft(writing).rejects.toMatchObject({
      kind: "query_rejected",
      message: "Parameter 1 does not match its type",
      changeRolledBack: true
    });
    expect(await visits()).toEqual(before);
  });

  it("changeWhole reports a caught statement failure and rolls back earlier writes", async () => {
    const before = await visits();
    const writing = changeWhole(
      { runtime: { server: { executor: calls() } } },
      asWriter(),
      async (sql) => {
        await sql.run("insert into reporting.visits (note) values ('lost')");
        // Recover the transaction so an accidental commit would keep the insert.
        await sql.run("savepoint after_insert");
        await sql.run("select 1 / 0").catch(() => sql.run("rollback to savepoint after_insert"));
        return {};
      }
    );

    expect(await failure(writing)).toMatchObject({
      kind: "failed",
      sqlState: "22012",
      changeRolledBack: true
    });
    expect(await visits()).toEqual(before);
  });

  it("changeWhole rolls back an insert when work catches invalid run parameters", async () => {
    const before = await visits();
    const writing = changeWhole(
      { runtime: { server: { executor: calls() } } },
      asWriter(),
      async (sql) => {
        await sql.run("insert into reporting.visits (note) values ('lost')");
        // Binding fails locally, leaving the transaction free to commit the insert.
        await sql.run("select $1", [{ type: "integer", value: "invalid" }]).catch(() => undefined);
        return {};
      }
    );

    expect(await failure(writing)).toMatchObject({
      kind: "query_rejected",
      message: "Parameter 1 does not match its type",
      changeRolledBack: true
    });
    expect(await visits()).toEqual(before);
  });

  it("tells a statement past a limit of its session as failed, and too many connections as unavailable", async () => {
    const raising = (sqlState: string) =>
      calls().change(asWriter(), (change) =>
        change.script(`do $$ begin raise exception using errcode = '${sqlState}'; end $$`)
      );

    // Past `temp_file_limit` the statement failed for what it asked: the server is there.
    expect(await failure(raising("53400"))).toMatchObject({ kind: "failed", sqlState: "53400" });
    expect(await failure(raising("53300"))).toMatchObject({
      kind: "unavailable",
      sqlState: "53300"
    });
  });

  it("runs outside of a transaction when the change says so", async () => {
    const firstStatement = (further: Partial<PostgresChangeInput> = {}) =>
      calls().change(asWriter(further), (change) =>
        change.run("select now() = statement_timestamp() as first_statement")
      );

    // Inside a transaction `now()` is the time of its `begin`, which came before.
    expect(await firstStatement()).toEqual([{ first_statement: false }]);
    expect(await firstStatement({ transaction: false })).toEqual([{ first_statement: true }]);
  });

  it("can continue after a caught statement failure outside a transaction", async () => {
    const result = await calls().change(asWriter({ transaction: false }), async (change) => {
      await change.run("select 1 / 0").catch(() => undefined);
      return change.run("select 1 as n");
    });
    expect(result).toEqual([{ n: 1 }]);
  });

  it.each([
    { source: "without routine metadata", routine: undefined },
    { source: "from PL/pgSQL RAISE", routine: "exec_stmt_raise" }
  ])("discards constraint diagnostics $source", async ({ routine }) => {
    const refused = calls().change(asWriter(), async () => {
      throw {
        code: "23514",
        routine,
        constraint_name: "private-row-value",
        table_name: "private-row-value",
        column_name: "private-row-value"
      };
    });
    expect(await failure(refused)).toMatchObject({
      kind: "failed",
      sqlState: "23514",
      constraint: undefined
    });
  });

  it.each([
    { sqlState: "28000", kind: "failed" },
    { sqlState: "42P01", kind: "query_rejected" }
  ])("maps SQLSTATE $sqlState raised while fetching a later batch", async ({ sqlState, kind }) => {
    const seen: number[] = [];
    const reading = calls().change(asWriter(), async (change) => {
      await change.script(`
        create function pg_temp.fail_fetch() returns int language plpgsql as
        $$ begin raise exception using errcode = '${sqlState}'; end $$`);
      const sql =
        "select case when n = 2 then pg_temp.fail_fetch() else n end from generate_series(1, 2) n";
      for await (const batch of change.batches(sql, [], 1)) seen.push(batch.length);
    });

    expect(await failure(reading)).toMatchObject({ kind, sqlState });
    expect(seen).toEqual([1]);
  });

  it("rolls back the first write of an unawaited chain when the second is refused", async () => {
    const before = await visits();
    const writing = calls().change(asWriter(), async (change) => {
      void change
        .run("insert into reporting.visits (note) values ('first write')")
        .then(() => change.run("insert into reporting.visits (note) values ('second write')"))
        .catch(() => undefined);
    });

    expect(await failure(writing)).toMatchObject({
      kind: "query_rejected",
      changeRolledBack: true
    });
    expect(await visits()).toEqual(before);
  });

  it("reports a failed unawaited fetch and rolls back the change", async () => {
    const before = await visits();
    const reading = calls().change(asWriter(), async (change) => {
      await change.run("insert into reporting.visits (note) values ('lost')");
      const cursor = change
        .batches("select 1 / (2 - n) as value from generate_series(1, 2) n", [], 1)
        [Symbol.asyncIterator]();
      expect((await cursor.next()).value).toEqual([{ value: 1 }]);
      void cursor.next().catch(() => undefined);
    });

    expect(await failure(reading)).toMatchObject({ kind: "failed", sqlState: "22012" });
    expect(await visits()).toEqual(before);
  });

  it.each(["run", "script", "batches"] as const)(
    "rejects %s while a cursor is open",
    async (method) => {
      const reading = calls().change(asWriter({ timeoutMs: 500 }), async (change) => {
        for await (const batch of change.batches("select generate_series(1, 3)", [], 1)) {
          if (method === "batches") {
            await change.batches("select 1", [], 1)[Symbol.asyncIterator]().next();
          } else await change[method]("select 1");
          return batch;
        }
      });

      expect(await failure(reading)).toMatchObject({
        kind: "query_rejected",
        message: expect.stringContaining("End the batches loop")
      });
    }
  );

  it.each([0, -1, 1.5, NaN, Infinity, 2 ** 31])(
    "rejects invalid batchRows %s",
    async (batchRows) => {
      const reading = calls().change(asWriter(), async (change) => {
        for await (const batch of change.batches("select 1", [], batchRows)) return batch;
      });
      expect(await failure(reading)).toMatchObject({
        kind: "query_rejected",
        message: expect.stringContaining("positive integer")
      });
    }
  );

  it("closes a partially consumed iterator before committing", async () => {
    const reading = calls().change(asWriter({ timeoutMs: 500 }), async (change) => {
      const cursor = change
        .batches("select generate_series(1, 3) as n", [], 1)
        [Symbol.asyncIterator]();
      expect((await cursor.next()).value).toEqual([{ n: 1 }]);
      return cursor;
    });
    const cursor = await reading;
    expect((await cursor.next()).done).toBe(true);
  });

  it("changeWhole reports rollback when closing a suspended cursor fails after an insert", async () => {
    const before = await visits();
    const { PostgresConnection } = await vi.importActual<
      typeof import("../packages/postgres-connector/src/executor/pool")
    >("../packages/postgres-connector/src/executor/pool");
    const { cursor } = PostgresConnection.prototype;
    const spy = vi.spyOn(PostgresConnection.prototype, "cursor");
    onTestFinished(() => spy.mockRestore());
    spy.mockImplementationOnce(async function* (
      this: InstanceType<typeof PostgresConnection>,
      ...args
    ) {
      try {
        yield* cursor.call(this, ...args);
      } finally {
        throw { code: "34000" };
      }
    });
    const writing = changeWhole(
      { runtime: { server: { executor: calls() } } },
      asWriter(),
      async (sql) => {
        await sql.run("insert into reporting.visits (note) values ('lost')");
        await sql.batches("select generate_series(1, 2)", [], 1)[Symbol.asyncIterator]().next();
        return {};
      }
    );

    expect(await failure(writing)).toMatchObject({ sqlState: "34000", changeRolledBack: true });
    expect(await visits()).toEqual(before);
  });

  it("cancels a change when aborted between batches", async () => {
    const controller = new AbortController();
    const seen: number[] = [];
    const reading = calls().change(asWriter({ signal: controller.signal }), async (change) => {
      for await (const batch of change.batches("select generate_series(1, 3)", [], 1)) {
        seen.push(batch.length);
        controller.abort();
      }
    });

    expect(await failure(reading)).toMatchObject({ kind: "cancelled" });
    expect(seen).toEqual([1]);
  });

  it("rolls back a write when the batch consumer throws", async () => {
    const before = await visits();
    const seen: number[] = [];
    const reading = calls().change(asWriter(), async (change) => {
      await change.run("insert into reporting.visits (note) values ('lost')");
      for await (const batch of change.batches("select generate_series(1, 200)")) {
        seen.push(batch.length);
        throw new Error("The consumer stopped");
      }
    });

    expect(await failure(reading)).toMatchObject({ kind: "failed" });
    expect(seen).toHaveLength(1);
    expect(await visits()).toEqual(before);
  });

  it("reads batches outside a transaction and releases the cursor on break", async () => {
    const result = await calls().change(asWriter({ transaction: false }), async (change) => {
      const seen = [];
      for await (const batch of change.batches("select generate_series(1, 5) as n", [], 2)) {
        seen.push(batch);
        if (seen.length === 2) break;
      }
      return { seen, next: await change.run("select 6 as n") };
    });
    expect(result).toEqual({
      seen: [
        [{ n: 1 }, { n: 2 }],
        [{ n: 3 }, { n: 4 }]
      ],
      next: [{ n: 6 }]
    });
  });

  it("ends a change at its own time limit", async () => {
    const slow = calls().change(asWriter({ timeoutMs: 200 }), (change) =>
      change.run("select pg_sleep(30)")
    );

    expect(await failure(slow)).toMatchObject({ kind: "timeout" });
  });
});
