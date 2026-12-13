import { performance } from "node:perf_hooks";
import {
  asAgentRunId,
  defineJobHandler,
  defineJobKind,
  type Logger
} from "@work-shape/catalyst-core";
import {
  createPostgresAgentRunSignals,
  createPostgresJobWorker
} from "@work-shape/catalyst-postgres-store";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { required, waitUntil } from "./support/assertions";
import { usePostgresSuite } from "./support/postgres-suite";

const silent: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return silent;
  }
};

// The two store pools of the suite stand for two processes: each listens on its own.
describe("signals between processes through Postgres", () => {
  const db = usePostgresSuite("postgres_signals");

  /** Resolves `true` once `wait` does, `false` after `ms`. */
  function settles(wait: Promise<void>, ms = 5_000): Promise<boolean> {
    return Promise.race([
      wait.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))
    ]);
  }

  // Without the signal, a worker that just went idle finds the job at its next poll, a second
  // later.
  it("wakes a job worker of another process when a job is queued", async () => {
    const clientInstanceId = db.clientInstance("signal_jobs");
    const kind = defineJobKind({
      kind: "test.signals.ping",
      payloadSchema: z.object({ queuedAt: z.number() }),
      leaseMs: 30_000,
      maxAttempts: 1,
      backoff: { baseMs: 1_000, maxMs: 1_000 },
      concurrency: {}
    });
    let pickedUpAfterMs: number | undefined;
    const worker = createPostgresJobWorker({
      stores: db.secondStore,
      clientInstanceId,
      workerId: "signals-test",
      logger: silent,
      handlers: [
        defineJobHandler({
          kind,
          slots: 1,
          async run(job) {
            pickedUpAfterMs = performance.now() - job.payload.queuedAt;
          }
        })
      ]
    });
    worker.start();
    try {
      await worker.idle();
      await db.store.jobs.enqueue(kind, { queuedAt: performance.now() }, { clientInstanceId });
      await waitUntil(() => pickedUpAfterMs !== undefined, "the worker ran the job");
    } finally {
      await worker.stop();
    }
    expect(pickedUpAfterMs).toBeLessThan(500);
  });

  it("tells the observers and the worker of another process about their run alone", async () => {
    const api = required(createPostgresAgentRunSignals(db.store), "signals of the first pool");
    const worker = required(createPostgresAgentRunSignals(db.secondStore), "signals of the second");
    const runId = asAgentRunId(`run_${crypto.randomUUID()}`);
    const otherRunId = asAgentRunId(`run_${crypto.randomUUID()}`);

    const observed = worker.observations.subscribe(runId);
    const otherObserved = worker.observations.subscribe(otherRunId);
    const cancelled = api.cancellations.subscribe(runId);
    // The listening connections open at the first subscription.
    await waitUntil(
      async () => (await listeners(db.first)) && (await listeners(db.second)),
      "both listen"
    );

    api.observations.notify(runId);
    worker.cancellations.notify(runId);
    expect(await settles(observed.wait)).toBe(true);
    expect(await settles(cancelled.wait)).toBe(true);
    expect(await settles(otherObserved.wait, 200)).toBe(false);
    otherObserved.stop();
  });

  it("still hears signals after its listening connection was lost", async () => {
    const api = required(createPostgresAgentRunSignals(db.store), "signals of the first pool");
    const worker = required(createPostgresAgentRunSignals(db.secondStore), "signals of the second");
    const runId = asAgentRunId(`run_${crypto.randomUUID()}`);
    const observed = worker.observations.subscribe(runId);
    await waitUntil(() => listeners(db.second), "the second pool listens");

    await db.sql`
      select pg_terminate_backend(pid) from pg_stat_activity
      where application_name = ${db.second} and query ilike 'listen%'
    `;
    api.observations.notify(runId);
    expect(await settles(observed.wait)).toBe(true);
  });

  async function listeners(applicationName: string): Promise<boolean> {
    const rows = await db.sql<{ pid: number }[]>`
      select pid from pg_stat_activity
      where application_name = ${applicationName} and query ilike 'listen%'
    `;
    return rows.length > 0;
  }
});
