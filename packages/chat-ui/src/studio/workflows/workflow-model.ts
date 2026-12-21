import type { PlatformContext } from "@work-shape/catalyst-api-client";
import { WORKFLOW_ACTIONS, WORKFLOW_ASSET_KIND } from "@work-shape/catalyst-core";
import {
  assetRightsBy,
  assetRightsOn,
  NO_ASSET_RIGHTS,
  resolveBuildRights,
  type AssetRights
} from "../../shared/build-rights";
import { actionLabel, knownActionLabel } from "../../admin/access/right-words";
import { canManageServicePrincipals } from "../../shared/governance";
import type { TranslationContextValue } from "../../shared/i18n";
import { usageLimitSentence } from "../../shared/i18n/usage-limit-words";
import { draftIsAhead } from "../asset-lifecycle";
import { startFormUsable } from "./start-form";
import {
  failureHappened as happened,
  runFailed,
  type FailureNames,
  type InstanceTimeZone,
  type FailureFacts,
  type WorkflowRunView
} from "@work-shape/catalyst-workflow-ui/internal";
import type { WorkflowListItem, WorkflowView } from "./workflow-views";

/** The module whose switch turns the Workflows area on and off. */
const WORKFLOWS_MODULE = "workflows";

/** What the instance says the reader holds, as far as Workflows read it. */
type HeldActions = Pick<PlatformContext, "actions" | "assetActions">;

/**
 * What the reader may do with Workflows, as far as the browser can know it, by the owner of a
 * Workflow. One Workflow's own record or row decides for it where it says (`workflowRightsOn`);
 * these stand where it does not.
 */
export interface WorkflowRights {
  /**
   * On the instance's own Workflows, as the instance names its rights on them. Every Workflow
   * belongs to the instance today, and a new one is made there. `write` also cancels a run
   * someone else started.
   */
  instance: AssetRights;
  /**
   * The open workspace and the rights the instance names on that workspace's own Workflows: a
   * grant there, a membership's role or a right on the whole instance. A kind the instance keeps
   * on itself alone, as it keeps Workflows today, names none there.
   */
  workspace?: { id: string; rights: AssetRights };
  /** The reader administers technical accounts and may give a Workflow's account a right. */
  administersAccounts?: boolean;
}

/**
 * The reader's rights on Workflows, by owner. Whether one Workflow is theirs to start is not
 * among them: the list says it of each Workflow.
 */
export function resolveWorkflowRights(
  context: PlatformContext | undefined,
  workspaceId: string | undefined
): WorkflowRights {
  const onAll = context?.actions ?? [];
  // No session: its legacy keys name agents and skills, never Workflows.
  const build = resolveBuildRights(undefined, context);
  return {
    instance: assetRightsBy((verb) => onAll.includes(WORKFLOW_ACTIONS[verb])),
    ...(canManageServicePrincipals(context) ? { administersAccounts: true } : {}),
    ...(workspaceId === undefined
      ? {}
      : {
          workspace: {
            id: workspaceId,
            rights: assetRightsBy((verb) =>
              build.holdsInWorkspace(WORKFLOW_ASSET_KIND, verb, workspaceId)
            )
          }
        })
  };
}

/**
 * The reader's rights on one Workflow: what its record or its row says the reader may do to
 * it, with every grant and deny there is. Where it says nothing, and until it arrives, the
 * rights on its owner stand: the instance's, or the open workspace's for a Workflow that
 * workspace owns. A right in the open workspace is never lent to what another owner holds.
 */
export function workflowRightsOn(
  rights: WorkflowRights,
  workflow: Pick<WorkflowView, "allowed" | "ownerWorkspaceId"> | undefined
): AssetRights {
  const owner = workflow?.ownerWorkspaceId;
  const onOwner =
    owner === undefined
      ? rights.instance
      : owner === rights.workspace?.id
        ? rights.workspace.rights
        : NO_ASSET_RIGHTS;
  return assetRightsOn(onOwner, workflow);
}

/** The reader reads some Workflow: the area has something to show. */
function readsSomeWorkflow(context: HeldActions): boolean {
  return [...context.actions, ...context.assetActions].includes(WORKFLOW_ACTIONS.read);
}

/** Whether the area is there for the reader. `unknown` until the instance has said both. */
export type WorkflowsAccess = "open" | "closed" | "unknown";

/**
 * Decides every address of the area: the module is on, the session has a workspace to hold
 * Workflows, and the reader may read one or the instance names them the row, which it does
 * where `workflows.list` names them a Workflow or they may write one. With the module off or
 * without either the area is closed, and its addresses answer as unknown ones do.
 */
export function workflowsAccess(input: {
  /** The modules of the instance, once its configuration arrived. */
  modules: Readonly<Record<string, { enabled: boolean }>> | undefined;
  /** The session has workspaces. */
  workspaces: boolean;
  context: (HeldActions & Partial<Pick<PlatformContext, "visibleSections">>) | undefined;
}): WorkflowsAccess {
  if (input.modules === undefined) {
    return "unknown";
  }
  if (!input.workspaces || input.modules[WORKFLOWS_MODULE]?.enabled !== true) {
    return "closed";
  }
  if (input.context === undefined) {
    return "unknown";
  }
  return readsSomeWorkflow(input.context) ||
    input.context.visibleSections?.includes("workflows") === true
    ? "open"
    : "closed";
}

/**
 * Whether the Workflows row of the sidebar shows: the instance names the row for the person,
 * in a session with workspaces where the module is on. The flag alone decides it; a reader the
 * instance names no Workflow keeps the area's addresses but sees no row.
 */
export function workflowsRowShown(
  access: WorkflowsAccess,
  context: Pick<PlatformContext, "visibleSections"> | undefined
): boolean {
  return access !== "closed" && context?.visibleSections.includes("workflows") === true;
}

