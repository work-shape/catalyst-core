import { createElement } from "react";
import {
  LoopEntriesView,
  StepPanel,
  WorkflowUi,
  stepExtras
} from "@work-shape/catalyst-chat-ui/workflows";

type StepPanelProps = Parameters<typeof StepPanel>[0];
type Extras = Omit<Parameters<typeof stepExtras>[0], "run">;

/** The panel of a step as the interface draws it: in its language, with what an editor adds. */
export function InterfaceStepPanel({
  pin,
  rerun,
  liveOnce,
  ...panel
}: Omit<StepPanelProps, "extras"> & Extras) {
  const run = panel.run === undefined ? undefined : { pinnedFrom: panel.run.pinnedFrom?.runId };
  return createElement(WorkflowUi, {
    children: createElement(StepPanel, {
      ...panel,
      extras: stepExtras({ pin, rerun, liveOnce, run })
    })
  });
}

/** The entries of a loop as the interface draws them. */
export function InterfaceLoopEntries(props: Parameters<typeof LoopEntriesView>[0]) {
  return createElement(WorkflowUi, { children: createElement(LoopEntriesView, props) });
}

export { failureAdvice } from "../../../packages/workflow-ui/src/workflow-model";
export {
  runsReadable,
  workflowRightsOn
} from "../../../packages/chat-ui/src/studio/workflows/workflow-model";
export { createSampleSource } from "../../../packages/chat-ui/src/studio/workflows/samples/sample-source";
export { useStartRun } from "../../../packages/chat-ui/src/studio/workflows/start-run";
export {
  readsRecipientPeople,
  WorkflowsHostWithRecipients
} from "../../../packages/chat-ui/src/studio/workflows/workflows-host";
export { useWorkflowList } from "../../../packages/chat-ui/src/studio/workflows/workflow-data";
export { startedByText } from "../../../packages/chat-ui/src/studio/workflows/runs-list";
