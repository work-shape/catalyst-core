import type {
  WorkflowRunStatus,
  WorkflowStepFacts,
  WorkflowStepView
} from "@work-shape/catalyst-workflow-ui/internal";
import {
  type ConnectorEventWatchState,
  type WorkflowKind,
  OPERATION_EFFECTS,
  type OperationSourceKind,
  PUBLISH_CHANGE_KINDS
} from "@work-shape/catalyst-core";
// What the Workflow screens show: a Workflow, its steps, a run and its step runs, in the
// screens' own shapes. The data module maps what the instance answers onto these, so no screen
// reads a type of the API contract.

import type { CONNECTION_SECRET_STATES } from "@work-shape/catalyst-core";
import type { AssetVerb } from "../../shared/build-rights";
import type { StartForm } from "./start-form";

/** A Workflow as a row of the list. */
export interface WorkflowListItem {
  id: string;
  name: string;
  description?: string;
  /** A revision is published: there is something to open and to start. */
  published: boolean;
  /**
   * `data` fills or processes a Knowledge Base or a Data Store and is listed behind the Data
   * flows filter; `process` is everything else. A draft never published takes the kind its
   * asset row names.
   */
  kind: WorkflowKind;
  /** When it was last changed, where the list names it. */
  updatedAt?: string;
  /** A person may start it, as far as the instance says. */
  startsByHand: boolean;
  /** Why the instance accepts no start of it now. Empty where it does. */
  refusedFor: readonly WorkflowStartIssue[];
  /** The reader holds the right to start it. */
  mayStart: boolean;
  /**
   * What the reader may do to this Workflow's asset, as the instance decides it with every grant
   * and deny there is, those on this Workflow included. Absent where the instance said nothing:
   * the rights on its owner stand then. Starting it is `mayStart`'s.
   */
  allowed?: readonly AssetVerb[];
  /** The workspace that owns it, where one does. Absent for the instance's own. */
  ownerWorkspaceId?: string;
  /** What a start asks for: the fields of the published revision's inputs. */
  startForm: StartForm;
  /** The latest run, where the instance names it on the list. */
  lastRun?: WorkflowLastRunView;
  /** The Apps that start it, as far as the reader may open them, by title. */
  appCallers?: readonly WorkflowAppCallerView[];
}

/** The latest run of a Workflow, as its row of the list names it. */
interface WorkflowLastRunView {
  id: string;
  status: WorkflowRunStatus;
  startedAt?: string;
  /** Runs below it, at any depth, that failed, reached a limit or left failed items. */
  failedDescendantCount: number;
  /** Items of its own loops that failed, as the instance counted them when the run ended. */
  failedItemCount: number;
}

/** One Workflow with what it does. */
export interface WorkflowView {
  id: string;
  name: string;
  description?: string;
  /** The account every run acts as, by its label, where the instance names it. */
  runsAs?: string;
  published: boolean;
  /** The id of the revision that is published, which is the one the page draws. */
  revisionId?: string;
  steps: readonly WorkflowStepView[];
  /** A person may start it, as far as its definition says. */
  startsByHand: boolean;
  /** What a start asks for: the fields of the published revision's inputs. */
  startForm: StartForm;
  /**
   * Why the instance accepts no start of the Workflow now, as it says it. With one entry the
   * Workflow is shown and cannot be started.
   */
  refusedFor: readonly WorkflowStartIssue[];
  /** The reader holds the right to start this Workflow, as its entry of the list says. */
  mayStart: boolean;
  /**
   * What the reader may do to this Workflow's asset, as the instance decides it with every grant
   * and deny there is, those on this Workflow included. Absent where the instance said nothing:
   * the rights on its owner stand then. Starting it is `mayStart`'s.
   */
  allowed?: readonly AssetVerb[];
  /** The workspace that owns it, where one does. Absent for the instance's own. */
  ownerWorkspaceId?: string;
  /**
   * The draft, where the instance showed it to the reader: the steps above are then the
   * draft's. Absent for a reader who is answered the published revision.
   */
  draft?: WorkflowDraftView;
  /**
   * The revision the steps above are of, as it is stored: what editing by hand changes. Absent
   * where the source holds no drafts, such as samples.
   */
  definition?: WorkflowDefinitionView;
  /**
   * The Workflows whose steps call this one, in a draft or published revision the reader may
   * read, as the instance names them. Absent where the source does not say.
   */
  callers?: readonly WorkflowCallerView[];
  /** The Apps whose actions start it, as far as the reader may open them, by title. */
  appCallers?: readonly WorkflowAppCallerView[];
  /**
   * How each watch of the published revision for events of a Connection stands, as the
   * instance says it. Absent where the source does not say, or the Workflow watches nothing.
   */
  connectorEventWatches?: readonly ConnectorEventWatchView[];
}

/** One watch of a Workflow for events of a Connection, as its page shows it. */
export interface ConnectorEventWatchView {
  id: string;
  /** The event it waits for, by the instance's name. */
  event: string;
  /** The Connection it watches, by name. */
  connection: string;
  /**
   * `starting` before its first look; `watching` while it looks; `settling` while new things
   * it saw wait to be complete before a run starts for them; `paused` until the Connection is
   * signed in again; `failing` while it cannot reach the Connection.
   */
  state: ConnectorEventWatchState;
  /** How many new things are settling. */
  settling: number;
  /** When it last looked at the Connection, where it did. */
  lastPolledAt?: string;
}

/** An App one of whose actions starts a Workflow. */
export interface WorkflowAppCallerView {
  /** Its name, which addresses it. */
  id: string;
  /** What it is called. */
  title: string;
  /** The workspace that owns it. Absent for the instance's own. */
  workspaceId?: string;
}

