import {
  RUNTIME_UNIT_START_STALE_SECONDS,
  RUNTIME_UNITS_SWEEP_JOB_KIND,
  defineJobKind,
  defineSchedule,
  scheduledJobPayloadSchema,
  type BoxProvider,
  type ClientInstanceId,
  type Logger,
  type RuntimeUnitId,
  type RuntimeUnitsStore
} from "@work-shape/catalyst-core";

// The sweep of boxes (agent-workspace.md, Lifetime): every minute on the command worker, which
// alone holds the engine. It takes every box whose owner ended, that passed its lifetime or
// stood idle, and every box the provider holds for this instance that no live unit names: a
// stray, such as the box of a worker killed mid-start. No box outlives its run by more than
// one interval.

export const RUNTIME_UNITS_SWEEP_INTERVAL_MS = 60 * 1000;
/** Units one tick takes; the next tick takes the rest. */
const SWEEP_BATCH = 200;

export const sweepRuntimeUnitsJob = defineJobKind({
  kind: RUNTIME_UNITS_SWEEP_JOB_KIND,
  payloadSchema: scheduledJobPayloadSchema,
  maxAttempts: 1,
  backoff: { baseMs: 0, maxMs: 0 },
  leaseMs: 2 * 60 * 1000,
  concurrency: { global: 1 },
  // The next tick is the retry of a failed one.
  manualRetry: false
});

export const sweepRuntimeUnitsSchedule = defineSchedule({
  kind: sweepRuntimeUnitsJob,
  every: RUNTIME_UNITS_SWEEP_INTERVAL_MS,
  // A worker that comes back after a crash takes what it left at once.
  dueAtStart: true
});

export interface RuntimeUnitSweepResult {
  ended: number;
  stopped: number;
  strays: number;
  failed: number;
}

/** One pass of the sweep. A box that could not be taken is tried again at the next pass. */
export async function sweepRuntimeUnits(input: {
  clientInstanceId: ClientInstanceId;
  runtimeUnits: RuntimeUnitsStore;
  provider: BoxProvider;
  now: () => string;
  logger?: Pick<Logger, "warn">;
  /** Told of each box taken, so a worker forgets what it knew of it. */
  onDiscarded?: (unitId: RuntimeUnitId) => void;
}): Promise<RuntimeUnitSweepResult> {
  const { clientInstanceId, runtimeUnits, provider, now } = input;
  const result: RuntimeUnitSweepResult = { ended: 0, stopped: 0, strays: 0, failed: 0 };
  // The provider's truth first: a box's row is written before the box, so a box listed here
  // that no live row names is a stray, never one mid-start.
  const boxes = await provider.list({ instanceId: clientInstanceId });
  const taken = new Set<string>();
  const discard = async (unitId: RuntimeUnitId, providerRef: string | undefined) => {
    const refs = [
      ...(providerRef ? [providerRef] : []),
      ...boxes
        .filter((box) => box.unitId === unitId && box.providerRef !== providerRef)
        .map((box) => box.providerRef)
    ];
    for (const ref of refs) {
      await provider.discard({ unitId, providerRef: ref });
      taken.add(ref);
    }
    input.onDiscarded?.(unitId);
  };
  const due = await runtimeUnits.listRuntimeUnitsToSweep({
    clientInstanceId,
    now: now(),
    limit: SWEEP_BATCH
  });
  for (const { unit, reason } of due) {
    try {
      if (reason === "idle") {
        // Only where no command noted itself since: a command that came first keeps the box.
        const unusedFor =
          unit.state === "starting" ? RUNTIME_UNIT_START_STALE_SECONDS : unit.idleTimeoutSeconds;
        const unusedBefore = new Date(Date.parse(now()) - unusedFor * 1000).toISOString();
        const stopped = await runtimeUnits.stopRuntimeUnit({
          clientInstanceId,
          id: unit.id,
          unusedBefore
        });
        if (!stopped) continue;
        await discard(unit.id, stopped.providerRef);
        result.stopped += 1;
        continue;
      }
      const ended = await runtimeUnits.endRuntimeUnit({
        clientInstanceId,
        id: unit.id,
        state: "discarded",
        endReason: reason,
        now: now()
      });
      if (!ended) continue;
      await discard(unit.id, ended.providerRef);
      result.ended += 1;
    } catch (error) {
      result.failed += 1;
      input.logger?.warn(
        { unitId: unit.id, reason, error: error instanceof Error ? error.message : String(error) },
        "A box could not be taken; the next sweep tries again"
      );
    }
  }
  const holding = await runtimeUnits.listUnitsHoldingBoxes({
    clientInstanceId,
    ids: [...new Set(boxes.map((box) => box.unitId))]
  });
  for (const box of boxes) {
    if (holding.has(box.unitId) || taken.has(box.providerRef)) continue;
    try {
      await provider.discard(box);
      input.onDiscarded?.(box.unitId);
      result.strays += 1;
    } catch (error) {
      result.failed += 1;
      input.logger?.warn(
        { unitId: box.unitId, error: error instanceof Error ? error.message : String(error) },
        "A stray box could not be removed; the next sweep tries again"
      );
    }
  }
  return result;
}
