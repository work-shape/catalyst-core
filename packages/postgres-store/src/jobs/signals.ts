import { randomUUID } from "node:crypto";
import type { AgentRunId, Logger } from "@work-shape/catalyst-core";
import postgres, { type Sql } from "postgres";
import type { PostgresConnection } from "../postgres-database";

const TOPICS = ["jobs", "run_observations", "run_cancellations"] as const;
/** What a signal is about. The payload of each is a key: a run id, or nothing for jobs. */
export type SignalTopic = (typeof TOPICS)[number];
const CHANNELS: Record<SignalTopic, string> = {
  jobs: "catalyst_jobs",
  run_observations: "catalyst_run_observations",
  run_cancellations: "catalyst_run_cancellations"
};
// Each process sends itself a signal here now and then: one it does not hear back means its
// listening connection is gone, and it listens anew on a fresh one.
const PING_CHANNEL = "catalyst_signals_ping";
const PING_INTERVAL_MS = 30_000;
const PING_TIMEOUT_MS = 5_000;

/**
 * Wakes the waiters of this process and of every other process on the same database: a job
 * was queued, a run stored events, a run was asked to cancel. A signal carries no data: the
 * one who hears it reads the store. It only shortens a wait that a poll ends anyway, so a
 * signal that is lost costs time and nothing else.
 *
 * A process listens on one connection of its own, opened at the first subscription and kept
 * until the stores close. Signals are sent after the write committed, over the pool.
 */
export class PostgresSignals {
  private readonly waiters = new Map<SignalTopic, Map<string, Set<() => void>>>();
  // A signal whose `NOTIFY` is on its way; `true` once another was asked for meanwhile.
  private readonly sending = new Map<string, boolean>();
  // Tells this process's own signals apart when the database hands them back.
  private readonly origin = randomUUID();
  private listener: Sql | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pinging = false;
  private pingHeard: (() => void) | undefined;
  private closed = false;

  constructor(
    private readonly databaseUrl: string,
    private readonly sql: Sql,
    private readonly logger?: Logger
  ) {}

  /** Wakes the waiters for `key` here at once and, through the database, everywhere else. */
  notify(topic: SignalTopic, key = ""): void {
    if (this.closed) return;
    this.wake(topic, key);
    this.send(CHANNELS[topic], key);
  }

  /** Calls `wake` at every signal for `key` until the returned function is called. */
  subscribe(topic: SignalTopic, key: string, wake: () => void): () => void {
    if (this.closed) return () => undefined;
    const byKey = this.waiters.get(topic) ?? new Map<string, Set<() => void>>();
    this.waiters.set(topic, byKey);
    const set = byKey.get(key) ?? new Set();
    byKey.set(key, set);
    set.add(wake);
    this.startListening();
    return () => {
      set.delete(wake);
      if (set.size === 0 && byKey.get(key) === set) byKey.delete(key);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.pingTimer);
    this.waiters.clear();
    await this.stopListening();
  }

  private wake(topic: SignalTopic, key: string): void {
    for (const wake of [...(this.waiters.get(topic)?.get(key) ?? [])]) wake();
  }

  /** Wakes every waiter of `topic`: signals may have been missed, so each reads once more. */
  private wakeTopic(topic: SignalTopic): void {
    for (const set of this.waiters.get(topic)?.values() ?? []) for (const wake of [...set]) wake();
  }

  /**
   * One `NOTIFY` per channel and key on its way at a time. One asked for meanwhile is sent once
   * that one returned, so the last signal always leaves after the last write committed.
   */
  private send(channel: string, key: string): void {
    const id = `${channel}\u0000${key}`;
    if (this.sending.has(id)) {
      this.sending.set(id, true);
      return;
    }
    this.sending.set(id, false);
    this.sql
      .notify(channel, `${this.origin}:${key}`)
      .catch((error: unknown) => {
        this.logger?.debug({ err: error, channel }, "Postgres signal not sent; waiters poll");
      })
      .finally(() => {
        const again = this.sending.get(id) === true;
        this.sending.delete(id);
        if (again && !this.closed) this.send(channel, key);
      });
  }

