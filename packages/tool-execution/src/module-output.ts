import {
  AppError,
  unknownToJsonValue,
  type OperationDefinition,
  type OperationRunId
} from "@work-shape/catalyst-core";
import { z } from "zod";

/** A write returned, but its answer cannot be trusted. Never expose the invalid output. */
export class UnverifiedModuleWrite extends AppError {
  static readonly reason = "invalid_module_output";

  constructor(runId: OperationRunId) {
    super(
      "OPERATION_IN_PROGRESS",
      "The function ran but its result could not be verified. Check what changed before trying again.",
      { operationRunId: runId, interrupted: true }
    );
  }
}

/** Validate both immediate answers and results supplied by an asynchronous worker. */
export async function moduleOutput(
  definition: OperationDefinition,
  output: unknown,
  runId: OperationRunId
) {
  try {
    const parsed = await definition.outputSchema.parseAsync(output);
    return z.json().parse(unknownToJsonValue(parsed));
  } catch {
    if (definition.effect === "changing") throw new UnverifiedModuleWrite(runId);
    throw new AppError("INTERNAL", "Invalid module operation output");
  }
}
