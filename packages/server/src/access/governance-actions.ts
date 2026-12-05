import type {
  AuditEventName,
  AuthenticatedIdentity,
  RuntimeCallContext
} from "@work-shape/catalyst-core";
import type { ChatServerOptions } from "../types";

/**
 * Records that a caller was let through to a governance action. The right itself is checked
 * before this runs: by the operation's `requires`, or by the workflow where it depends on the
 * loaded resource.
 */
export async function recordGovernanceAccess(input: {
  options: Pick<ChatServerOptions, "auditRecorder">;
  user: AuthenticatedIdentity;
  context: Pick<RuntimeCallContext, "correlationId">;
  auditType: AuditEventName;
}): Promise<void> {
  await input.options.auditRecorder
    .bind({ actor: input.user, correlationId: input.context.correlationId })
    .record(input.auditType);
}
