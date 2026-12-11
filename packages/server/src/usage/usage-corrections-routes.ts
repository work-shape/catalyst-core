import { apiOperations } from "@work-shape/catalyst-api-contract";
import type { Route } from "../http/route";
import { requirePathParam } from "../routes/request-context";
import type { ChatServerOptions } from "../types";
import {
  addUsageCorrection,
  authorizeUsageCorrection,
  voidUsageCorrection,
  type UsageCorrectionsDeps
} from "./usage-corrections-service";

/**
 * Usage cost corrections (ADR-0035). Both are registered operations whose own check is the
 * superadmin role, so the screen and the API are refused alike and a refusal is an audited
 * Operation Run. They are read through `usage.get_summary`.
 */
export function registerUsageCorrectionRoutes(route: Route, options: ChatServerOptions): void {
  const deps: UsageCorrectionsDeps = {
    clientInstanceId: options.clientInstanceId,
    stores: options.stores,
    usageGovernance: options.usageGovernance
  };
  const add = apiOperations["usage.corrections.add"];
  const remove = apiOperations["usage.corrections.void"];

  route.operation(add, {
    // A correction is voided as easily as it was added.
    changeClass: "reversible",
    authorize: (_input, context) => authorizeUsageCorrection(add.id, context.actor),
    execute: (input, context) =>
      addUsageCorrection(deps, {
        month: input.month,
        amountMicros: input.amountMicros,
        reason: input.reason,
        actor: context.actor,
        audit: context.audit
      })
  });

  route.operation(remove, {
    // A voided correction is undone by adding the same amount again.
    changeClass: "reversible",
    authorize: (_input, context) => authorizeUsageCorrection(remove.id, context.actor),
    execute: (input, context) =>
      voidUsageCorrection(deps, {
        correctionId: requirePathParam(input.correctionId, "Missing correction id"),
        actor: context.actor,
        audit: context.audit
      })
  });
}
