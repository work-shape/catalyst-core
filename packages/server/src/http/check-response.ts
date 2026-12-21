import type { Operation } from "@work-shape/catalyst-api-contract";
import { AppError } from "@work-shape/catalyst-core";
import type { z } from "zod";
import type { ResolvedChatServerOptions } from "../types";

/**
 * A response outside its contract is always logged. Ordinary routes refuse it only in
 * development, so one bad stored value cannot break a whole list in production. Module
 * routes always return only the fields accepted by their schema.
 */
export function checkResponse(
  options: Pick<ResolvedChatServerOptions, "config" | "logger">,
  operation: Operation,
  schema: z.ZodType,
  result: unknown,
  mode: "default" | "strict" = "default"
): unknown {
  const validated = schema.safeParse(result);
  if (validated.success) {
    return validated.data;
  }
  // Paths and codes only: the values are the payload the schema refused.
  options.logger.error(
    {
      operationId: operation.id,
      issues: validated.error.issues.map((issue) => ({
        path: issue.path.join("."),
        code: issue.code
      }))
    },
    "Operation response does not match its schema"
  );
  if (mode === "strict" || options.config.clientInstance.environment === "development") {
    throw new AppError("INTERNAL", `Operation '${operation.id}' returned an invalid response`);
  }
  return result;
}
