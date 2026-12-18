import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import { PostgresExecutorError } from "../src/executor/errors";
import { createPostgresExecutor, type PostgresChangeInput } from "../src/executor/executor";
import { PostgresConnection } from "../src/executor/pool";

const target: PostgresChangeInput = {
  location: {
    host: "db.invalid",
    port: 5432,
    database: "db",
    user: "writer",
    tls: "off",
    schemas: []
  },
  credentialHandle: "writer",
  timeoutMs: 1000
};

function fixture() {
  const executor = createPostgresExecutor({
    secrets: { getSecret: async () => undefined },
    pinAddress: async () => ({ allowed: false })
  });
  onTestFinished(async () => {
    vi.restoreAllMocks();
    await executor.close();
  });
  const session = PostgresConnection.prototype;
  vi.spyOn(session, "begin").mockResolvedValue();
  const run = vi.spyOn(session, "run").mockResolvedValue([]);
  const script = vi.spyOn(session, "script").mockResolvedValue();
  const columns = vi.spyOn(session, "columns").mockResolvedValue([]);
  const cursor = vi.spyOn(session, "cursor").mockImplementation(async function* () {
    throw { code: "42P01" };
  });
  return { executor, run, script, columns, cursor };
}

it("refuses a captured run after a change returns without touching the session", async () => {
  const { executor, run } = fixture();
  const captured = await executor.change(target, async (change) => change.run);
  run.mockClear();
  await expect(captured("select 1")).rejects.toMatchObject({ kind: "query_rejected" });
  expect(run).not.toHaveBeenCalled();
});

const invalidParameters = [{ type: "integer", value: "invalid" }] as const;
const refusedParameter = {
  kind: "query_rejected",
  message: "Parameter 1 does not match its type",
  changeRolledBack: true
};

it("rejects run with invalid parameters through its promise and rolls back", async () => {
  const { executor, run } = fixture();
  const result = executor.change(target, async (change) => {
    await expect(change.run("select $1", invalidParameters)).rejects.toMatchObject({
      kind: "query_rejected"
    });
  });
  await expect(result).rejects.toMatchObject(refusedParameter);
  expect(run.mock.calls).toEqual([["rollback"], ["discard all"]]);
});

it("rolls back an unawaited run with invalid parameters", async () => {
  const { executor, run } = fixture();
  const result = executor.change(target, async (change) => {
    expect(change.run("select $1", invalidParameters)).toBeInstanceOf(Promise);
  });
  await expect(result).rejects.toMatchObject(refusedParameter);
  expect(run.mock.calls).toEqual([["rollback"], ["discard all"]]);
});

it("rolls back the first write when a chain catches invalid parameters on the second", async () => {
  const { executor, run } = fixture();
  const first = "insert into items values (1)";
  const result = executor.change(target, async (change) => {
    await change
      .run(first)
      .then(() => change.run("insert into items values ($1)", invalidParameters))
      .catch(() => undefined);
  });
  await expect(result).rejects.toMatchObject(refusedParameter);
  expect(run.mock.calls).toEqual([[first, []], ["rollback"], ["discard all"]]);
});

it("can recover from invalid parameters with transaction: false", async () => {
  const { executor, run } = fixture();
  const result = executor.change({ ...target, transaction: false }, async (change) =>
    change.run("select $1", invalidParameters).catch(() => "recovered")
  );
  await expect(result).resolves.toBe("recovered");
  expect(run.mock.calls).toEqual([["discard all"]]);
});

it("rolls back when work catches a refusal while a cursor is open", async () => {
  const { executor, cursor, run, script } = fixture();
  cursor.mockImplementationOnce(async function* () {
    yield [];
  });
  const result = executor.change(target, async (change) => {
    const batches = change.batches("select 1")[Symbol.asyncIterator]();
    await batches.next();
    await change.script("select 2").catch(() => undefined);
  });
  await expect(result).rejects.toMatchObject({ kind: "query_rejected", changeRolledBack: true });
  expect(script).not.toHaveBeenCalled();
  expect(run.mock.calls).toEqual([["rollback"], ["discard all"]]);
});

it("rolls back when work catches invalid batch parameters", async () => {
  const { executor, columns, run } = fixture();
  const result = executor.change(target, async (change) => {
    const batches = change.batches("select $1", invalidParameters)[Symbol.asyncIterator]();
    await batches.next().catch(() => undefined);
  });
  await expect(result).rejects.toMatchObject(refusedParameter);
  expect(columns).not.toHaveBeenCalled();
  expect(run.mock.calls).toEqual([["rollback"], ["discard all"]]);
});

