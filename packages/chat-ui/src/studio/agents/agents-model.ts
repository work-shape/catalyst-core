import type { CollaborationWorkspaceAgents, SafeConfig } from "@work-shape/catalyst-api-client";
import type { CheckName } from "../../shared/api/asset-writes";
import type { BuildAssetStart } from "../build-area/build-asset-kind";
import { requestBuildStart } from "../build-area/build-create-request";
import { AGENTS_BUILD_PATH, buildRouteOfLocation } from "../../shared/build-route";
import { showOwnerInStudio } from "../../shared/build-rights";
import type { WorkspaceRoute } from "../../shared/routes";

/** One agent as the instance answers it for the agent picker. */
export type OfferedAgent = SafeConfig["agents"][number];

/** What the dialog that starts an agent on the Agents page offers the viewer. */
export interface AgentCreation {
  /** The viewer may make a new agent available in every workspace. */
  mayChooseAll: boolean;
  /** Asks the instance whether a new agent could take the address, as it is typed. */
  checkName: CheckName;
  /**
   * The viewer creates agents in their own Personal Workspace alone: the new agent is made
   * there, for them only.
   */
  ownWorkspaceId?: string;
}

/** How the list of the open workspace's agents stands. */
export type AgentListStatus = "loading" | "failed" | "ready";

/**
 * The state of the workspace's own list. The page waits for it: until it arrives the
 * configuration still holds the agents of the whole instance, which are not all offered here.
 */
export function agentListStatus(list: { loaded: boolean; failed: boolean }): AgentListStatus {
  return list.loaded ? "ready" : list.failed ? "failed" : "loading";
}

/**
 * Whether the Agents row of the sidebar shows: the session has workspaces and the instance says
 * the row is there for the person in the open workspace, which it does with two agents or more
 * there or the right to write one. With one agent New chat starts it and the composer's picker
 * stays. Unknown counts as none until the workspace's list arrived. The page keeps its address.
 */
export function agentsRowShown(
  workspaces: boolean,
  list: Pick<CollaborationWorkspaceAgents, "visibleSections"> | undefined
): boolean {
  return workspaces && list?.visibleSections.includes("agents") === true;
}

/** The page of an agent in Studio. */
export function agentStudioRoute(agentName: string): WorkspaceRoute {
  return buildRouteOfLocation({ kindPath: AGENTS_BUILD_PATH, name: agentName });
}

/**
 * Opens the page of the new agent the dialog on the Agents page started. It is written there,
 * where every agent is.
 */
export function startNewAgent(
  showRoute: (route: WorkspaceRoute) => void,
  start: BuildAssetStart,
  ownWorkspaceId?: string
): void {
  // Studio writes a new asset to the owner it works in.
  if (ownWorkspaceId !== undefined) showOwnerInStudio(ownWorkspaceId);
  requestBuildStart(AGENTS_BUILD_PATH, start);
  showRoute(agentsStudioRoute());
}

/** The list of the agents in Studio. */
export function agentsStudioRoute(): WorkspaceRoute {
  return buildRouteOfLocation({ kindPath: AGENTS_BUILD_PATH });
}

/**
 * The agent a New button starts a conversation with: one that holds the platform's asset tools,
 * the chosen one where it does. Nothing where no agent here builds assets.
 */
export function buildingAgentNameFor(
  agents: readonly { name: string; buildsAssets?: boolean }[],
  activeAgentName: string | undefined
): string | undefined {
  const building = agents.filter((agent) => agent.buildsAssets === true);
  return (building.find((agent) => agent.name === activeAgentName) ?? building[0])?.name;
}

/**
 * The chat of an asset page in Build: it chooses the agent that builds assets and
 * starts a conversation about the asset with it. Nothing where no agent here builds assets (the
 * Build Agent's Module is off), so the entry is absent.
 */
export function editWithBuildingAgent(
  buildingAgentName: string | undefined,
  selectAgent: (name: string) => void,
  startAbout: (
    subject: { kind: string; name: string },
    workspaceId: string | undefined,
    options?: { fresh: boolean }
  ) => Promise<void>
):
  | ((
      subject: { kind: string; name: string },
      workspaceId: string | undefined,
      options?: { fresh: boolean }
    ) => Promise<void>)
  | undefined {
  if (buildingAgentName === undefined) {
    return undefined;
  }
  return (subject, workspaceId, options) => {
    selectAgent(buildingAgentName);
    return startAbout(subject, workspaceId, options);
  };
}
