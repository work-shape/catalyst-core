import { defineModule } from "@work-shape/catalyst-core";

/**
 * Execution profiles of agent workspaces (agent-workspace.md, Execution profiles): an instance
 * admin adds profiles beside the release's `standard`, with their own limits and the hosts a box
 * reaches through its egress proxy. Off by default. Off, no profile is listed, written or
 * removed, and every agent step's box runs in `standard`.
 */
export const agentWorkspacesModule = defineModule({
  name: "agentWorkspaces",
  requires: ["workflows"],
  operations: [
    "execution_profiles.list",
    "execution_profiles.get",
    "execution_profiles.put",
    "execution_profiles.delete"
  ]
});
