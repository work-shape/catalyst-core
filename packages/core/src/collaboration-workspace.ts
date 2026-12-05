import type {
  workspaceAccessRequestSchema,
  workspaceMemberCandidateSchema,
  workspaceMembershipSchema
} from "@work-shape/catalyst-api-contract";
import type { z } from "zod";
import type { Narrowed } from "./wire";
import {
  COLLABORATION_WORKSPACE_KINDS,
  WORKSPACE_ACCENT_COLORS,
  WORKSPACE_MEMBERSHIP_ROLES,
  WORKSPACE_VISIBILITIES
} from "@work-shape/catalyst-asset-schemas";
import type { ConversationVisibility } from "./conversation";
import { AppError } from "./errors";
import type {
  ClientInstanceId,
  CollaborationWorkspaceId,
  UserId,
  WorkspaceAccessRequestId
} from "./ids";
import { createPlatformId } from "./ids";
import type { ISODateString } from "./time";

export type CollaborationWorkspaceKind = (typeof COLLABORATION_WORKSPACE_KINDS)[number];
export type WorkspaceVisibility = (typeof WORKSPACE_VISIBILITIES)[number];
export type WorkspaceMembershipRole = (typeof WORKSPACE_MEMBERSHIP_ROLES)[number];

export { WORKSPACE_ACCENT_COLORS } from "@work-shape/catalyst-asset-schemas";

export type WorkspaceAccentColor = (typeof WORKSPACE_ACCENT_COLORS)[number];

export interface CollaborationWorkspace {
  id: CollaborationWorkspaceId;
  clientInstanceId: ClientInstanceId;
  kind: CollaborationWorkspaceKind;
  name: string;
  description: string | null;
  visibility: WorkspaceVisibility;
  defaultConversationVisibility: ConversationVisibility;
  emoji: string | null;
  accentColor: WorkspaceAccentColor | null;
  personalUserId: UserId | null;
  /**
   * The build limits of a Shared Workspace: the tools and the model bindings the agents it owns
   * may use. A list that is not set adds no limit to the instance's own; an empty one allows
   * nothing. An instance admin sets them (WS-BUILD-1).
   */
  allowedToolNames?: string[];
  allowedModelBindingIds?: string[];
  /**
   * The agent new chats start with in this Shared Workspace. Left out, the instance default is
   * the default here, and stays available here.
   */
  defaultAgentName?: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface WorkspaceInDeletion {
  workspace: CollaborationWorkspace;
  memberships: WorkspaceMembership[];
}

export type WorkspaceMembership = Narrowed<
  z.infer<typeof workspaceMembershipSchema>,
  {
    collaborationWorkspaceId: CollaborationWorkspaceId;
    clientInstanceId: ClientInstanceId;
    userId: UserId;
  }
>;

export type WorkspaceAccessRequest = Narrowed<
  z.infer<typeof workspaceAccessRequestSchema>,
  {
    id: WorkspaceAccessRequestId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    clientInstanceId: ClientInstanceId;
    userId: UserId;
  }
>;

export type WorkspaceMemberCandidate = Narrowed<
  z.infer<typeof workspaceMemberCandidateSchema>,
  { userId: UserId }
>;

export interface CollaborationWorkspaceWithRole extends CollaborationWorkspace {
  role: WorkspaceMembershipRole;
}

export interface CreateWorkspaceInput {
  clientInstanceId: ClientInstanceId;
  kind: CollaborationWorkspaceKind;
  name: string;
  description?: string | null;
  visibility?: WorkspaceVisibility;
  defaultConversationVisibility?: ConversationVisibility;
  emoji?: string | null;
  accentColor?: WorkspaceAccentColor | null;
  personalUserId?: UserId | null;
  creatorUserId: UserId;
}

export interface UpdateWorkspaceInput {
  clientInstanceId: ClientInstanceId;
  collaborationWorkspaceId: CollaborationWorkspaceId;
  name?: string;
  description?: string | null;
  visibility?: WorkspaceVisibility;
  defaultConversationVisibility?: ConversationVisibility;
  emoji?: string | null;
  accentColor?: WorkspaceAccentColor | null;
  /** A list left out is kept; `null` lifts the limit. */
  allowedToolNames?: string[] | null;
  allowedModelBindingIds?: string[] | null;
}

/**
 * A Shared Workspace whose deletion was requested is closed: no read of the store finds it or
 * a membership of it, and no write changes it. Only `getWorkspaceInDeletion` and
 * `deleteWorkspace` reach it, for the deletion itself.
 */
export interface CollaborationWorkspaceStore {
  createWorkspace(input: CreateWorkspaceInput): Promise<CollaborationWorkspace>;
  getWorkspace(
    clientInstanceId: ClientInstanceId,
    collaborationWorkspaceId: CollaborationWorkspaceId
  ): Promise<CollaborationWorkspace | undefined>;
  listWorkspacesForUser(input: {
    clientInstanceId: ClientInstanceId;
    userId: UserId;
  }): Promise<CollaborationWorkspaceWithRole[]>;
  listDiscoverableWorkspaces(input: {
    clientInstanceId: ClientInstanceId;
  }): Promise<CollaborationWorkspace[]>;
  /** Every Shared Workspace of the instance, regardless of membership or visibility. */
  listSharedWorkspaces(input: {
    clientInstanceId: ClientInstanceId;
  }): Promise<CollaborationWorkspace[]>;
  updateWorkspace(input: UpdateWorkspaceInput): Promise<CollaborationWorkspace>;
  /**
   * Marks the workspace as being deleted, which closes it from the commit on. Resolves false
   * when the mark was already set. Nothing removes the mark; the row goes with
   * `deleteWorkspace`.
   */
  markWorkspaceDeletionRequested(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
  }): Promise<boolean>;
  /**
   * Locks Shared Workspaces to the end of the transaction it is called in: the one named, or
   * all the user owns. Whatever can take the last active owner from a workspace (a role
   * change, a removal, a leave, the deletion of an account) decides under this lock, so two of
   * them at the same moment are judged one after the other.
   */
  lockWorkspacesForOwnerChange(
    input: { clientInstanceId: ClientInstanceId } & (
      { collaborationWorkspaceId: CollaborationWorkspaceId } | { ownedByUserId: UserId }
    )
  ): Promise<void>;
  /** The workspace whose deletion was requested, with its memberships, or undefined. */
  getWorkspaceInDeletion(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
  }): Promise<WorkspaceInDeletion | undefined>;
  deleteWorkspace(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
  }): Promise<CollaborationWorkspace>;
  ensurePersonalWorkspace(input: {
    clientInstanceId: ClientInstanceId;
    userId: UserId;
  }): Promise<CollaborationWorkspace>;
  addMembership(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    userId: UserId;
    role: WorkspaceMembershipRole;
  }): Promise<WorkspaceMembership>;
  updateMembershipRole(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    userId: UserId;
    role: WorkspaceMembershipRole;
  }): Promise<WorkspaceMembership>;
  removeMembership(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    userId: UserId;
  }): Promise<WorkspaceMembership>;
  /** Names of active owners/admins of a shared workspace; nothing else for a closed link. */
  listWorkspaceAdministratorNames(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
  }): Promise<string[]>;
  listMemberships(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
  }): Promise<WorkspaceMembership[]>;
  /**
   * The name and the number of members of each workspace named, in one read. A workspace that
   * is not there or is being deleted is left out.
   */
  countMembersOfWorkspaces(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceIds: readonly CollaborationWorkspaceId[];
  }): Promise<{ id: CollaborationWorkspaceId; name: string; members: number }[]>;
  searchMemberCandidates(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    query: string;
    limit: number;
  }): Promise<WorkspaceMemberCandidate[]>;
  getMembership(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    userId: UserId;
  }): Promise<WorkspaceMembership | undefined>;
  createAccessRequest(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    userId: UserId;
  }): Promise<WorkspaceAccessRequest>;
  deleteAccessRequest(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    userId: UserId;
  }): Promise<WorkspaceAccessRequest>;
  listAccessRequestsForWorkspace(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
  }): Promise<WorkspaceAccessRequest[]>;
  getAccessRequest(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    userId: UserId;
  }): Promise<WorkspaceAccessRequest | undefined>;
  deleteAccessRequestsForUser(input: {
    clientInstanceId: ClientInstanceId;
    userId: UserId;
  }): Promise<number>;
  removeMembershipsForUser(input: {
    clientInstanceId: ClientInstanceId;
    userId: UserId;
  }): Promise<number>;
  deletePersonalWorkspaceForUser(input: {
    clientInstanceId: ClientInstanceId;
    userId: UserId;
  }): Promise<CollaborationWorkspace>;
}

