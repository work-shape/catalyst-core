import type { WorkflowKind } from "@work-shape/catalyst-core";
import type {
  AuditActor,
  SecretState,
  WorkflowDatasetDownloadFormat,
  ActorAccess,
  AssetScope,
  AuthenticatedIdentity,
  AuthenticatedUser,
  JsonObject,
  OperationOrigin,
  OperationRunId,
  StorePage,
  WorkflowAgentTranscript,
  WorkflowLastRun,
  WorkflowRunKeyFilter,
  WorkflowRunStartedFrom,
  WorkflowRunView,
  WorkflowStepRunFilter,
  WorkflowStepRunView
} from "@work-shape/catalyst-core";

/**
 * What the API reaches of the Workflow engine. The assembly hands it in where the module
 * `workflows` is on; the routes decide the caller's right before they ask it for anything.
 */
export interface WorkflowRunsPort {
  downloadDataset?(input: {
    runId: string;
    datasetId: string;
    format: WorkflowDatasetDownloadFormat;
    actor: AuthenticatedIdentity;
    access: ActorAccess;
    correlationId: string;
    signal?: AbortSignal;
  }): Promise<import("../http/download").DownloadAnswer>;
  /** Starts a run of the published definition by hand. The run acts as its own principal. */
  start(input: {
    workflow: string;
    input: unknown;
    /** The run key: a run of the Workflow that is open or done and holds it for the same starter answers the start. */
    key?: string;
    startedBy: AuthenticatedIdentity;
    operationRunId?: OperationRunId;
    /**
     * Where the call came from, as the operation path recorded it. A Workflow run whose
     * operation step or agent step's agent made it is the run's starter (WF-OUT).
     */
    callOrigin?: OperationOrigin;
    correlationId: string;
    /**
     * An outside client starts it: the trigger must name `outside`, and every Connection
     * operation the run may call must be exposed to `outside`. Decided by the route from how
     * the call was authenticated.
     */
    outside?: boolean;
  }): Promise<WorkflowRunView>;
  /**
   * Starts a test run of the Workflow's draft, as the person who starts it bounded by the
   * principal the draft names (ADR-0031). Refuses a Workflow without a draft, a draft that
   * cannot be run and a principal that is missing or disabled. With `revision: "published"`
   * the published revision runs in mode test instead: an App draft's tester who may use the
   * Workflow but not write it (DP-1); a Workflow never published is refused as unavailable.
   */
  test(input: {
    workflow: string;
    input: unknown;
    /** The run key: a run of the Workflow that is open or done and holds it for the same starter answers the start. */
    key?: string;
    startedBy: AuthenticatedUser;
    operationRunId?: OperationRunId;
    /** Where the call came from: a Workflow run behind it is the run's starter (WF-OUT). */
    callOrigin?: OperationOrigin;
    correlationId: string;
    revision?: WorkflowRunStartedFrom["workflowRevision"];
    /** An outside client starts it: its dataset inputs must come from runs that answer one. */
    outside?: boolean;
    /** The action of an App's draft whose click started the test (DP-1). */
    startedFrom?: WorkflowRunStartedFrom;
  }): Promise<WorkflowRunView>;
  /**
   * One person's pinned step outputs on a Workflow's draft (EW-10): their test runs of the draft
   * end a pinned step with the output it had in the run named. Missing where the Workflows are
   * no assets, which have no draft.
   */
  pins?: {
    /** Refuses a Workflow without a draft. Clears the pins that no longer hold first. */
    list(input: { workflow: string; pinnedBy: string }): Promise<WorkflowStepPinView[]>;
    /** Pins the step on its output in `source`, a run of the Workflow the caller may read. */
    pin(input: {
      workflow: string;
      step: string;
      source: WorkflowRunView;
      pinnedBy: string;
    }): Promise<WorkflowStepPinView>;
    unpin(input: { workflow: string; step: string; pinnedBy: string }): Promise<boolean>;
  };
  /**
   * For each step outside every block of the Workflow's revision now, whether the run can be
   * re-run from it (EW-11): the published revision for a live run, the draft for a test run.
   * Nothing where no run has the id.
   */
  rerunSteps(input: { runId: string }): Promise<WorkflowRerunStepView[] | undefined>;
  /**
   * Starts a new run of the run's Workflow and mode from a chosen step: the steps before it end
   * with the run's outputs, the rest runs on the published revision, or the draft for a test run.
   */
  rerun(input: {
    runId: string;
    fromStep: string;
    startedBy: AuthenticatedIdentity;
    operationRunId?: OperationRunId;
    callOrigin?: OperationOrigin;
    correlationId: string;
  }): Promise<WorkflowRunView>;
  /** Ends a run as `cancelled`. A run that has ended is answered as it is; none answers nothing. */
  cancel(input: {
    runId: string;
    cancelledBy: AuthenticatedIdentity;
    correlationId: string;
  }): Promise<WorkflowRunView | undefined>;
  /**
   * The webhooks of the Workflows (EW-4). Missing where the instance keeps no secrets: then no
   * Workflow has a webhook.
   */
  webhooks?: {
    /** Whether the Workflow's webhook takes requests and has a secret; never the secret. */
    status(workflow: string): Promise<WorkflowWebhookView>;
    /** Makes a new secret, which the answer holds once. */
    rotate(input: {
      workflow: string;
      actor: AuditActor;
      correlationId: string;
    }): Promise<{ secret: string; version: number }>;
    /** Checks a signed request and starts its run as the Workflow's account; throws the refusal. */
    receive(input: {
      workflow: string;
      headers: Readonly<Record<string, string | readonly string[] | undefined>>;
      body: Uint8Array;
      input: unknown;
      correlationId: string;
    }): Promise<{ runId: string }>;
  };
  readRun(runId: string): Promise<WorkflowRunView | undefined>;
  /** The runs of a Workflow, newest first: all of them, or those of one key or key prefix. */
  listRuns(input: {
    workflow: string;
    key?: WorkflowRunKeyFilter;
    page?: StorePage;
  }): Promise<WorkflowRunView[]>;
  listStepRuns(input: {
    runId: string;
    includeAgentData?: boolean;
    filter?: WorkflowStepRunFilter;
    page?: StorePage;
  }): Promise<WorkflowStepRunView[]>;
  /** The bounded transcript of one agent step run of the run; nothing for any other. */
  readStepTranscript(input: {
    runId: string;
    stepRunId: string;
  }): Promise<WorkflowAgentTranscript | undefined>;
  /**
   * A file an agent step of the run saved in its workspace, by the id its transcript gave it,
   * its bytes as the store sends them; nothing for any other.
   */
  readStepFile?(input: {
    runId: string;
    stepRunId: string;
    fileId: string;
  }): Promise<
    | { path: string; byteSize: number; mimeType?: string; body: AsyncIterable<Uint8Array> }
    | undefined
  >;
  /**
   * Every Workflow with a published revision, each with its latest run where it has one and
   * with what a start by hand of it would be refused for now.
   */
  listWorkflows(page?: StorePage): Promise<WorkflowListEntry[]>;
  /**
   * The asset that holds the Workflow, where one does: its id and its owner. A right is decided
   * on them, so a grant on that one asset, or in the workspace that owns it, opens the calls on
   * its Workflow and on its runs.
   */
  assetOf(workflow: string): Promise<WorkflowAssetRef | undefined>;
}

