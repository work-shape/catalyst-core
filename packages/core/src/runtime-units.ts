import type { BoxIsolation, BoxNetwork, RuntimeUnitId } from "./box-provider";
import type { AgentRunId, ClientInstanceId } from "./ids";
import type { ISODateString } from "./time";

// The one runtime table (agent-workspace.md, The one runtime table): a row per box, written
// before its provider is asked, so the sweep never takes a box mid-start for a stray. It holds
// no command, output or file name.

/** What owns a unit. A Development Environment is the second kind, later. */
export type RuntimeUnitKind = "agent_box";

/**
 * `starting` until the box answers, `ready` while it runs, `stopped` when no box runs for a
 * live owner (not yet started, or ended for idleness: the next command starts it again),
 * `discarded` and `failed` at its end.
 */
export type RuntimeUnitState = "starting" | "ready" | "stopped" | "discarded" | "failed";

/** Why a unit ended. */
export type RuntimeUnitEndReason = "owner_ended" | "expired" | "start_failed";

export interface RuntimeUnit {
  id: RuntimeUnitId;
  clientInstanceId: ClientInstanceId;
  kind: RuntimeUnitKind;
  ownerAgentRunId: AgentRunId;
  /** The provider that runs its box. Missing until a worker first starts it. */
  provider?: string;
  providerRef?: string;
  image?: string;
  profileName: string;
  isolation?: BoxIsolation;
  networkMode: BoxNetwork["mode"];
  state: RuntimeUnitState;
  createdAt: ISODateString;
  /** The end of the last command, or of the one running. Missing until a command ran. */
  lastUsedAt?: ISODateString;
  expiresAt: ISODateString;
  idleTimeoutSeconds: number;
  endedAt?: ISODateString;
  endReason?: RuntimeUnitEndReason;
}

/** Why the sweep takes a unit's box. */
export type RuntimeUnitSweepReason = "owner_ended" | "expired" | "idle";

export interface RuntimeUnitsStore {
  /**
   * The unit of an agent run's box: its live one, or the one that ended because its run ended
   * or its time was over, which is never started again. A new unit is written only where the
   * run has none, or its last one failed to start. Two calls at once write one.
   */
  ensureAgentBoxUnit(input: {
    clientInstanceId: ClientInstanceId;
    ownerAgentRunId: AgentRunId;
    profileName: string;
    networkMode: BoxNetwork["mode"];
    expiresAt: ISODateString;
    idleTimeoutSeconds: number;
    now: ISODateString;
  }): Promise<RuntimeUnit>;
  getRuntimeUnit(input: {
    clientInstanceId: ClientInstanceId;
    id: RuntimeUnitId;
  }): Promise<RuntimeUnit | undefined>;
  /**
   * Takes one of `slots` for a unit that runs no box, under a lock of the instance's units:
   * the unit becomes `starting` with its provider, image and isolation, and no provider
   * reference yet. `no_slot` where `slots` boxes run; `not_live` where the unit has ended or
   * already runs one.
   */
  claimRuntimeUnitStart(input: {
    clientInstanceId: ClientInstanceId;
    id: RuntimeUnitId;
    slots: number;
    provider: string;
    image: string;
    isolation: BoxIsolation;
    now: ISODateString;
  }): Promise<"claimed" | "no_slot" | "not_live">;
  /** A `starting` unit whose box answers. False where the unit is no longer `starting`. */
  markRuntimeUnitReady(input: {
    clientInstanceId: ClientInstanceId;
    id: RuntimeUnitId;
    providerRef: string;
    now: ISODateString;
  }): Promise<boolean>;
  /** Notes a command on a `ready` unit. False where it is not `ready`: its box was taken. */
  touchRuntimeUnit(input: {
    clientInstanceId: ClientInstanceId;
    id: RuntimeUnitId;
    now: ISODateString;
  }): Promise<boolean>;
  /**
   * The command that holds a `ready` unit's box from now: the one whose processes and files it
   * is. A later command takes it over from one whose worker stalled. False where the unit is
   * not `ready`.
   */
  holdRuntimeUnit(input: {
    clientInstanceId: ClientInstanceId;
    id: RuntimeUnitId;
    commandId: string;
    now: ISODateString;
  }): Promise<boolean>;
  /** Whether the command still holds the unit's box: none other took it over since. */
  isRuntimeUnitHeld(input: {
    clientInstanceId: ClientInstanceId;
    id: RuntimeUnitId;
    commandId: string;
  }): Promise<boolean>;
  /** The command lets go of the unit's box, where it still holds it, and notes its end. */
  releaseRuntimeUnit(input: {
    clientInstanceId: ClientInstanceId;
    id: RuntimeUnitId;
    commandId: string;
    now: ISODateString;
  }): Promise<void>;
  /**
   * A unit that holds a slot becomes `stopped`: its box is taken, and started again at the next
   * command. With `unusedBefore` only where no command noted itself since, so a command that
   * came first keeps the box. Answers the stopped unit, with the box it held, or nothing where it was not stopped.
   */
  stopRuntimeUnit(input: {
    clientInstanceId: ClientInstanceId;
    id: RuntimeUnitId;
    unusedBefore?: ISODateString;
  }): Promise<RuntimeUnit | undefined>;
  /** A live unit ends. Answers the ended unit, with the box it held, or nothing where it had ended. */
  endRuntimeUnit(input: {
    clientInstanceId: ClientInstanceId;
    id: RuntimeUnitId;
    state: "discarded" | "failed";
    endReason: RuntimeUnitEndReason;
    now: ISODateString;
  }): Promise<RuntimeUnit | undefined>;
  /** The live units the sweep takes now, each with why. */
  listRuntimeUnitsToSweep(input: {
    clientInstanceId: ClientInstanceId;
    now: ISODateString;
    limit: number;
  }): Promise<Array<{ unit: RuntimeUnit; reason: RuntimeUnitSweepReason }>>;
  /** Which of `ids` name a unit that may hold a box: `starting` or `ready`. */
  listUnitsHoldingBoxes(input: {
    clientInstanceId: ClientInstanceId;
    ids: readonly RuntimeUnitId[];
  }): Promise<Set<RuntimeUnitId>>;
}

/** The kind of the scheduled job that takes what boxes outlived their owner, time or use. */
/**
 * How long a box may take to start. A unit `starting` for longer lost its worker mid-start:
 * the sweep takes it, whatever command of its run waits for it.
 */
export const RUNTIME_UNIT_START_STALE_SECONDS = 10 * 60;

export const RUNTIME_UNITS_SWEEP_JOB_KIND = "runtime_units.sweep";
