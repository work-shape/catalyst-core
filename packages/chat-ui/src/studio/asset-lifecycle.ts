import { useState } from "react";
import { apiErrorCode } from "../shared/workspace-utils";

// The lifecycle of an asset with a draft, as every Studio page lives it: the page reads a
// revision, and each change it sends names that revision. The instance makes the change, holds
// it for an approver, answers that somebody else wrote a newer revision, or refuses it. Apps,
// Workflows and the Build area send different changes and say a refusal in their own words;
// how a change went, what is held, what is in the way and the way to the newer version are
// the same for all of them and are kept here.

/** A write the instance accepted and did not make: somebody else has to approve it first. */
export class PendingApprovalError extends Error {
  /** People who may approve it, by name, as far as the writer may see them. */
  readonly approverNames: readonly string[];

  constructor(approverNames: readonly string[] = []) {
    super("The change waits for an approval");
    this.name = "PendingApprovalError";
    this.approverNames = approverNames;
  }
}

/** What a person does to an asset from its page. */
export type LifecycleStep = "save" | "discard" | "publish" | "restore" | "remove";

/** What the instance told of the revision a refused write met. */
export interface LifecycleConflict {
  /**
   * The draft is not the one the page read: somebody saved a newer draft, or published or
   * discarded it. What is live may be as the page read it.
   */
  draft?: true;
  /** The newer revision is the delete of the asset. */
  deleted?: true;
  /** The revision the asset is at, told to a reader of its history. */
  currentRevision?: number;
  changedBy?: string;
  changedAt?: string;
}

/** How one step went. A kind tells `error` in its own words. */
export type LifecycleOutcome<Made = unknown> =
  | { status: "done"; made: Made }
  /** Nothing changed yet: the step waits for somebody's approval. */
  | { status: "held"; error: PendingApprovalError }
  /** Somebody wrote another revision than the one the step named. */
  | { status: "conflict"; conflict: LifecycleConflict; error: unknown }
  | { status: "refused"; error: unknown };

/** What stands between a page and the instance, for the page's notice. */
export interface LifecycleBlock {
  /** Somebody saved a newer revision, or deleted the asset. */
  with: "saved" | "deleted";
  /** Who wrote the revision the conflict is with and when, where the instance said both. */
  by?: { name: string; at: string };
}

/** How reading an asset again went. After `missing` and `failed` the page holds what it held. */
export type LifecycleReload = "loaded" | "missing" | "failed";

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" && !Array.isArray(value) && key in value
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined;
}

function text(value: unknown, key: string): string | undefined {
  const found = field(value, key);
  return typeof found === "string" ? found : undefined;
}

/**
 * The conflict a refused write names, as far as the reader may know it. Undefined for every
 * other refusal.
 */
export function readConflict(error: unknown): LifecycleConflict | undefined {
  if (apiErrorCode(error) !== "REVISION_CONFLICT") return undefined;
  const details = field(field(field(error, "payload"), "error"), "details");
  if (text(details, "reason") === "draft_changed") return { draft: true };
  const conflicts = field(details, "conflicts");
  const [conflict]: unknown[] = Array.isArray(conflicts) ? conflicts : [];
  const changedBy = text(conflict, "changedBy");
  const changedAt = text(conflict, "changedAt");
  const currentRevision = field(conflict, "currentRevision");
  return {
    ...(field(conflict, "deleted") === true ? { deleted: true as const } : {}),
    ...(typeof currentRevision === "number" ? { currentRevision } : {}),
    ...(changedBy === undefined ? {} : { changedBy }),
    ...(changedAt === undefined ? {} : { changedAt })
  };
}

/**
 * The answer of a write that was made. One that waits for an approval is thrown as such; who
 * may approve it is for the caller to add where it knows.
 */
export function made<Output>(
  outcome: { status: "done"; output: Output } | { status: string }
): Output {
  if (outcome.status === "done" && "output" in outcome) return outcome.output;
  throw new PendingApprovalError();
}

