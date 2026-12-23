import {
  asUserId,
  authenticatedUserFromRecord,
  type ActorAccess,
  type ApprovalFurtherRight,
  type ApprovalRequest,
  type ApprovalRequestHandler,
  type AuthenticatedUser,
  type AccessResource
} from "@work-shape/catalyst-core";
import { OPERATION_CALL_APPROVAL_KIND } from "@work-shape/catalyst-tool-execution";
import { alsoDecidedByOf, mayDecideRequest, resourceOfRequest } from "./approval-request-service";
import type { ChatServerOptions } from "../types";

// Help text names a few alternatives, never the whole user directory.
const APPROVER_NAMES_MAX = 3;
// Bound live permission resolutions on opening one item; unnamed alternatives remain possible.
const APPROVER_CANDIDATES_MAX = 20;
// Bound membership reads for this optional hint; other visible approvers may remain unnamed.
const APPROVER_WORKSPACES_MAX = 20;

/** Only co-members the requester can see are considered; every named person's right is current. */
export async function visibleApproverNames(
  options: Pick<ChatServerOptions, "authorizer" | "clientInstanceId" | "stores">,
  user: AuthenticatedUser,
  handler: ApprovalRequestHandler,
  request: ApprovalRequest
): Promise<string[]> {
  if (handler.mayDecide)
    return visibleApproverNamesFor(options, user, (access) =>
      mayDecideRequest(handler, request, access)
    );
  return visibleApproverNamesFor(
    options,
    user,
    decidedWith(
      { permission: handler.requiredPermission, resource: resourceOfRequest(handler, request) },
      alsoDecidedByOf(handler, request)
    )
  );
}

/**
 * The people who may decide the request a held call files, named before it exists: the right
 * and the resource of the `operation_call` kind, as its decision checks them, or `also`, the
 * narrower right the request will name in its place (`skill.approve` on the skill a held save
 * changes). That kind's request names no resource, so a grant scoped to the asset's workspace
 * of its own right decides nothing and names nobody.
 */
export async function heldCallApproverNames(
  options: Pick<ChatServerOptions, "authorizer" | "clientInstanceId" | "stores" | "operationCalls">,
  user: AuthenticatedUser,
  also?: ApprovalFurtherRight
): Promise<string[]> {
  const handler = options.operationCalls?.approvalRequestHandlers.get(OPERATION_CALL_APPROVAL_KIND);
  if (!handler || handler.resourceOf) return [];
  return visibleApproverNamesFor(
    options,
    user,
    decidedWith(
      { permission: handler.requiredPermission },
      handler.alsoDecidedBy ? also : undefined
    )
  );
}

/** Holds a right on a resource, or the narrower right that decides in its place. */
function decidedWith(
  right: { permission: string; resource?: AccessResource },
  also?: ApprovalFurtherRight
) {
  return (access: ActorAccess): boolean =>
    access.authorize(right.permission, right.resource).allowed ||
    (also !== undefined && access.authorize(also.permission, also.resource).allowed);
}

/** The people `decides` admits, before or after a request exists. */
async function visibleApproverNamesFor(
  options: Pick<ChatServerOptions, "authorizer" | "clientInstanceId" | "stores">,
  user: AuthenticatedUser,
  decides: (access: ActorAccess) => boolean
): Promise<string[]> {
  if (!options.authorizer) return [];
  const clientInstanceId = options.clientInstanceId;
  const workspaces = await options.stores.workspaces.listWorkspacesForUser({
    clientInstanceId,
    userId: asUserId(user.id)
  });
  const candidates = new Set<string>();
  for (const workspace of workspaces
    .filter((workspace) => workspace.kind === "shared")
    .slice(0, APPROVER_WORKSPACES_MAX)) {
    const members = await options.stores.workspaces.listMemberships({
      clientInstanceId,
      collaborationWorkspaceId: workspace.id
    });
    // Workspace managers are the most useful first people to ask, but need the approval right too.
    members.sort((a, b) => Number(a.role === "member") - Number(b.role === "member"));
    for (const member of members) {
      if (member.userId !== user.id) candidates.add(member.userId);
      if (candidates.size >= APPROVER_CANDIDATES_MAX) break;
    }
    if (candidates.size >= APPROVER_CANDIDATES_MAX) break;
  }
  const names: string[] = [];
  for (const id of candidates) {
    const record = await options.stores.users.getUser({ clientInstanceId, userId: asUserId(id) });
    // An account without a person's name is left unnamed; an e-mail is never help text.
    if (
      !record ||
      record.status !== "active" ||
      !record.displayLabel.trim() ||
      record.displayLabel.includes("@")
    )
      continue;
    const actor = authenticatedUserFromRecord({
      user: record,
      identity: { authSource: "approval-help", externalUserId: record.id }
    });
    const access = await options.authorizer.forActor(actor);
    if (decides(access)) {
      if (!names.includes(record.displayLabel)) names.push(record.displayLabel);
      if (names.length === APPROVER_NAMES_MAX) break;
    }
  }
  return names;
}
