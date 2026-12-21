import { useState } from "react";
import { Play, Send, Undo2 } from "lucide-react";
import {
  Button,
  DropdownMenuItem,
  PageHeader,
  PageLead,
  TabsLink,
  TabsNav
} from "@work-shape/catalyst-ui";
import type { WorkflowStepView } from "@work-shape/catalyst-workflow-ui/internal";
import { AssetStatus } from "../asset-head";
import { CopyIdItem } from "../copy-id-item";
import { useTranslation } from "../../shared/i18n";
import { workflowWhen } from "./schedule-words";
import type { WorkflowDraftBarState, WorkflowEdit } from "./workflow-draft";
import type { WorkflowView } from "./workflow-views";
import { workflowRightsOn } from "./workflow-model";
import { WorkflowRemoveDialog, WorkflowRemoveItem } from "./workflow-remove";
import { useWorkflowShare } from "./workflow-share";
import { useWorkflowsHost } from "./workflows-host";
import { BackLink, TitlePlaceholder, routeLink, type OpenRoute } from "./workflows-frame";

/**
 * The head of a Workflow, on its canvas, the list of its runs and its Settings: the way back,
 * the name, "Start now", "Copy ID" for whoever may change it, "Delete" for whoever may delete
 * it, with the question that names what the delete ends, and the
 * tabs Workflow, Runs and Settings. The tabs are addresses. Without runs on the instance, or
 * for a reader who may not read them, there is no Runs tab. Under them stands what the Workflow
 * does and, in words, when it runs. Whom its runs act as is read in its Settings.
 */