/** Sends one step and reads how it went. Never rejects. */
export async function settle<Made>(
  call: () => Promise<Made> | Made
): Promise<LifecycleOutcome<Made>> {
  try {
    return { status: "done", made: await call() };
  } catch (error) {
    if (error instanceof PendingApprovalError) return { status: "held", error };
    const conflict = readConflict(error);
    return conflict === undefined
      ? { status: "refused", error }
      : { status: "conflict", conflict, error };
  }
}

/** Whether the draft holds something the published revision does not. */
export function draftIsAhead(
  draftRevision: number | undefined,
  publishedRevision: number | undefined
): boolean {
  return draftRevision !== undefined && draftRevision !== publishedRevision;
}

/** The block a conflict is to the page that met it, with what was known before it. */
function blockOf(conflict: LifecycleConflict, known: LifecycleBlock | undefined): LifecycleBlock {
  return {
    with: conflict.deleted ? "deleted" : (known?.with ?? "saved"),
    ...(conflict.changedBy !== undefined && conflict.changedAt !== undefined
      ? { by: { name: conflict.changedBy, at: conflict.changedAt } }
      : {})
  };
}

/** The lifecycle of the asset on one page. */
export interface AssetLifecycle {
  /** The step on its way. */
  busy: LifecycleStep | undefined;
  /** The steps sent that wait for an approver, until the page forgets them. */
  held: ReadonlySet<LifecycleStep>;
  /**
   * Somebody saved a newer revision or deleted the asset after the page read it, as a save, a
   * restore or a delete found. A publish names a saved revision and writes over nobody's
   * content: a conflict it meets is its own answer and blocks nothing.
   */
  block: LifecycleBlock | undefined;
  /** Sends one step against the revision the page read, and keeps how it went. */
  run<Made>(step: LifecycleStep, call: () => Promise<Made> | Made): Promise<LifecycleOutcome<Made>>;
  /** Reads the asset again. A newer asset starts the page again; one that is gone blocks it. */
  loadNewer(): Promise<LifecycleReload>;
  /** The page asks again: what was held is no longer said. */
  forgetHeld(): void;
}

/**
 * The lifecycle of the asset a page shows. `reload` reads it again, as after a conflict;
 * `exists` asks whether it is still there, which a conflict does not say.
 */
export function useAssetLifecycle(
  input: {
    reload?(): Promise<LifecycleReload>;
    exists?(): Promise<boolean | undefined>;
  } = {}
): AssetLifecycle {
  const { reload, exists } = input;
  const [busy, setBusy] = useState<LifecycleStep>();
  const [held, setHeld] = useState<ReadonlySet<LifecycleStep>>(NONE_HELD);
  const [block, setBlock] = useState<LifecycleBlock>();

  const run = async <Made>(
    step: LifecycleStep,
    call: () => Promise<Made> | Made
  ): Promise<LifecycleOutcome<Made>> => {
    setBusy(step);
    const outcome = await settle(call);
    setBusy(undefined);
    if (outcome.status === "held") {
      setHeld((before) => (before.has(step) ? before : new Set([...before, step])));
    }
    // A draft somebody else wrote is the kind's to say: what is live may be as read.
    if (outcome.status === "conflict" && !outcome.conflict.draft && step !== "publish") {
      const { conflict } = outcome;
      setBlock((known) => blockOf(conflict, known));
      // A conflict does not say whether the asset was saved or deleted. The notice says
      // which, so the instance is asked.
      exists?.().then(
        (still) => {
          if (still === false) {
            // Who and when were told of a save. Nobody told this page of the delete after it.
            setBlock((known) => ({
              with: "deleted",
              ...(conflict.deleted && known?.by ? { by: known.by } : {})
            }));
          }
        },
        () => undefined
      );
    }
    return outcome;
  };

  const loadNewer = async (): Promise<LifecycleReload> => {
    if (reload === undefined) return "failed";
    const answer = await reload().catch((): LifecycleReload => "failed");
    if (answer === "missing") setBlock({ with: "deleted" });
    return answer;
  };

  return { busy, held, block, run, loadNewer, forgetHeld: () => setHeld(NONE_HELD) };
}

const NONE_HELD: ReadonlySet<LifecycleStep> = new Set();