/** A Workflow one of whose steps calls another. */
export interface WorkflowCallerView {
  /** Its name, which addresses it. */
  id: string;
  /** What it is called. */
  title: string;
  /** The workspace that owns it. Absent for the instance's own. */
  workspaceId?: string;
}

/**
 * One operation a step may call, as the instance lists it for the reader
 * (`operations.list_callable`): only what the reader may call is listed.
 */
export interface CallableOperationOption {
  /** What the step writes under `operation`. */
  name: string;
  title: string;
  description?: string;
  effect: (typeof OPERATION_EFFECTS)[number];
  /** What it belongs to; a source the reader may not read has its kind alone. */
  source: {
    kind: OperationSourceKind;
    title?: string;
    service?: string;
  };
  /** False where a call cannot reach its source now. */
  available: boolean;
  inputSchema?: Readonly<Record<string, unknown>>;
}

/** A published Workflow a step may start and wait for: one that lists the trigger `parent`. */
export interface ChildWorkflowOption {
  id: string;
  name: string;
  /** What it asks for when started, as JSON Schema. */
  inputs?: Readonly<Record<string, unknown>>;
  /**
   * Whether the reader may start it too (`workflow.use`), which a parent's start of it needs.
   * One the reader may only read is shown, and cannot be picked.
   */
  mayStart: boolean;
}

/** A revision of a Workflow as it is stored: `workflow.yaml` and the files of its steps. */
export interface WorkflowDefinitionView {
  /** The whole config of the revision: its name, its manifest and its files. */
  config: Readonly<Record<string, unknown>>;
  /** `workflow.yaml`. */
  manifest: Readonly<Record<string, unknown>>;
  /** The revision's number: the one a save names as the revision it read. */
  revision: number;
  stepFacts?: WorkflowStepFacts;
}

/** A Data Store a Workflow's Publish publishes first, at the draft revision the reader was shown. */
export interface WorkflowPublishStoreView {
  name: string;
  title: string;
  revision: number;
  /** The names of the changes to its tables the publish applies, in the order they apply. */
  pendingMigrations: readonly string[];
}

/** The two pointers of a Workflow whose draft the reader is shown, as revision numbers. */
interface WorkflowDraftView {
  revision: number;
  /** Absent before the first publish. */
  publishedRevision?: number;
  /** What a test run of the draft asks for: the fields of the draft's inputs. */
  testForm: StartForm;
  /**
   * What a publish of the draft asks about beyond its steps, in the instance's sentences: each
   * limit the draft raises above its default. Absent where it raises none.
   */
  publishQuestion?: readonly string[];
  /**
   * The Data Stores the draft's steps call whose draft is not published, which one Publish
   * publishes first, with the changes to their tables it applies (LIVE-2). Absent where there
   * are none or the reader may not publish them.
   */
  publishDataStores?: readonly WorkflowPublishStoreView[];
  /**
   * The hand-over its question names, offered to who may confirm it (DS-13c): Publish sends it
   * as `confirmHandover`. Absent where the publish hands nothing on, or the reader may not confirm.
   */
  handoverConfirmation?: string;
  /**
   * What a publish of the draft changes against the live revision (DT-1b): the steps that
   * change something it makes live, each new or changed. Absent for a reader who may not publish.
   */
  publishChanges?: WorkflowPublishChangesView;
  /** The Data Stores whose test copy the draft's calls reach, which its head names (DT-2). */
  testCopies?: readonly { name: string; title: string }[];
  /** The live version: the number of the publish that made it live, when and by whom. */
  liveVersion?: { number: number; publishedAt?: string; by?: string };
}

/** What a publish changes against the live revision, as the instance lists it (DT-1b). */
export interface WorkflowPublishChangesView {
  changing: readonly { label: string; change: (typeof PUBLISH_CHANGE_KINDS)[number] }[];
  hostsAdded: readonly string[];
}

/** One "Run live once" switch of the reader's, by step, and the test run that used it. */
export interface LiveOnceSwitchView {
  step: string;
  switchedAt: string;
  used?: { runId: string; at: string };
}

/**
 * A step outside every block as a re-run of a run treats it (EW-11): whether it changed since
 * the run, and why the run cannot be re-run from it, with the step that is why.
 */
export interface WorkflowRerunStepView {
  step: string;
  changed: boolean;
  refusal?: { code: string; step?: string };
}

/**
 * A Workflow's webhook as a reader of it sees it (EW-4): whether the published definition takes
 * requests, how many a minute, and whether a secret is stored. Never the secret.
 */
export interface WorkflowWebhookView {
  enabled: boolean;
  perMinute: number;
  secret: (typeof CONNECTION_SECRET_STATES)[number];
  version?: number;
}

/** One of the reader's pinned step outputs on the draft: the step and the run it is from. */
export interface WorkflowStepPinView {
  step: string;
  runId: string;
  pinnedAt: string;
}

/** One thing the instance refuses a start for: its code and its own sentence. */
export interface WorkflowStartIssue {
  path?: string;
  code: string;
  /** The instance's fallback sentence, which it writes in English. */
  message: string;
  principalDisplayLabel?: string;
}

/** One step run of a run. */
/** The bounded transcript of an agent step's run, for a reader with run-data access. */
export interface WorkflowStepTranscriptView {
  messages: readonly {
    role: string;
    text: string;
    toolCalls?: readonly { toolName: string; input?: unknown }[];
  }[];
  truncated: boolean;
  /** The files the step saved in its workspace, such as a browser's screenshots. */
  files?: readonly WorkflowStepFileView[];
  /** More files than `files` names. */
  filesTruncated?: boolean;
}

/** A file an agent step saved: where it is and what it is, never what it holds. */
export interface WorkflowStepFileView {
  /** What the source reads the file by. */
  id: string;
  path: string;
  bytes: number;
  mimeType?: string;
}
