import { nameFromId, text, workflowSteps } from "@work-shape/catalyst-workflow-ui/internal";
import type { Asset } from "@work-shape/catalyst-api-client";
import {
  WORKFLOW_ACTIONS,
  type WorkflowKind,
  type WorkflowRunStatus
} from "@work-shape/catalyst-core";
import type { AssetVerb } from "../../shared/build-rights";
import { NO_START_FORM, startFormOf, type StartForm } from "./start-form";
import type { WorkflowListItem, WorkflowStartIssue, WorkflowView } from "./workflow-views";

/** A Workflow as the engine's list names it: what has a published definition. */
export interface WorkflowSummaryResource {
  id: string;
  name: string;
  description?: string;
  /** `process` unless the published definition says `data`. */
  kind?: WorkflowKind;
  /** The id of the published revision: what a run started now names as its own. */
  definitionRevisionId?: string;
  /** The workspace that owns it. Absent where the instance does. */
  workspaceId?: string;
  /** Why the instance accepts no start by hand now. Empty where it does. */
  reasons?: readonly WorkflowStartIssue[];
  /** What the caller may do with the Workflow, by the names of the actions. */
  actions?: readonly string[];
  /** The published revision's `inputs`: the JSON Schema a start's input is checked against. */
  inputs?: Readonly<Record<string, unknown>>;
  /** The label of the account every run acts as, where it is active. */
  runsAs?: string;
  /** The latest run of the Workflow, where it has one. */
  lastRun?: {
    id: string;
    status: WorkflowRunStatus;
    startedAt?: string;
    /** Runs below it, at any depth, that failed, reached a limit or left failed items. */
    failedDescendantCount?: number;
    /** Failed loop items through this continuation part, counted when the run ended. */
    failedItemCount?: number;
  };
}

/** The reasons of a summary as the screens hold them: the code and the sentence. */
function startIssues(summary: WorkflowSummaryResource | undefined): WorkflowStartIssue[] {
  return (summary?.reasons ?? []).map(({ code, message, principalDisplayLabel, path }) => ({
    code,
    message,
    ...(path === undefined ? {} : { path }),
    ...(principalDisplayLabel === undefined ? {} : { principalDisplayLabel })
  }));
}

/** Whether the caller may start the Workflow, as its entry of the list says. */
function mayStartOf(summary: WorkflowSummaryResource | undefined): boolean {
  return summary?.actions?.includes(WORKFLOW_ACTIONS.use) === true;
}

/**
 * What the list says of a Workflow beside its definition: the published revision's id, why no
 * start is accepted, whether the reader may start it, and the form a start asks. A Workflow
 * the list does not name is not the reader's to start.
 */
export function listedOf(summary: WorkflowSummaryResource | undefined): WorkflowListed {
  return {
    ...(summary?.definitionRevisionId === undefined
      ? {}
      : { revisionId: summary.definitionRevisionId }),
    refusedFor: startIssues(summary),
    mayStart: mayStartOf(summary),
    startForm: startFormOf(summary?.inputs),
    ...(summary?.runsAs === undefined ? {} : { runsAs: summary.runsAs })
  };
}

/** What `listedOf` reads. */
export interface WorkflowListed {
  /** The id of the published revision, which a run names as the one it started on. */
  revisionId?: string;
  /** Why the instance accepts no start of the Workflow now, as its list says it. */
  refusedFor?: readonly WorkflowStartIssue[];
  /** The reader holds the right to start it. */
  mayStart?: boolean;
  /**
   * The form of a start, from the published revision's inputs: the draft's may ask for
   * other values than a run accepts.
   */
  startForm?: StartForm;
  /** The account every run acts as, by its label. */
  runsAs?: string;
}

/**
 * A Workflow as a row of the list. `asset` is the Workflow's asset row: what the reader may do
 * to it and who owns it. The engine's entry names the start alone.
 */
export function toWorkflowListItem(
  summary: WorkflowSummaryResource,
  asset?: Pick<WorkflowAssetListed, "allowed" | "scope" | "appCallers">
): WorkflowListItem {
  const description = summary.description?.trim();
  const { lastRun } = summary;
  return {
    id: summary.id,
    name: summary.name.trim() || summary.id,
    ...(description ? { description } : {}),
    // The engine lists what has a published definition.
    published: true,
    kind: summary.kind ?? "process",
    // A Workflow without a start by hand is refused for that alone.
    startsByHand: !(summary.reasons ?? []).some(({ code }) => code === "no_manual_trigger"),
    refusedFor: startIssues(summary),
    mayStart: mayStartOf(summary),
    ...assetRightsOf(asset),
    ...appCallersOf(asset),
    // A reader who only starts it reads no asset row: the engine's entry names the owner.
    ...(asset?.scope === undefined && summary.workspaceId !== undefined
      ? { ownerWorkspaceId: summary.workspaceId }
      : {}),
    startForm: startFormOf(summary.inputs),
    ...(lastRun === undefined
      ? {}
      : {
          lastRun: {
            id: lastRun.id,
            status: lastRun.status,
            ...(lastRun.startedAt === undefined ? {} : { startedAt: lastRun.startedAt }),
            failedDescendantCount: lastRun.failedDescendantCount ?? 0,
            failedItemCount: lastRun.failedItemCount ?? 0
          }
        })
  };
}