  private startListening(): void {
    if (this.pingTimer || this.closed) return;
    this.listen().catch(() => undefined);
    this.pingTimer = setInterval(() => {
      this.ping().catch(() => undefined);
    }, PING_INTERVAL_MS);
    // A check is no reason to keep the process alive.
    this.pingTimer.unref();
  }

  private async listen(): Promise<void> {
    // `listen` holds a connection of its own beside the pool and listens again after it was
    // lost; this instance only owns it, so that a fresh one can replace it.
    const listener = postgres(this.databaseUrl, { max: 1, onnotice: () => undefined });
    this.listener = listener;
    try {
      for (const topic of TOPICS) {
        let listened = false;
        await listener.listen(
          CHANNELS[topic],
          (payload) => this.received(topic, payload),
          () => {
            // Listening again after the connection was lost: what came meanwhile is read now.
            if (listened) this.wakeTopic(topic);
            listened = true;
          }
        );
      }
      await listener.listen(PING_CHANNEL, (payload) => {
        if (payload === this.origin) this.pingHeard?.();
      });
      // What was signalled before the listening began is read now.
      for (const topic of TOPICS) this.wakeTopic(topic);
    } catch (error) {
      // The next ping finds nothing heard and listens anew.
      this.logger?.debug({ err: error }, "Postgres signals not heard; waiters poll");
    }
  }

  private async stopListening(): Promise<void> {
    const listener = this.listener;
    this.listener = undefined;
    await listener?.end({ timeout: 0 }).catch(() => undefined);
  }

  /** Listens anew on a fresh connection when this process does not hear its own signal. */
  private async ping(): Promise<void> {
    if (this.closed || this.pinging) return;
    this.pinging = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const heard = new Promise<boolean>((resolve) => {
        this.pingHeard = () => resolve(true);
      });
      // A pool too busy or a database away to send the ping says nothing about the listening
      // connection: the time for the answer starts once the ping was sent.
      const sent = await this.sql.notify(PING_CHANNEL, this.origin).then(
        () => true,
        () => false
      );
      if (!sent) return;
      const answered = await Promise.race([
        heard,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), PING_TIMEOUT_MS);
        })
      ]);
      if (answered || this.closed) return;
      this.logger?.warn("Postgres signals went unheard; listening anew");
      await this.stopListening();
      if (this.closed) return;
      await this.listen();
    } finally {
      clearTimeout(timer);
      this.pingHeard = undefined;
      this.pinging = false;
    }
  }

  private received(topic: SignalTopic, payload: string): void {
    const separator = payload.indexOf(":");
    if (separator < 0) return;
    // This process woke its own waiters when it sent the signal.
    if (payload.slice(0, separator) === this.origin) return;
    this.wake(topic, payload.slice(separator + 1));
  }
}

const signalsOfConnection = new WeakMap<PostgresConnection, PostgresSignals>();

export function registerSignals(db: PostgresConnection, signals: PostgresSignals): void {
  signalsOfConnection.set(db, signals);
}

/** The signals of the stores on `db`; none for a transaction or for stores made elsewhere. */
export function signalsOf(db: PostgresConnection): PostgresSignals | undefined {
  return signalsOfConnection.get(db);
}

/** A signal keyed by run, in the shape of `AgentRunSignal` of the agent runtime. */
export interface PostgresAgentRunSignal {
  notify(runId: AgentRunId): void;
  subscribe(runId: AgentRunId): { wait: Promise<void>; stop(): void };
}

/** The signals of one topic for one run at a time. */
export class PostgresRunSignal implements PostgresAgentRunSignal {
  constructor(
    private readonly signals: PostgresSignals,
    private readonly topic: Exclude<SignalTopic, "jobs">
  ) {}

  notify(runId: AgentRunId): void {
    this.signals.notify(this.topic, runId);
  }

  /** `wait` resolves at the next signal for the run; `stop` ends the subscription. */
  subscribe(runId: AgentRunId): { wait: Promise<void>; stop(): void } {
    let stop: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      stop = this.signals.subscribe(this.topic, runId, () => {
        stop();
        resolve();
      });
    });
    return { wait, stop: () => stop() };
  }
}
