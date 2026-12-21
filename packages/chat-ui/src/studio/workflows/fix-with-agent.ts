import {
  placedSteps,
  type WorkflowRunView,
  type WorkflowStepRunView,
  type WorkflowStepView
} from "@work-shape/catalyst-workflow-ui/internal";
import { formatMoment } from "../../shared/locale-format";
import type { TranslationContextValue } from "../../shared/i18n";
import { failureHappened } from "./workflow-model";

/**
 * What "Fix with the agent" puts into the composer of the conversation about the Workflow:
 * which run failed, at which step, and why, in the sentence the run's page says. A step that
 * failed says why itself; without one the run says it. A step the drawn steps do not hold, as
 * in an earlier revision, goes unnamed, never by its id.
 */
export function fixWithAgentPrompt(
  run: Pick<WorkflowRunView, "createdAt" | "failure">,
  stepRuns: readonly WorkflowStepRunView[],
  steps: readonly WorkflowStepView[] | undefined,
  { t, locale }: Pick<TranslationContextValue, "locale" | "t">
): string {
  const failedStep = stepRuns.find((stepRun) => stepRun.failure !== undefined);
  const failure = failedStep?.failure ?? run.failure ?? { reason: "other" };
  const step =
    failedStep === undefined || steps === undefined
      ? undefined
      : placedSteps(steps).get(failedStep.stepId)?.step.name;
  const values = {
    date: formatMoment(run.createdAt, locale),
    reason: failureHappened(failure, t)
  };
  return step === undefined
    ? t("workflows.fix.prompt", values)
    : t("workflows.fix.promptAtStep", { ...values, step });
}
