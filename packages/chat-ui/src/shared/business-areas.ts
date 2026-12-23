import { createContext, useContext, useMemo } from "react";
import type {
  ApiUser,
  CollaborationWorkspaceWithRole,
  SafeConfig
} from "@work-shape/catalyst-api-client";
import {
  createAreaRegistry,
  type AreaRegistry,
  type BusinessArea
} from "@work-shape/catalyst-frame";
import { isEmbeddedSession } from "./embedded-session";
import type { WorkspaceRoute } from "./routes";

// The areas business modules bring into the shell (ADR-0036). The client is assembled with
// them; the instance's Module switches say which of them exist for this session.

const NO_AREAS = createAreaRegistry([]);

/**
 * The areas that are open in this session: those whose Module the instance has on. An embedded
 * session has none, and neither has one whose configuration has not arrived.
 */
export function openBusinessAreas(input: {
  areas: AreaRegistry | undefined;
  config: Pick<SafeConfig, "modules"> | undefined;
  user: Pick<ApiUser, "embedded"> | undefined;
  collaborationWorkspacesAvailable: boolean;
}): AreaRegistry {
  const { areas, config, user, collaborationWorkspacesAvailable } = input;
  if (!areas || !config || !collaborationWorkspacesAvailable || isEmbeddedSession(user)) {
    return NO_AREAS;
  }
  const open = areas.areas.filter((area) => config.modules[area.module]?.enabled === true);
  return open.length === 0 ? NO_AREAS : createAreaRegistry(open);
}

export function useOpenBusinessAreasOf(
  input: Parameters<typeof openBusinessAreas>[0]
): AreaRegistry {
  const { areas, config, user, collaborationWorkspacesAvailable } = input;
  return useMemo(
    () => openBusinessAreas({ areas, config, user, collaborationWorkspacesAvailable }),
    [areas, collaborationWorkspacesAvailable, config, user]
  );
}

const NO_RIGHTS: readonly string[] = [];

/**
 * The rights of an area's Module the person holds in a workspace; undefined where the area is
 * not theirs to open there. An API from before the rights says nothing of them, so the area is
 * offered and the server decides, as it does in any case.
 */
export function areaRightsIn(
  area: Pick<BusinessArea, "module">,
  workspace: Pick<CollaborationWorkspaceWithRole, "moduleRights">
): readonly string[] | undefined {
  return workspace.moduleRights ? workspace.moduleRights[area.module] : NO_RIGHTS;
}

/** A page of an area that is not open does not exist: its address is one nobody knows. */
export function routeWithOpenAreas(route: WorkspaceRoute, open: AreaRegistry): WorkspaceRoute {
  return route.kind === "business-page" && open.area(route.area) === undefined
    ? { kind: "not-found" }
    : route;
}

const OpenBusinessAreasContext = createContext<AreaRegistry>(NO_AREAS);

export const OpenBusinessAreasProvider = OpenBusinessAreasContext.Provider;

/** The open areas, for what reads an address below the shell, such as a link in a reply. */
export function useOpenBusinessAreas(): AreaRegistry {
  return useContext(OpenBusinessAreasContext);
}
