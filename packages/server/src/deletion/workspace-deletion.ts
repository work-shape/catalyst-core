import {
  isAppError,
  type AuditActor,
  type CollaborationWorkspaceId,
  type PlatformStores,
  type UserId
} from "@work-shape/catalyst-core";
import { assertConversationIdle } from "../conversations/conversation-idle";
import { deleteWorkspaceJob } from "../jobs/job-kinds";
import {
  acceptDeletion,
  countPendingCleanup,
  deletionDedupeKey,
  cancelRunsInProgress,
  clearUsageAttribution,
  retryPendingCleanup,
  type DeletionOutcome,
  type DeletionTransaction
} from "./subject-deletion";
import type { ChatServerOptions } from "../types";
import { deleteConversationAggregate } from "./user-deletion";
import { retireWorkspaceAssets } from "./workspace-assets";
import { deleteWorkspaceProjectObjects } from "../projects/project-cleanup";

export interface WorkspaceDeletionResult {
  collaborationWorkspaceId: CollaborationWorkspaceId;
  conversationCount: number;
  fileCount: number;
  memberCount: number;
}

interface WorkspaceDeletion {
  collaborationWorkspaceId: CollaborationWorkspaceId;
  actor: AuditActor;
  correlationId: string;
}

/**
 * Accepts the deletion of a Shared Workspace. The caller has checked who asks and that no
 * Conversation of the workspace has background work in progress. From the mark on the
 * workspace is closed.
 */
export async function requestWorkspaceDeletion(
  options: ChatServerOptions,
  input: WorkspaceDeletion & { actorUserId: UserId }
): Promise<DeletionOutcome<WorkspaceDeletionResult>> {
  return acceptDeletion(options, {
    job: deleteWorkspaceJob,
    payload: {
      collaborationWorkspaceId: input.collaborationWorkspaceId,
      actorUserId: input.actorUserId
    },
    subjectId: input.collaborationWorkspaceId,
    correlationId: input.correlationId,
    async mark(stores) {
      const marked = await stores.workspaces.markWorkspaceDeletionRequested({
        clientInstanceId: options.clientInstanceId,
        collaborationWorkspaceId: input.collaborationWorkspaceId
      });
      if (marked) {
        await stores.audit
          .recorder({
            clientInstanceId: options.clientInstanceId,
            recordedActor: input.actor,
            correlationId: input.correlationId
          })
          .record("collaboration_workspace.deletion_requested", {
            subject: input.collaborationWorkspaceId
          });
      }
      return marked;
    },
    complete: () =>
      completeWorkspaceDeletion(options, input, (fn) => options.stores.transaction(fn))
  });
}

/**
 * One pass of the deletion of a Shared Workspace whose deletion was requested: its
 * Conversations with their stored data, then its access requests, memberships and the
 * workspace itself. It asks the runs in the workspace to stop first, and throws while a
 * Conversation still has background work in progress or
 * data of deleted Conversations is still being removed; the next pass goes on from there.
 * Resolves undefined when the workspace is gone, or was never marked.
 */
export async function completeWorkspaceDeletion(
  options: ChatServerOptions,
  input: WorkspaceDeletion,
  transaction: DeletionTransaction
): Promise<WorkspaceDeletionResult | undefined> {
  const { collaborationWorkspaceId } = input;
  const scope = { clientInstanceId: options.clientInstanceId, collaborationWorkspaceId };
  const inDeletion = await options.stores.workspaces.getWorkspaceInDeletion(scope);
  if (!inDeletion) return undefined;
  await cancelRunsInProgress(options, { collaborationWorkspaceId });
  await retryPendingCleanup(options, { collaborationWorkspaceId });

  const conversations = await options.stores.conversations.listConversationsForWorkspace({
    ...scope,
    scope: { kind: "lifecycle" }
  });
  let conversationCount = 0;
  let fileCount = 0;
  const audit = options.auditRecorder.bind({
    recordedActor: input.actor,
    correlationId: input.correlationId
  });
  for (const conversation of conversations) {
    const current = await options.stores.conversations.getConversation(
      options.clientInstanceId,
      conversation.id
    );
    // A Conversation that was moved away meanwhile is no longer this workspace's to delete.
    if (!current || current.collaborationWorkspaceId !== collaborationWorkspaceId) continue;
    await assertConversationIdle(options, conversation.id);
    // The delete names the workspace and decides under the Conversation row lock, so a move
    // between the read above and here leaves the Conversation to its new workspace.
    const deletion = await deleteConversationAggregate(
      options,
      conversation.id,
      new Date().toISOString(),
      collaborationWorkspaceId
    ).catch((error: unknown) => {
      if (isAppError(error) && error.code === "NOT_FOUND") return undefined;
      throw error;
    });
    if (!deletion) continue;
    conversationCount += 1;
    if (deletion.cleanup === "complete") {
      fileCount += deletion.fileCount + deletion.artifactCount + deletion.workspaceFileCount;
    }
    await audit.record("conversation.deleted", {
      subject: conversation.id,
      payload: { requestedBy: "workspace_deletion", ...deletion }
    });
  }

  const result = {
    collaborationWorkspaceId,
    conversationCount,
    fileCount,
    memberCount: inDeletion.memberships.length
  };
  // Usage events are kept for the accounting of the instance and no longer name the workspace.
  await clearUsageAttribution(options, { collaborationWorkspaceId });
  // The workspace's Workflows go by their own delete, which the store requires (WS-OWN-1b).
  await retireWorkspaceAssets(options, {
    collaborationWorkspaceId,
    actor: input.actor,
    correlationId: input.correlationId
  });
  // The rows of the workspace's projects go with its assets; their bytes go first (PRJ-2).
  await deleteWorkspaceProjectObjects(options, collaborationWorkspaceId);
  return transaction(async (stores) => {
    // The store refuses while data of a deleted Conversation is still being removed.
    await stores.workspaces.deleteWorkspace(scope);
    await stores.audit
      .recorder({
        clientInstanceId: options.clientInstanceId,
        recordedActor: input.actor,
        correlationId: input.correlationId
      })
      .record("collaboration_workspace.deleted", {
        subject: collaborationWorkspaceId,
        // The counts are those of the pass that finished the deletion.
        payload: {
          conversationCount: result.conversationCount,
          fileCount: result.fileCount,
          memberCount: result.memberCount
        }
      });
    await stores.jobs.withdraw(deleteWorkspaceJob, {
      clientInstanceId: options.clientInstanceId,
      dedupeKey: deletionDedupeKey(deleteWorkspaceJob, collaborationWorkspaceId)
    });
    return result;
  });
}

/**
 * Records that the job of a workspace deletion used up its attempts. The workspace stays
 * closed. Runs in the transaction that marks the job dead.
 */
export async function recordWorkspaceDeletionStalled(
  stores: PlatformStores,
  options: Pick<ChatServerOptions, "clientInstanceId">,
  input: { collaborationWorkspaceId: CollaborationWorkspaceId; correlationId: string }
): Promise<void> {
  await stores.audit
    .recorder({ clientInstanceId: options.clientInstanceId, correlationId: input.correlationId })
    .record("collaboration_workspace.deletion_stalled", {
      status: "failed",
      subject: input.collaborationWorkspaceId,
      payload: {
        pendingCleanupCount: await countPendingCleanup(stores, options, {
          collaborationWorkspaceId: input.collaborationWorkspaceId
        })
      }
    });
}
