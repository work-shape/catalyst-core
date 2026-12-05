import type { guardrailAnswerRefSchema } from "@work-shape/catalyst-api-contract";
import type { AssetScope } from "./asset-kinds";
import type { Narrowed } from "./wire";
import type { z } from "zod";

/**
 * Where a guardrail comes from. `release`: the operator's floor, from release config, written
 * by the release seed and read-only in the product. `asset`: written as an asset and made live
 * by a publish; it adds checks to the floor and never removes one.
 */
export const GUARDRAIL_ORIGINS = ["release", "asset"] as const;
export type GuardrailOrigin = (typeof GUARDRAIL_ORIGINS)[number];

/**
 * What a person is shown of one guardrail's answer where they act (GR-3): which guardrail, its
 * outcome and reason, and where it belongs. Who can change it is read when it is shown, from
 * Rules in force, so it is never stored with the answer. Never the checked content.
 */
export type GuardrailAnswerRef = Narrowed<
  z.infer<typeof guardrailAnswerRefSchema>,
  {
    /** The guardrail's owner, for an `asset` answer. */
    scope?: AssetScope;
  }
>;
