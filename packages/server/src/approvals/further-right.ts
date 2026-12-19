import {
  decidesUnsealed,
  type AccessDecision,
  type ActorAccess,
  type ApprovalFurtherRight
} from "@work-shape/catalyst-core";

/**
 * A further right of a request decided by `decidingPermission`, read as that right is: where it
 * still decides inside another person's Personal Workspace (`decidesUnsealed`, `*.approve`), the
 * further right is asked with `authorizeDeciding`, so an instance-wide allow counts there too
 * and a deny still refuses. It decides the request only: the held call runs as its caller and
 * the preview reads with the viewer's own rights. Any other request asks it as every call does.
 */
export function furtherRightDecision(
  decidingPermission: string,
  { permission, resource }: ApprovalFurtherRight,
  access: Pick<ActorAccess, "authorize" | "authorizeDeciding">
): AccessDecision {
  return decidesUnsealed(decidingPermission)
    ? access.authorizeDeciding(permission, resource)
    : access.authorize(permission, resource);
}
