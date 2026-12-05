import { useContext, useMemo } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useOptionalInstance } from "../../shared/api/instance";
import { useAssetShare, type AssetShare } from "../build-area/asset-share";
import { createAssetShareSource } from "../build-area/asset-share-model";
import { WORKFLOW_ASSET_KIND } from "@work-shape/catalyst-core";
import type { WorkflowView } from "./workflow-views";
import { workflowRightsOn } from "./workflow-model";
import { useWorkflowsHost } from "./workflows-host";
import type { OpenRoute } from "./workflows-frame";
import { rememberWorkflowOwner } from "./instance-source";

/**
 * "Teilen…" of a Workflow (SHARE-1), for whoever may change it: to a team the reader belongs to
 * from their own, or to Alle. Once it moved to a team, the page opens it there.
 */
export function useWorkflowShare({
  workspaceId,
  workflowId,
  workflow,
  onOpenRoute
}: {
  workspaceId: string;
  workflowId: string;
  workflow: Pick<WorkflowView, "name" | "allowed" | "ownerWorkspaceId"> | undefined;
  onOpenRoute: OpenRoute;
}): AssetShare {
  const host = useWorkflowsHost();
  // Outside a signed-in shell, as over samples, nothing moves: there is no "Teilen…".
  const { client, keys } = useOptionalInstance();
  const queryClient = useContext(QueryClientContext);
  const source = useMemo(
    () =>
      client &&
      queryClient &&
      // Refresh after onMoved has replaced the source's cached owner.
      createAssetShareSource(client, () => undefined),
    [client, queryClient]
  );
  return useAssetShare({
    source,
    subject:
      workflow === undefined
        ? undefined
        : {
            kind: WORKFLOW_ASSET_KIND,
            name: workflowId,
            title: workflow.name,
            owner:
              workflow.ownerWorkspaceId === undefined
                ? { kind: "instance" }
                : { kind: "workspace", workspaceId: workflow.ownerWorkspaceId }
          },
    canShare: host !== undefined && workflowRightsOn(host.rights, workflow).write,
    workspaces: host?.places ?? [],
    onMoved: (owner) => {
      if (client && queryClient) {
        rememberWorkflowOwner(
          client,
          workflowId,
          owner.kind === "workspace" ? owner.workspaceId : undefined
        );
        queryClient.invalidateQueries({ queryKey: keys.assets() }).catch(() => undefined);
      }
      if (owner.kind === "workspace" && owner.workspaceId !== workspaceId) {
        onOpenRoute({
          kind: "workflow",
          collaborationWorkspaceId: owner.workspaceId,
          workflow: workflowId
        });
      }
    }
  });
}
