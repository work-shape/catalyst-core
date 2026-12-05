import type { PlatformContext } from "@work-shape/catalyst-api-client";
import { useEffect, useMemo } from "react";
import {
  usePlatformContextQuery,
  type useWorkspaceConfigQuery
} from "../../shared/api/workspace-queries";
import { resolveBuildRights } from "../../shared/build-rights";
import type { BuildingWorkspace } from "../../shared/collaboration-workspace/collaboration-workspace-model";
import { NO_APP_RIGHTS, resolveAppRights } from "../../studio/apps/app-model";
import {
  instanceTimeZoneOf,
  resolveWorkflowRights,
  workflowsAccess
} from "../../studio/workflows/workflow-model";
import type { WorkspaceView } from "./workspace-rail";

// The areas beside the chat: which of Apps, Projects and Workflows the instance has on, what
// the person may do in them in the open workspace, and the way out of an area that is closed.

const NO_CONTEXT_WORKSPACES: Pick<PlatformContext, "workspaces"> = { workspaces: [] };

/** The Shared Workspaces of the context the person is no member of; undefined until read. */
function buildingWorkspacesOf(
  context: Pick<PlatformContext, "workspaces"> | undefined
): BuildingWorkspace[] | undefined {
  return context?.workspaces.filter(
    (workspace) => workspace.kind === "shared" && !workspace.member
  );
}

/** The instance's areas, and the platform context that says where the person builds. */
export function useInstanceAreas({
  configQuery,
  collaborationWorkspacesAvailable,
  isAuthenticated,
  docked
}: {
  configQuery: ReturnType<typeof useWorkspaceConfigQuery>;
  collaborationWorkspacesAvailable: boolean;
  isAuthenticated: boolean;
  docked: boolean;
}) {
  // The modules are the instance's, so they are read from its own configuration: the
  // workspace's view of it is not there yet while the workspace's agents load.
  const modules = configQuery.data?.modules;
  const appsEnabled = collaborationWorkspacesAvailable && modules?.apps?.enabled === true;
  // Projects are on in every workspace once the instance's module is (PRJ-1).
  const projectsEnabled = collaborationWorkspacesAvailable && modules?.projects?.enabled === true;
  const platformContextQuery = usePlatformContextQuery({
    // Beside a page the dock says where what its agent creates will belong, by the kind's owners.
    enabled:
      isAuthenticated &&
      (appsEnabled ||
        (collaborationWorkspacesAvailable && (docked || modules?.workflows?.enabled === true)))
  });
  // Where the person builds without being a member: an App draft there opens. Known once the
  // instance's configuration said whether Apps are on, and where they are, once it said where.
  const buildingContext =
    configQuery.isError ||
    platformContextQuery.isError ||
    (configQuery.data !== undefined && !appsEnabled)
      ? NO_CONTEXT_WORKSPACES
      : platformContextQuery.data;
  const buildingWorkspaces = useMemo(
    () => buildingWorkspacesOf(buildingContext),
    [buildingContext]
  );
  return {
    modules,
    appsEnabled,
    projectsEnabled,
    platformContext: platformContextQuery.data,
    buildingWorkspaces
  };
}

/** What the person may do in the areas of the open workspace. */
export function useAreaRights({
  areas,
  collaborationWorkspacesAvailable,
  collaborationWorkspaceId,
  view,
  goToDefaultChat
}: {
  areas: ReturnType<typeof useInstanceAreas>;
  collaborationWorkspacesAvailable: boolean;
  collaborationWorkspaceId: string | undefined;
  view: WorkspaceView;
  goToDefaultChat: (
    collaborationWorkspaceId: string | undefined,
    options: { replace: boolean }
  ) => void;
}) {
  const { modules, appsEnabled, projectsEnabled, platformContext } = areas;
  const appRights = useMemo(
    () =>
      appsEnabled ? resolveAppRights(platformContext, collaborationWorkspaceId) : NO_APP_RIGHTS,
    [appsEnabled, platformContext, collaborationWorkspaceId]
  );
  // Where "Teilen…" of an App or a Workflow may lead: the workspaces the reader knows, as
  // Studio names them.
  const sharePlaces = useMemo(
    () => resolveBuildRights(undefined, platformContext).workspaces,
    [platformContext]
  );
  const workflowsOpen = workflowsAccess({
    modules,
    workspaces: collaborationWorkspacesAvailable,
    context: platformContext
  });
  const instanceTimeZone = instanceTimeZoneOf(platformContext);
  const workflowRights = useMemo(
    () =>
      resolveWorkflowRights(
        workflowsOpen === "open" ? platformContext : undefined,
        collaborationWorkspaceId
      ),
    [workflowsOpen, platformContext, collaborationWorkspaceId]
  );
  // With its module off, an address of the Apps or the Workflows area leads to the chat; so does
  // an address of the Workflows for a person who may read none.
  const areaClosed =
    (view === "apps" && modules !== undefined && !appsEnabled) ||
    (view === "projects" && modules !== undefined && !projectsEnabled) ||
    (view === "workflows" && workflowsOpen === "closed");
  useEffect(() => {
    if (areaClosed) {
      goToDefaultChat(collaborationWorkspaceId, { replace: true });
    }
  }, [collaborationWorkspaceId, areaClosed, goToDefaultChat]);
  return { appRights, sharePlaces, workflowsOpen, instanceTimeZone, workflowRights };
}