export function WorkflowHead({
  workspaceId,
  workflowId,
  workflow,
  liveSteps,
  tab,
  runsShown,
  canStart,
  startOff = false,
  edit,
  draft,
  onStart,
  onOpenRoute
}: {
  workspaceId: string;
  workflowId: string;
  /** The Workflow, once its record arrived. */
  workflow:
    | Pick<
        WorkflowView,
        "name" | "description" | "steps" | "draft" | "allowed" | "ownerWorkspaceId"
      >
    | undefined;
  /**
   * The steps of the published revision, where the Workflow shown is a draft that differs from
   * it and that revision was read: when it runs is said of what is live.
   */
  liveSteps?: readonly WorkflowStepView[] | undefined;
  tab: "workflow" | "runs" | "settings";
  /** The instance runs Workflows and the reader may read this one's runs: its tab stands. */
  runsShown: boolean;
  canStart: boolean;
  /** The reader may start the Workflow and the instance accepts no start of it now. */
  startOff?: boolean;
  /** The conversation in which the agent changes the Workflow, for a reader who may write it:
   * the page head's "Chat" starts it, and "Copy ID" stands only for such a reader. */
  edit?: Pick<WorkflowEdit, "busy" | "start">;
  /**
   * The draft the page shows, where it differs from live: the head's state says so, Publish is
   * its one primary button and Discard stands in its "…" menu.
   */
  draft?: Pick<WorkflowDraftBarState, "state" | "liveVersion" | "onPublish" | "onDiscard">;
  onStart(): void;
  onOpenRoute: OpenRoute;
}) {
  const translation = useTranslation();
  const { t } = translation;
  const host = useWorkflowsHost();
  const [removing, setRemoving] = useState(false);
  const mayDelete =
    workflow !== undefined && host !== undefined && workflowRightsOn(host.rights, workflow).delete;
  const share = useWorkflowShare({ workspaceId, workflowId, workflow, onOpenRoute });
  const address = { collaborationWorkspaceId: workspaceId, workflow: workflowId };
  const publishing = draft?.onPublish !== undefined;
  const does = workflow?.description ?? "";
  // When it runs is said of the published revision: that is the one that runs. A reader shown
  // a draft that differs is told the published schedule, and of a Workflow never published
  // what it will do once it is.
  const stored = workflow?.draft;
  const liveRevision =
    stored?.publishedRevision !== undefined && stored.publishedRevision !== stored.revision
      ? stored.publishedRevision
      : undefined;
  const running =
    workflow === undefined ? undefined : liveRevision === undefined ? workflow.steps : liveSteps;
  const drafted =
    running === undefined
      ? undefined
      : workflowWhen({ steps: running }, translation, host?.instanceTimeZone);
  const when =
    drafted !== undefined && stored !== undefined && stored.publishedRevision === undefined
      ? t("workflows.when.oncePublished", { when: drafted })
      : drafted;
  const whenClass =
    does === ""
      ? "shrink-0 px-(--layout-gutter) pt-3 pb-3 text-body text-muted-foreground"
      : "shrink-0 px-(--layout-gutter) pt-1 pb-3 text-body text-foreground";
  return (
    <>
      {/* Where a control floats beside the head, the head starts at the top edge. */}
      <div
        aria-hidden="true"
        className="h-[var(--layout-page-head-inset,var(--layout-page-inset))] shrink-0"
      />
      <PageHeader
        variant="detail"
        className="shrink-0 border-b-0"
        back={
          <BackLink
            route={{ kind: "workflows", collaborationWorkspaceId: workspaceId }}
            label={t("workflows.backToList")}
            onOpenRoute={onOpenRoute}
          >
            {t("workflows.title")}
          </BackLink>
        }
        // Until the record arrived a placeholder stands for the name: the way back already
        // names the area, and the Workflow's id is never shown.
        title={workflow?.name ?? <TitlePlaceholder>{t("workflows.title")}</TitlePlaceholder>}
        // One state after the name: "Draft · not live" while the draft differs from live.
        // Members read versions of what was published, never a draft's revision.
        status={
          draft === undefined ? undefined : (
            <AssetStatus
              published={draft.state === "ahead"}
              draft={{ live: draft.state === "ahead" ? draft.liveVersion?.number : null }}
            />
          )
        }
        // Publish is the one primary button while the draft differs; "Start now" then stands
        // beside it.
        secondaryActions={
          publishing && (canStart || startOff)
            ? [
                {
                  label: t("workflows.startNow"),
                  icon: <Play aria-hidden="true" />,
                  disabled: startOff,
                  onSelect: onStart
                }
              ]
            : undefined
        }
        primaryAction={
          publishing ? (
            <Button data-workflow-publish="" onClick={draft?.onPublish}>
              <Send aria-hidden="true" />
              {t("workflows.draft.publish")}
            </Button>
          ) : canStart || startOff ? (
            <Button disabled={startOff} onClick={onStart}>
              <Play aria-hidden="true" />
              {t("workflows.startNow")}
            </Button>
          ) : undefined
        }
        menu={
          edit === undefined &&
          !mayDelete &&
          share.item === undefined &&
          draft?.onDiscard === undefined ? undefined : (
            <>
              {draft?.onDiscard === undefined ? null : (
                <DropdownMenuItem
                  icon={<Undo2 aria-hidden="true" />}
                  data-workflow-discard=""
                  onSelect={draft.onDiscard}
                >
                  {t("workflows.draft.discard")}
                </DropdownMenuItem>
              )}
              {share.item}
              {edit === undefined ? null : <CopyIdItem id={workflowId} />}
              {mayDelete ? (
                <WorkflowRemoveItem
                  separated={edit !== undefined || share.item !== undefined}
                  onSelect={() => setRemoving(true)}
                />
              ) : null}
            </>
          )
        }
      />
      {share.dialog}
      {removing && workflow !== undefined ? (
        <WorkflowRemoveDialog
          workflow={workflowId}
          name={workflow.name}
          onClose={() => setRemoving(false)}
          onRemoved={() => {
            setRemoving(false);
            onOpenRoute({ kind: "workflows", collaborationWorkspaceId: workspaceId });
          }}
        />
      ) : null}
      <TabsNav label={t("workflows.tabs")} className="shrink-0 px-(--layout-gutter)">
        <TabsLink selected={tab === "workflow"} asChild>
          <a {...routeLink({ kind: "workflow", ...address }, onOpenRoute)}>
            {t("workflows.tabWorkflow")}
          </a>
        </TabsLink>
        {runsShown ? (
          <TabsLink selected={tab === "runs"} asChild>
            <a {...routeLink({ kind: "workflow-runs", ...address }, onOpenRoute)}>
              {t("workflows.sectionRuns")}
            </a>
          </TabsLink>
        ) : null}
        <TabsLink selected={tab === "settings"} asChild>
          <a {...routeLink({ kind: "workflow-settings", ...address }, onOpenRoute)}>
            {t("workflows.tabSettings")}
          </a>
        </TabsLink>
      </TabsNav>
      {/* What the Workflow does, then when it runs. Without a description the second leads. */}
      {does === "" ? null : (
        <PageLead className={when === undefined ? "shrink-0 pb-3" : "shrink-0"}>{does}</PageLead>
      )}
      {when === undefined ? null : (
        <p data-workflow-when="" className={whenClass}>
          {when}
        </p>
      )}
    </>
  );
}