/**
 * The refusal of a workspace deletion while Conversations of the workspace still have data to
 * remove. Their rows lead to that data, so they stay until the retention job has removed it.
 */
export function pendingConversationCleanupError(
  workspaceKind: CollaborationWorkspace["kind"],
  pendingCleanupCount: number
): AppError {
  const subject = workspaceKind === "personal" ? "The account" : "This workspace";
  return new AppError(
    "CONFLICT",
    `${subject} cannot be deleted yet because data of its deleted conversations is still being removed. Try again later.`,
    { pendingCleanupCount }
  );
}

export function createCollaborationWorkspaceId(): CollaborationWorkspaceId {
  return createPlatformId<"CollaborationWorkspaceId">("cws");
}

export function createWorkspaceAccessRequestId(): WorkspaceAccessRequestId {
  return createPlatformId<"WorkspaceAccessRequestId">("war");
}

export function validateWorkspaceCreation(input: CreateWorkspaceInput): void {
  if (input.kind === "personal") {
    if (!input.personalUserId || input.personalUserId !== input.creatorUserId) {
      throw new AppError("VALIDATION_FAILED", "A Personal Workspace must belong to its creator");
    }
    if (input.visibility && input.visibility !== "private") {
      throw new AppError("VALIDATION_FAILED", "A Personal Workspace must be private");
    }
    if (input.defaultConversationVisibility === "private") {
      throw new AppError(
        "VALIDATION_FAILED",
        "A Personal Workspace cannot default to private conversations"
      );
    }
    return;
  }
  if (input.personalUserId) {
    throw new AppError("VALIDATION_FAILED", "A Shared Workspace cannot have a personal user");
  }
}