/**
 * Whether the list shows a Workflow to the reader: a published one to whoever the instance
 * lists it to, a draft never published only to who builds it, by writing or publishing it
 * (Platform Access check 44).
 */
export function listedToReader(
  workflow: Pick<WorkflowListItem, "published" | "allowed" | "ownerWorkspaceId">,
  rights: WorkflowRights
): boolean {
  if (workflow.published) return true;
  const onIt = workflowRightsOn(rights, workflow);
  return onIt.write || onIt.publish;
}

/**
 * Whether the runs of a Workflow are the reader's to read: the instance lists them to who may
 * read the Workflow. Writing, publishing or starting it reads none of them.
 */
export function runsReadable(
  rights: WorkflowRights,
  workflow: Pick<WorkflowView, "allowed" | "ownerWorkspaceId"> | undefined
): boolean {
  return workflowRightsOn(rights, workflow).read;
}

/**
 * Whether a start stands on the page or the card of a Workflow: a revision is published, the
 * reader holds the right to start this Workflow, and its start form can ask for every input a
 * start needs.
 */
export function startOffered(
  workflow: Pick<
    WorkflowView,
    "published" | "startsByHand" | "startForm" | "refusedFor" | "mayStart"
  >
): boolean {
  return (
    workflow.mayStart &&
    workflow.published &&
    workflow.startsByHand &&
    startFormUsable(workflow.startForm) &&
    // What the instance would refuse is not offered: the page says why in its place.
    workflow.refusedFor.length === 0
  );
}

/** How the draft of a Workflow stands beside what is published, where the two differ. */
export type WorkflowDraftState =
  /** No revision was published yet: the draft is all there is. */
  | "unpublished"
  /** The draft is another revision than the published one. */
  | "ahead";

/**
 * What the bar over a Workflow says of its draft. Nothing where the reader is not shown the
 * draft, and nothing where the draft is the published revision.
 */
export function draftState(
  workflow: Pick<WorkflowView, "draft"> | undefined
): WorkflowDraftState | undefined {
  const draft = workflow?.draft;
  if (draft === undefined) {
    return undefined;
  }
  if (draft.publishedRevision === undefined) {
    return "unpublished";
  }
  return draftIsAhead(draft.revision, draft.publishedRevision) ? "ahead" : undefined;
}

/**
 * Whether "Edit with the agent" stands on the page of a Workflow: the reader may write this
 * Workflow, and the instance showed them its draft, which is what the agent of such a
 * conversation reads and saves.
 */
export function editOffered(
  rights: WorkflowRights,
  workflow: Pick<WorkflowView, "draft" | "allowed" | "ownerWorkspaceId"> | undefined
): boolean {
  return workflowRightsOn(rights, workflow).write && workflow?.draft !== undefined;
}

/**
 * Whether "Cancel run" stands on the page of a run: it is going, and the reader started it or
 * may write its Workflow, as the instance decides a cancel. `workflow` counts only where it is
 * the run's own; until it is, the rights on the instance's Workflows stand.
 */
export function cancelOffered(
  run: Pick<WorkflowRunView, "ended" | "startedBy" | "workflowId">,
  viewerId: string,
  rights: WorkflowRights,
  workflow: Pick<WorkflowView, "id" | "allowed" | "ownerWorkspaceId"> | undefined
): boolean {
  const own = workflow?.id === run.workflowId ? workflow : undefined;
  return !run.ended && (run.startedBy?.id === viewerId || workflowRightsOn(rights, own).write);
}

/**
 * The instance's zone as its context names it, for a schedule saved without one. An older
 * server names no zone: then nothing, never a guessed one.
 */
export function instanceTimeZoneOf(
  context: Pick<PlatformContext, "instance"> | undefined
): InstanceTimeZone | undefined {
  const timeZone = context?.instance.timeZone;
  return timeZone === undefined
    ? undefined
    : { timeZone, defaulted: context?.instance.timeZoneDefaulted ?? false };
}

/**
 * What happened, as one sentence. Where a limit of the instance or a right of the tester
 * stopped the run, it takes the words the rest of the interface has for them.
 */
export function failureHappened(
  failure: FailureFacts,
  t: TranslationContextValue["t"],
  names: FailureNames = {}
): string {
  // The limit is named the way a Page is told it, so one sentence is read everywhere.
  if (failure.reason === "usageLimit" && failure.usageLimit !== undefined) {
    return usageLimitSentence(failure.usageLimit, t);
  }
  if (failure.action !== undefined && failure.reason === "testerMissingRight") {
    return t("workflows.reason.testerMissingRightNamed", { right: actionLabel(failure.action, t) });
  }
  // The right the key lacks is named only by the words the rights screens use for it.
  const right = failure.action === undefined ? undefined : knownActionLabel(failure.action, t);
  if (right !== undefined && failure.reason === "testerKeyScope") {
    return t("workflows.reason.testerKeyScopeNamed", { right });
  }
  if (right !== undefined && failure.reason === "testerKeyCannotCarry") {
    return t("workflows.reason.testerKeyCannotCarryNamed", { right });
  }
  return happened(failure, t, names);
}

/**
 * Why a run failed, as the one sentence of its page; nothing for a run that did not fail. A
 * failed run whose reason did not arrive says the general sentence, never the instance's own.
 * A missing right names the account the run itself acted as.
 */
export function runFailedBecause(
  run: Pick<WorkflowRunView, "status" | "failure" | "runsAs">,
  t: TranslationContextValue["t"]
): string | undefined {
  return runFailed(run)
    ? failureHappened(run.failure ?? { reason: "other" }, t, { account: run.runsAs })
    : undefined;
}
