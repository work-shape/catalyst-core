import { AppError, type AssetKindActions } from "@work-shape/catalyst-core";
import type { AssetWriteSurface } from "../asset-kinds/shared";
import type { requireActive, AssetTarget } from "./asset-target";

/** The surfaces an interactive write arrives through; a sync is asked by its own rules. */
export type EditingSurface = Exclude<AssetWriteSurface, "sync">;

/**
 * What an operation on one asset asks of its call, declared once with the operation. The
 * operation's check asks the right, before the policy and again before a held call executes.
 * As the call executes, the asset is resolved once, the editing switch is asked for a change,
 * and the asset is handed to the service, which does not ask the right again. A service that a
 * caller reaches without an operation's check, such as an App's publish of its Workflows, asks
 * the right itself.
 */
export interface AssetRule {
  /** The right of the asset's kind that the caller holds on the asset. */
  action: Exclude<keyof AssetKindActions, "approve" | "use">;
  /**
   * The call is a write that names the revision it was made against: every right of such a
   * write is asked, then the precondition (`verbs/revision-rights.ts`).
   */
  revision?: true;
  /** A caller without the right learns nothing, not even that there is something: a draft. */
  hidden?: true;
  /** A change through this surface: the instance's editing switch is asked, and the write recorded. */
  surface?: EditingSurface;
  /** The call works on the stored asset: a name of none is not found. */
  active?: true;
}

/**
 * The rule of each operation on one asset. An operation's check and its execution both read
 * it here, and so does a caller that reaches the same service from an agent's tool.
 */
export const ASSET_RULES = {
  checkName: { action: "write" },
  put: { action: "write", revision: true, surface: "put" },
  revert: { action: "write", revision: true, surface: "revert" },
  delete: { action: "delete", revision: true, surface: "delete" },
  discardDraft: { action: "write", revision: true, surface: "put", active: true },
  // A switch for the caller's own next test call: the draft does not change.
  runLiveOnce: { action: "write", revision: true, active: true },
  listLiveOnce: { action: "write", active: true },
  // The one draft an agent, or a skill from before SKILL-LIVE-1, holds beside its live revision.
  readHeldDraft: { action: "write", hidden: true, active: true },
  discardHeldDraft: { action: "write", hidden: true, surface: "put", active: true },
  // The editing switch of a publish is asked where its draft is read: a release's draft passes.
  publishDraft: { action: "publish", active: true },
  // Asks the write right too (`AgentDraftWorkflow.authorizeGiveTools`). The switch is asked
  // where the tools are written: a give that adds none writes nothing.
  giveTools: { action: "publish", active: true }
} as const satisfies Record<string, AssetRule>;

/** The target of a rule that needs the stored asset, with that asset as it is live. */
export interface StoredTarget extends AssetTarget {
  stored: ReturnType<typeof requireActive>;
}

/** The action the rule's right is checked as on the target's kind. */
export function ruleAction(target: Pick<AssetTarget, "kind">, rule: AssetRule): string {
  const { kind } = target;
  if (rule.action !== "publish") return kind.actions[rule.action];
  if (kind.actions.publish === undefined) {
    throw new AppError(
      "VALIDATION_FAILED",
      `A ${kind.kind} has no published revision: a write of it is live at once`,
      { reason: "no_draft" }
    );
  }
  return kind.actions.publish;
}
