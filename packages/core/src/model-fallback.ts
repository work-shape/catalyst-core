import type { storedModelFallbackSchema } from "@work-shape/catalyst-api-contract";
import type { z } from "zod";
import {
  MODEL_FALLBACK_REASONS,
  type ModelFallbackReason
} from "@work-shape/catalyst-asset-schemas";

export { MODEL_FALLBACK_REASONS, type ModelFallbackReason };

export function isModelFallbackReason(value: unknown): value is ModelFallbackReason {
  return MODEL_FALLBACK_REASONS.some((reason) => reason === value);
}

/** A model binding as the line under an answer names it. */
export type StoredModelFallbackBinding = StoredModelFallback["from"];

/** The run that wrote the answer switched from `from` to its fallback `to`, which answered. */
export type StoredModelFallback = z.infer<typeof storedModelFallbackSchema>;