/** What a list of Workflow assets says of one, as far as a row of a draft reads it. */
export interface WorkflowAssetListed {
  name: string;
  title: string;
  description?: string;
  publishedRevision?: number;
  updatedAt: string;
  /** What the kind's summary adds to the row, such as `workflowKind`. */
  attributes?: Readonly<Record<string, string | boolean>>;
  /** What the reader may do to the Workflow, where the instance says it. */
  allowed?: readonly AssetVerb[];
  /** Who owns it: the instance, or one workspace. */
  scope?: Asset["scope"];
  /** The Apps that start it, as far as the reader may open them, by title. */
  appCallers?: Asset["appCallers"];
}

/** The Apps a record or a row names as starting the Workflow, where it names any. */
export function appCallersOf(
  asset: Pick<WorkflowAssetListed, "appCallers"> | undefined
): Pick<WorkflowListItem, "appCallers"> {
  const callers = asset?.appCallers ?? [];
  return callers.length === 0
    ? {}
    : {
        appCallers: callers.map((caller) => ({
          id: caller.name,
          title: caller.title.trim() || caller.name,
          ...(caller.scope.kind === "workspace" ? { workspaceId: caller.scope.workspaceId } : {})
        }))
      };
}

/** What a record or a row says of the reader's rights on a Workflow and of its owner. */
function assetRightsOf(
  asset: Pick<WorkflowAssetListed, "allowed" | "scope"> | undefined
): Pick<WorkflowListItem, "allowed" | "ownerWorkspaceId"> {
  return {
    ...(asset?.allowed === undefined ? {} : { allowed: asset.allowed }),
    ...(asset?.scope?.kind === "workspace" ? { ownerWorkspaceId: asset.scope.workspaceId } : {})
  };
}

/**
 * A Workflow the engine does not list to the reader, as a row of the list from its asset: one
 * never published, or a published one the reader may write or publish but neither read nor
 * start. The engine names no start for it, so none is offered here.
 */
export function toAssetWorkflowListItem(asset: WorkflowAssetListed): WorkflowListItem {
  const description = asset.description?.trim();
  return {
    id: asset.name,
    name: asset.title.trim() || nameFromId(asset.name),
    ...(description ? { description } : {}),
    published: asset.publishedRevision !== undefined,
    // The asset list names the draft's kind; a row without it is a process.
    kind: asset.attributes?.workflowKind === "data" ? "data" : "process",
    updatedAt: asset.updatedAt,
    startsByHand: false,
    refusedFor: [],
    mayStart: false,
    ...assetRightsOf(asset),
    ...appCallersOf(asset),
    startForm: NO_START_FORM
  };
}

export function toWorkflow(
  asset: Pick<Asset, "name" | "config" | "publishedRevision">,
  {
    revisionId,
    refusedFor = [],
    mayStart = false,
    startForm = NO_START_FORM,
    runsAs
  }: WorkflowListed = {},
  /**
   * The asset's own pointers, and what the reader may do to it. The instance names a draft only
   * to who may read it.
   */
  pointers: Partial<
    Pick<
      Asset,
      | "draftRevision"
      | "publishedRevision"
      | "publishQuestion"
      | "publishHandover"
      | "publishDataStores"
      | "publishChanges"
      | "draftTestCopies"
      | "liveVersion"
      | "allowed"
      | "scope"
      | "stepFacts"
    >
  > = {}
): WorkflowView {
  const definition = asset.config;
  const description = text(definition.description);
  const steps = workflowSteps(definition, pointers.stepFacts);
  return {
    id: asset.name,
    name: text(definition.name) ?? asset.name,
    ...(description === undefined ? {} : { description }),
    ...(runsAs === undefined ? {} : { runsAs }),
    published: asset.publishedRevision !== undefined,
    ...(revisionId === undefined ? {} : { revisionId }),
    steps,
    startsByHand: steps.some((step) => step.starts?.byHand === true),
    startForm,
    refusedFor,
    mayStart,
    ...assetRightsOf(pointers),
    ...(pointers.draftRevision === undefined
      ? {}
      : {
          draft: {
            revision: pointers.draftRevision,
            // The steps above are the draft's where the reader is shown it, and so are its inputs.
            testForm: startFormOf(definition.inputs),
            ...(pointers.publishQuestion?.length
              ? { publishQuestion: pointers.publishQuestion }
              : {}),
            ...(pointers.publishDataStores?.length
              ? {
                  publishDataStores: pointers.publishDataStores.map(
                    ({ name, title, revision, pendingMigrations }) => ({
                      name,
                      title,
                      revision,
                      pendingMigrations
                    })
                  )
                }
              : {}),
            ...(pointers.publishHandover?.confirmation
              ? { handoverConfirmation: pointers.publishHandover.confirmation }
              : {}),
            ...(pointers.publishChanges
              ? {
                  publishChanges: {
                    changing: pointers.publishChanges.changing.map(({ label, change }) => ({
                      label,
                      change
                    })),
                    hostsAdded: [...pointers.publishChanges.hostsAdded]
                  }
                }
              : {}),
            ...(pointers.draftTestCopies?.length
              ? {
                  testCopies: pointers.draftTestCopies.map(({ name, title }) => ({ name, title }))
                }
              : {}),
            ...(pointers.liveVersion
              ? {
                  liveVersion: {
                    number: pointers.liveVersion.number,
                    ...(pointers.liveVersion.publishedAt === undefined
                      ? {}
                      : { publishedAt: pointers.liveVersion.publishedAt }),
                    ...(pointers.liveVersion.by === undefined
                      ? {}
                      : { by: pointers.liveVersion.by })
                  }
                }
              : {}),
            ...(pointers.publishedRevision === undefined
              ? {}
              : { publishedRevision: pointers.publishedRevision })
          }
        })
  };
}
