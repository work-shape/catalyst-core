import {
  DATA_STORE_ACTIONS,
  decidesUnsealed,
  type AccessDecision,
  type ActorAccess,
  type ApprovalFurtherRight
} from "@work-shape/catalyst-core";

/**
 * The further rights read as their request's deciding right is. `data_store.publish` on a Data
 * Store published with an App (GOLIVE-1): a store an App binds lies in the App's workspace or
 * above it, so in a Personal Workspace it is the requester's own. Nothing else: a source a held
 * call hands data on from (`connection.write`) may lie in a third person's Personal Workspace,
 * whose owner alone confirms handing their data on (DS-13c), so it stays sealed.
 */
const FURTHER_RIGHTS_READ_AS_DECIDING: readonly string[] = [DATA_STORE_ACTIONS.publish];

/**
 * A further right of a request decided by `decidingPermission`. Where that right still decides
 * inside another person's Personal Workspace (`decidesUnsealed`, `*.approve`) and the further
 * right is one of `FURTHER_RIGHTS_READ_AS_DECIDING`, it is asked with `authorizeDeciding`: an
 * instance-wide allow counts there too, and a deny or a key's scopes still refuse. It decides
 * the request only: the held call runs as its caller and the preview reads with the viewer's
 * own rights. Any other further right is asked as every call asks it.
 */
export function furtherRightDecision(
  decidingPermission: string,
  { permission, resource }: ApprovalFurtherRight,
  access: Pick<ActorAccess, "authorize" | "authorizeDeciding">
): AccessDecision {
  return decidesUnsealed(decidingPermission) && FURTHER_RIGHTS_READ_AS_DECIDING.includes(permission)
    ? access.authorizeDeciding(permission, resource)
    : access.authorize(permission, resource);
}