it("keeps the first refusal when run and batches both fail validation", async () => {
  const { executor } = fixture();
  const result = executor.change(target, async (change) => {
    const refused = change.run("select $1", invalidParameters);
    const batches = change.batches("select 1", [], 0)[Symbol.asyncIterator]();
    await Promise.allSettled([refused, batches.next()]);
  });
  await expect(result).rejects.toMatchObject(refusedParameter);
});

it("refuses a captured script after work rejects without touching the session", async () => {
  const { executor, script } = fixture();
  let captured!: () => Promise<void>;
  await expect(
    executor.change(target, async (change) => {
      captured = () => change.script("select 1");
      throw new Error("stop");
    })
  ).rejects.toMatchObject({ kind: "failed" });
  await expect(captured()).rejects.toMatchObject({ kind: "query_rejected" });
  expect(script).not.toHaveBeenCalled();
});

it("refuses the first next after a change returns without touching the session", async () => {
  const { executor, columns, cursor } = fixture();
  const batches = await executor.change(target, async (change) =>
    change.batches("select 1")[Symbol.asyncIterator]()
  );
  await expect(batches.next()).rejects.toMatchObject({ kind: "query_rejected" });
  expect(columns).not.toHaveBeenCalled();
  expect(cursor).not.toHaveBeenCalled();
});

it("rolls back when an unawaited next fails during cursor cleanup", async () => {
  const { executor, run } = fixture();
  const result = executor.change(target, async (change) => {
    const cursor = change.batches("select 1")[Symbol.asyncIterator]();
    void cursor.next().catch(() => undefined);
  });
  await expect(result).rejects.toMatchObject({ kind: "query_rejected", sqlState: "42P01" });
  expect(run.mock.calls).toEqual([["rollback"], ["discard all"]]);
});

async function* failingCursorClose() {
  try {
    yield [];
  } finally {
    throw { code: "34000", message: "private cursor name" };
  }
}

it("reports rollback and preserves the SQLSTATE when closing a suspended cursor fails", async () => {
  const { executor, cursor, run } = fixture();
  cursor.mockImplementationOnce(failingCursorClose);
  const result = executor.change(target, async (change) => {
    await change.batches("select 1")[Symbol.asyncIterator]().next();
  });
  await expect(result).rejects.toMatchObject({
    kind: "failed",
    sqlState: "34000",
    message: "The query failed.",
    changeRolledBack: true
  });
  expect(run.mock.calls).toEqual([["rollback"], ["discard all"]]);
});

it("settles pending statements and keeps the first failure when cursor close fails", async () => {
  const { executor, cursor, run, script } = fixture();
  cursor.mockImplementationOnce(failingCursorClose);
  let callsAtSettlement: number | undefined;
  script.mockImplementationOnce(async () => {
    await setImmediate();
    callsAtSettlement = run.mock.calls.length;
  });
  const result = executor.change(target, async (change) => {
    await change.run("select $1", invalidParameters).catch(() => undefined);
    void change.script("select 1").catch(() => undefined);
    await change.batches("select 2")[Symbol.asyncIterator]().next();
  });
  await expect(result).rejects.toMatchObject(refusedParameter);
  expect(callsAtSettlement).toBe(0);
  expect(run.mock.calls).toEqual([["rollback"], ["discard all"]]);
});

it("propagates a cursor close failure with transaction: false", async () => {
  const { executor, cursor, run } = fixture();
  cursor.mockImplementationOnce(failingCursorClose);
  const result = executor.change({ ...target, transaction: false }, async (change) => {
    await change.batches("select 1")[Symbol.asyncIterator]().next();
  });
  await expect(result).rejects.toMatchObject({ kind: "failed", sqlState: "34000" });
  await expect(result).rejects.not.toHaveProperty("changeRolledBack");
  expect(run.mock.calls).toEqual([["discard all"]]);
});

it("rolls back when an unawaited chain issues a second statement after work ends", async () => {
  const { executor, run } = fixture();
  run.mockImplementationOnce(async () => {
    await setImmediate();
    return [];
  });
  const result = executor.change(target, async (change) => {
    void change
      .run("select 1")
      .then(() => change.run("select 2"))
      .catch(() => undefined);
  });
  await expect(result).rejects.toMatchObject({ kind: "query_rejected", changeRolledBack: true });
  expect(run.mock.calls).toEqual([["select 1", []], ["rollback"], ["discard all"]]);
});

