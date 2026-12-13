import type { JobsStore } from "@work-shape/catalyst-core";
import { PostgresRunSignal, signalsOf, type PostgresAgentRunSignal } from "./jobs/signals";
import { connectionOf } from "./jobs/store";

export type { PostgresAgentRunSignal } from "./jobs/signals";

export interface PostgresAgentRunSignals {
  /** A run stored events: its observers read them. */
  observations: PostgresAgentRunSignal;
  /** A run was asked to cancel: the worker that holds it reads the request. */
  cancellations: PostgresAgentRunSignal;
}

/**
 * The signals an API and an agent run worker tell each other by, in one process or across
 * processes on the same database. `undefined` for stores that `createPostgresStores` did not
 * make; their waiters poll.
 */
export function createPostgresAgentRunSignals(stores: {
  jobs: JobsStore;
}): PostgresAgentRunSignals | undefined {
  let signals;
  try {
    signals = signalsOf(connectionOf(stores.jobs));
  } catch {
    return undefined;
  }
  if (!signals) return undefined;
  return {
    observations: new PostgresRunSignal(signals, "run_observations"),
    cancellations: new PostgresRunSignal(signals, "run_cancellations")
  };
}
