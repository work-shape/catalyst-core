import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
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
  await expect(async () => captured("select 1")).rejects.toMatchObject({ kind: "query_rejected" });
  expect(run).not.toHaveBeenCalled();
});

it("refuses a captured script after work rejects without touching the session", async () => {
  const { executor, script } = fixture();
  let captured: () => Promise<void>;
  await expect(
    executor.change(target, async (change) => {
      captured = () => change.script("select 1");
      throw new Error("stop");
    })
  ).rejects.toMatchObject({ kind: "failed" });
  await expect(async () => captured()).rejects.toMatchObject({ kind: "query_rejected" });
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

it("keeps the first statement failure even when work catches both", async () => {
  const { executor, run, script } = fixture();
  run.mockRejectedValueOnce({ code: "42P01" });
  script.mockRejectedValueOnce({ code: "25P02" });
  const result = executor.change(target, async (change) => {
    await change.run("select * from missing").catch(() => undefined);
    await change.script("select 1").catch(() => undefined);
  });
  await expect(result).rejects.toMatchObject({ kind: "query_rejected", sqlState: "42P01" });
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
  const result = executor.change(target, async (change) => {
    const batches = change.batches("select 1 as n")[Symbol.asyncIterator]();
    await batches.next().catch(() => undefined);
  });
  await expect(result).rejects.toMatchObject({ kind: "failed", sqlState: "42501" });
  expect(cursor).not.toHaveBeenCalled();
  expect(run.mock.calls.slice(1)).toEqual([["rollback"], ["discard all"]]);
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
