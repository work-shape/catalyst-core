import type {
  AddUsageCostCorrectionRequest,
  UsageCostCorrection as UsageCostCorrectionOut
} from "@work-shape/catalyst-api-contract";
import {
  AppError,
  getSubjectUserId,
  isAuthenticatedServicePrincipal,
  isSuperadmin,
  type AuthenticatedIdentity,
  type CallAudit,
  type ClientInstanceId,
  type OperationAuthorization,
  type PlatformStores,
  type UsageCostCorrection
} from "@work-shape/catalyst-core";
import type { ModelUsageGovernance } from "@work-shape/catalyst-usage-governance";

// Usage cost corrections (ADR-0035, limits spec 3.3): a superadmin adds a signed amount to one
// UTC month's billable total, where the provider's bill differs from what the rate card
// settled per call, or voids one. Nothing else changes: no usage event, no counter, no limit.

export interface UsageCorrectionsDeps {
  clientInstanceId: ClientInstanceId;
  stores: Pick<PlatformStores, "usage">;
  usageGovernance: Pick<ModelUsageGovernance, "spendCurrency">;
  now?: () => Date;
}

/**
 * A superadmin in person: no service principal, whatever its rights. The rule is the role, not
 * a right, so no grant hands it on.
 */
export function authorizeUsageCorrection(
  operationId: string,
  actor: AuthenticatedIdentity
): OperationAuthorization {
  if (!isAuthenticatedServicePrincipal(actor) && isSuperadmin(actor)) return { allowed: true };
  return {
    allowed: false,
    action: operationId,
    reason: "no_grant",
    message: "Only a superadmin adds or voids a usage cost correction"
  };
}

/** Who acted, by id; `authorizeUsageCorrection` lets only a person through. */
function actorId(actor: AuthenticatedIdentity): string {
  return isAuthenticatedServicePrincipal(actor) ? actor.id : getSubjectUserId(actor);
}

/** A correction as the customer reads it: never who added or voided it. */
function correctionOut(correction: UsageCostCorrection): UsageCostCorrectionOut {
  return {
    id: correction.id,
    month: correction.month,
    amountMicros: correction.amountMicros,
    currency: correction.currency,
    reason: correction.reason,
    createdAt: correction.createdAt
  };
}

/**
 * Adds a correction in the Customer Rate Card's currency to the current UTC month or an
 * earlier one, and records it without its reason.
 */
export async function addUsageCorrection(
  deps: UsageCorrectionsDeps,
  input: AddUsageCostCorrectionRequest & { actor: AuthenticatedIdentity; audit: CallAudit }
): Promise<UsageCostCorrectionOut> {
  const currency = deps.usageGovernance.spendCurrency();
  if (currency === undefined) {
    throw new AppError(
      "VALIDATION_FAILED",
      "The instance has no Customer Rate Card, so it bills nothing to correct",
      { reason: "no_rate_card" }
    );
  }
  const now = deps.now?.() ?? new Date();
  const currentMonth = now.toISOString().slice(0, 7);
  if (input.month > currentMonth) {
    throw new AppError("VALIDATION_FAILED", "A correction is for this month or an earlier one", {
      reason: "future_month"
    });
  }
  const correction = await deps.stores.usage.addUsageCostCorrection({
    clientInstanceId: deps.clientInstanceId,
    month: input.month,
    amountMicros: input.amountMicros,
    currency,
    reason: input.reason.trim(),
    createdBy: actorId(input.actor)
  });
  await input.audit.record("governance.usage_cost_correction_added", {
    subject: deps.clientInstanceId,
    payload: {
      correctionId: correction.id,
      month: correction.month,
      amountMicros: correction.amountMicros,
      currency: correction.currency
    }
  });
  return correctionOut(correction);
}

/** Voids a correction once; voiding it again changes and records nothing. */
export async function voidUsageCorrection(
  deps: UsageCorrectionsDeps,
  input: { correctionId: string; actor: AuthenticatedIdentity; audit: CallAudit }
): Promise<UsageCostCorrectionOut> {
  const result = await deps.stores.usage.voidUsageCostCorrection({
    clientInstanceId: deps.clientInstanceId,
    id: input.correctionId,
    voidedBy: actorId(input.actor)
  });
  if (!result) {
    throw new AppError("NOT_FOUND", "There is no usage cost correction with this id", {
      reason: "correction_not_found"
    });
  }
  if (result.changed) {
    await input.audit.record("governance.usage_cost_correction_voided", {
      subject: deps.clientInstanceId,
      payload: { correctionId: result.correction.id, month: result.correction.month }
    });
  }
  return correctionOut(result.correction);
}
