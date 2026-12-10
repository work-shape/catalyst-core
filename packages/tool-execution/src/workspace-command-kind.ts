import {
  WORKSPACE_COMMAND_JOB_KIND,
  defineJobKind,
  defineSchedule,
  scheduledJobPayloadSchema,
  subjectDedupeKey,
  type ExecutionWorkspaceId,
  type WorkspaceCommandId
} from "@work-shape/catalyst-core";
import { z } from "zod";

// The lease of a running command and of the copy on its row. A worker that was killed is
// noticed after this long, and until then the later commands of its workspace wait behind it.
export const WORKSPACE_COMMAND_LEASE_MS = 2 * 60 * 1000;
// How often the lease is renewed: three heartbeats may fail before the lease runs out. A
// heartbeat that finds the lease lost ends the command's process group.
export const WORKSPACE_COMMAND_HEARTBEAT_MS = 30 * 1000;
// How often a running command looks for a cancellation request on its row, as the old loop did.
export const WORKSPACE_COMMAND_CANCELLATION_CHECK_INTERVAL_MS = 1000;
// Transition release only: how often commands without a job are given one. Such a command
// waits at most this long when no worker of the previous release is left to take it.
const WORKSPACE_COMMAND_ADOPTION_INTERVAL_MS = 15 * 1000;
const SCHEDULED_LEASE_MS = 2 * 60 * 1000;

/**
 * Runs one row of `workspace_commands`. The row stays the record the tools read; the job is the
 * only claim on it. Enqueued by the command client in the transaction that writes the row and
 * served by the command worker.
 *
 * One attempt: a command that ran half is reported failed to the agent, which decides what to
 * do, and is never run a second time. One command per workspace at a time, in the order queued.
 * No retry by hand either: the job of a command that has ended finds its row ended and does
 * nothing.
 */
export const runWorkspaceCommandJob = defineJobKind({
  kind: WORKSPACE_COMMAND_JOB_KIND,
  // `unitId` names the box of an agent step's command; a chat's command has none.
  payloadSchema: z.object({ commandId: z.string().min(1), unitId: z.string().min(1).optional() }),
  maxAttempts: 1,
  backoff: { baseMs: 0, maxMs: 0 },
  leaseMs: WORKSPACE_COMMAND_LEASE_MS,
  heartbeatMs: WORKSPACE_COMMAND_HEARTBEAT_MS,
  concurrency: { perKey: 1 },
  manualRetry: false
});

/** How the job of a command is enqueued: one live job per command, one running per workspace. */
export function workspaceCommandJobOptions(command: {
  id: WorkspaceCommandId;
  workspaceId: ExecutionWorkspaceId;
}): { subject: string; dedupeKey: string; concurrencyKey: string } {
  return {
    subject: command.id,
    dedupeKey: subjectDedupeKey(runWorkspaceCommandJob.kind, command.id),
    concurrencyKey: command.workspaceId
  };
}

function defineScheduledKind(kind: string) {
  return defineJobKind({
    kind,
    payloadSchema: scheduledJobPayloadSchema,
    maxAttempts: 1,
    backoff: { baseMs: 0, maxMs: 0 },
    leaseMs: SCHEDULED_LEASE_MS,
    concurrency: { global: 1 },
    // The next tick is the retry of a failed one.
    manualRetry: false
  });
}

/**
 * Transition release only: gives a job to every command that waits for work and has none. An
 * API of the previous release queued it, or a worker of that release left it behind. It goes
 * with the lease columns of `workspace_commands` in the contract step.
 */
export const adoptWorkspaceCommandsJob = defineScheduledKind("workspace_command.adopt_legacy");

export const adoptWorkspaceCommandsSchedule = defineSchedule({
  kind: adoptWorkspaceCommandsJob,
  every: WORKSPACE_COMMAND_ADOPTION_INTERVAL_MS,
  // Commands in flight at the upgrade get their job as soon as the new worker is up.
  dueAtStart: true
});

/** Removes the hydrated workspace directories that no command has used for the idle time. */
export const cleanWorkspaceCommandTempStateJob = defineScheduledKind(
  "workspace_command.clean_temp_state"
);