/** A step as a re-run of a run treats it (EW-11): names and codes only. */
interface WorkflowRerunStepView {
  step: string;
  changed: boolean;
  refusal?: { code: string; step?: string };
}

/** A pinned step output as the API answers it: names only, no value (EW-10). */
interface WorkflowStepPinView {
  step: string;
  runId: string;
  pinnedAt: string;
}

/** The asset of a Workflow as rights are decided on it. */
export interface WorkflowAssetRef {
  id: string;
  scope: AssetScope;
}

/** One published Workflow as the list of the instance names it. */
export interface WorkflowListEntry {
  kind?: WorkflowKind;
  id: string;
  /** The asset that holds the Workflow. Decides the right; its owner is in the answer. */
  asset?: WorkflowAssetRef;
  name: string;
  description?: string;
  /** The published revision: what a run started now keeps as its `definitionRevisionId`. */
  definitionRevisionId: string;
  /** Whether a start by hand is accepted now. */
  runnable: boolean;
  /** Why not, under the codes the refusal of the start carries. Empty where `runnable`. */
  reasons: { code: string; message: string; path?: string }[];
  /** The published revision's `inputs`, where its definition could be read. */
  inputs?: JsonObject;
  /** The kinds of the published revision's trigger, where its definition could be read. */
  triggers?: string[];
  /** The display label of the active service principal a run acts as. */
  runsAs?: string;
  lastRun?: WorkflowLastRun;
}

/** What a publisher reads of a Workflow's webhook (EW-4). */
interface WorkflowWebhookView {
  enabled: boolean;
  perMinute: number;
  secret: SecretState;
  version?: number;
}
