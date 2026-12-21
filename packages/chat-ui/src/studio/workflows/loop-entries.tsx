import { useState } from "react";
import {
  LoopEntriesView,
  defaultEntryFilter,
  type EntryFilter,
  type WorkflowLoopCounts,
  type WorkflowStepRunView,
  type WorkflowStepView
} from "@work-shape/catalyst-workflow-ui/internal";
import { useLoopEntries } from "./workflow-data";

/**
 * The entries of a loop in the panel of its step: the failed ones, the ones at work, or all.
 * The instance filters; the counts on the filter are the loop's own.
 */
export function LoopEntries({
  runId,
  loop,
  stepRun,
  runEnded,
  onOpenChild
}: {
  runId: string;
  /** The loop, whose steps name the step an entry failed at. */
  loop: WorkflowStepView;
  stepRun: WorkflowStepRunView & { loop: WorkflowLoopCounts };
  runEnded: boolean;
  /** Opens the child run an entry's `workflow` step started. */
  onOpenChild(step: WorkflowStepView, stepRun: WorkflowStepRunView): void;
}) {
  const [chosen, setChosen] = useState<EntryFilter>();
  const filter = chosen ?? defaultEntryFilter(stepRun.loop, runEnded);
  const read = useLoopEntries({
    runId,
    containerStepRunId: stepRun.id,
    status: filter === "all" ? undefined : filter,
    following: !runEnded
  });
  return (
    <LoopEntriesView
      loop={loop}
      counts={stepRun.loop}
      filter={filter}
      onFilterChange={setChosen}
      read={read}
      onOpenChild={onOpenChild}
    />
  );
}
