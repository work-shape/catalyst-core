import { PASSWORD_CHANGE_REQUIRED_REASON } from "@work-shape/catalyst-api-contract";
import {
  AppError,
  isAuthenticatedServicePrincipal,
  type AuthenticatedIdentity
} from "@work-shape/catalyst-core";

/** What a person who still has to change their password reaches: their record and the change. */
const OPEN_BEFORE_PASSWORD_CHANGE: ReadonlySet<string> = new Set(["me.get", "me.password.change"]);

/**
 * USER-PASSWORD-1. A person signed in with a password an admin created for them reaches their
 * own record and the password change, and nothing else, until they have set their own. It sits
 * on every request, like the two-factor gate, so a session that outlives the reset is held too.
 */
export function requireOwnPassword(operationId: string, identity: AuthenticatedIdentity): void {
  if (
    isAuthenticatedServicePrincipal(identity) ||
    identity.passwordChangeRequired !== true ||
    OPEN_BEFORE_PASSWORD_CHANGE.has(operationId)
  ) {
    return;
  }
  throw new AppError(
    "FORBIDDEN",
    "This password was created for you. Set your own before you continue.",
    { reason: PASSWORD_CHANGE_REQUIRED_REASON }
  );
}
