import {
  POLICY_VALUES,
  resolvePolicy,
  type PolicyValue,
  type PolicyTarget
} from "@work-shape/catalyst-core";
import type { AssetWorkflowOptions } from "../types";

type AssetAddress = { kind: string; name?: string; workspaceId?: string };

export const stricterOf = (left: PolicyValue | undefined, right: PolicyValue): PolicyValue =>
  left === undefined || POLICY_VALUES.indexOf(right) > POLICY_VALUES.indexOf(left) ? right : left;

/** Policy of the operations projected by the Build Agent, with the live-write floor. */
export function createPlatformAssetPolicy(
  options: AssetWorkflowOptions,
  workflow: {
    policyTargets(address: AssetAddress): PolicyTarget[];
  }
) {
  /**
   * The strictest value an administrator set on any of `operations` for the asset at
   * `address`, read as the value that was set: a tool's own mode stands where no setting names
   * the operation, since a draft save needs no confirmation by default. For `byOwner` only
   * what is narrowed to the workspace of `address` counts.
   */
  async function centralFloor(
    operations: readonly string[],
    address: AssetAddress,
    byOwner: readonly string[] = []
  ): Promise<PolicyValue | undefined> {
    const policy = options.operationCalls?.deps.policy;
    if (!policy) return undefined;
    const centralSettings = await policy.centralSettings();
    const targets = workflow.policyTargets(address);
    let floor: PolicyValue | undefined;
    const narrowed = centralSettings.filter(
      ({ workspaceId }) => workspaceId !== undefined && workspaceId === address.workspaceId
    );
    for (const name of [...operations, ...byOwner]) {
      const asked = resolvePolicy({
        definition: { name, effect: "changing", defaultPolicy: "allow" },
        origin: { kind: "user" },
        instanceDefaults: policy.instanceDefaults,
        centralSettings: byOwner.includes(name) ? narrowed : centralSettings,
        targets,
        callerCanConfirm: true,
        canPause: true
      });
      if (asked.source === "central_setting") floor = stricterOf(floor, asked.value);
    }
    return floor;
  }

  return {
    centralFloor,
    async putFloor(
      target: AssetAddress,
      hasExpectedRevision: boolean
    ): Promise<PolicyValue | undefined> {
      const central = await centralFloor(["assets.put"], target);
      const kind = options.configAssets.kinds.get(target.kind);
      // Creating an agent or skill is live at once, so no central allow or personal Always allow
      // can lower its confirmation floor. A save with an expected revision writes an existing
      // agent's shared draft, and put() refuses it for every other kind without a draft.
      const writesLive = kind?.lifecycle !== "draft_published" && !hasExpectedRevision;
      return writesLive ? stricterOf(central, "confirm") : central;
    }
  };
}
