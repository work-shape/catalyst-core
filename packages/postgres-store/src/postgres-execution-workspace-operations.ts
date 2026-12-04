import { type ExecutionWorkspacesStore } from "@work-shape/catalyst-core";
import type { StoreOperations } from "./bind-operations";
import {
  listExecutionWorkspaceCleanupTargets,
  listExecutionWorkspaceObjectsForDeletion,
  markExecutionWorkspaceDeleted
} from "./postgres-execution-workspace-cleanup";
import {
  deleteWorkspaceFile,
  getWorkspaceFile,
  listWorkspaceFiles,
  upsertWorkspaceFile
} from "./postgres-execution-workspace-files";
import {
  ensureExecutionWorkspace,
  findExecutionWorkspaceOfActiveConversation,
  getExecutionWorkspace,
  getExecutionWorkspaceForConversation
} from "./postgres-execution-workspace-metadata";
import {
  cancelClaimedWorkspaceCommand,
  claimWorkspaceCommand,
  completeWorkspaceCommand,
  countActiveWorkspaceCommands,
  enqueueWorkspaceCommand,
  failWorkspaceCommand,
  getWorkspaceCommand,
  giveUpUnclaimedWorkspaceCommand,
  hasUnclaimedWorkspaceCommand,
  listWorkspaceCommandsWithoutJob,
  renewClaimedWorkspaceCommandLease,
  requestWorkspaceCommandCancellation
} from "./postgres-workspace-command-operations";

export const executionWorkspaceOperations = {
  ensureExecutionWorkspace,
  getExecutionWorkspace,
  getExecutionWorkspaceForConversation,
  findExecutionWorkspaceOfActiveConversation,
  getWorkspaceFile,
  upsertWorkspaceFile,
  deleteWorkspaceFile,
  listWorkspaceFiles,
  countActiveWorkspaceCommands,
  enqueueWorkspaceCommand,
  getWorkspaceCommand,
  claimWorkspaceCommand,
  renewClaimedWorkspaceCommandLease,
  listWorkspaceCommandsWithoutJob,
  completeWorkspaceCommand,
  failWorkspaceCommand,
  requestWorkspaceCommandCancellation,
  hasUnclaimedWorkspaceCommand,
  giveUpUnclaimedWorkspaceCommand,
  cancelClaimedWorkspaceCommand,
  listExecutionWorkspaceCleanupTargets,
  listExecutionWorkspaceObjectsForDeletion,
  markExecutionWorkspaceDeleted
} satisfies StoreOperations<ExecutionWorkspacesStore>;

export { withdrawUnclaimedWorkspaceCommandsOfRuns } from "./postgres-workspace-command-operations";