it("keeps the first statement failure even when work catches both", async () => {
  const { executor, run, script } = fixture();
  run.mockRejectedValueOnce({ code: "42P01" });
  script.mockRejectedValueOnce({ code: "25P02" });
  const result = executor.change(target, async (change) => {
    await change.run("select * from missing").catch(() => undefined);
    await change.script("select 1").catch(() => undefined);
  });
  await expect(result).rejects.toMatchObject({
    kind: "query_rejected",
    sqlState: "42P01",
    changeRolledBack: true
  });
});

it("fails a transaction when the read limit prevents commit", async () => {
  const { executor, run } = fixture();
  vi.spyOn(PostgresConnection.prototype, "readLimitPassed", "get").mockReturnValue(true);
  const result = executor.change(target, async () => "done");
  await expect(result).rejects.toMatchObject({ kind: "failed", changeRolledBack: true });
  expect(run).not.toHaveBeenCalled();
});

it("does not mark a commit failure as rolled back", async () => {
  const { executor, run } = fixture();
  run.mockRejectedValueOnce({ code: "ECONNRESET" });
  const result = executor.change(target, async () => undefined);
  await expect(result).rejects.toMatchObject({ kind: "unavailable" });
  await expect(result).rejects.not.toHaveProperty("changeRolledBack");
  expect(run.mock.calls).toEqual([["commit"], ["discard all"]]);
});

it("prefers the error thrown by work over a caught statement failure", async () => {
  const { executor, run } = fixture();
  run.mockRejectedValueOnce({ code: "42P01" });
  const result = executor.change(target, async (change) => {
    await change.run("select * from missing").catch(() => undefined);
    throw new PostgresExecutorError("cancelled");
  });
  await expect(result).rejects.toMatchObject({ kind: "cancelled" });
  expect(run.mock.calls.slice(1)).toEqual([["rollback"], ["discard all"]]);
});

it("returns the work result after a caught statement failure with transaction: false", async () => {
  const { executor, run } = fixture();
  run.mockRejectedValueOnce({ code: "42P01" });
  const result = executor.change({ ...target, transaction: false }, async (change) => {
    return change.run("select * from missing").catch(() => "recovered");
  });
  await expect(result).resolves.toBe("recovered");
  expect(run.mock.calls.slice(1)).toEqual([["discard all"]]);
});

it("rolls back when work catches a failed batch type lookup", async () => {
  const { executor, columns, run, cursor } = fixture();
  columns.mockResolvedValueOnce([{ name: "n", typeOid: 23 }]);
  run.mockRejectedValueOnce({ code: "42501", message: "internal catalog error" });
  let caught: unknown;
  const result = executor.change(target, async (change) => {
    const batches = change.batches("select 1 as n")[Symbol.asyncIterator]();
    await batches.next().catch((error: unknown) => {
      caught = error;
    });
  });
  const failure = { kind: "failed", sqlState: "42501", message: "The query failed." };
  await expect(result).rejects.toMatchObject(failure);
  expect(caught).toBeInstanceOf(PostgresExecutorError);
  expect(caught).toMatchObject(failure);
  expect(cursor).not.toHaveBeenCalled();
  expect(run.mock.calls.slice(1)).toEqual([["rollback"], ["discard all"]]);
});

it("can recover from a failed batch type lookup with transaction: false", async () => {
  const { executor, columns, run } = fixture();
  columns.mockResolvedValueOnce([{ name: "n", typeOid: 23 }]);
  run.mockRejectedValueOnce({ code: "42501", message: "internal catalog error" });
  const result = executor.change({ ...target, transaction: false }, async (change) => {
    const batches = change.batches("select 1 as n")[Symbol.asyncIterator]();
    return batches.next().catch(() => "recovered");
  });
  await expect(result).resolves.toBe("recovered");
  expect(run.mock.calls.slice(1)).toEqual([["discard all"]]);
});

it("waits for an unawaited script before deciding to commit", async () => {
  const { executor, script, run } = fixture();
  script.mockImplementationOnce(async () => {
    await setImmediate();
    throw { code: "28000" };
  });
  const result = executor.change(target, async (change) => {
    void change.script("select 1").catch(() => undefined);
  });
  await expect(result).rejects.toMatchObject({ kind: "failed", sqlState: "28000" });
  expect(run.mock.calls).toEqual([["rollback"], ["discard all"]]);
});
