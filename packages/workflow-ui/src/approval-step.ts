import { formatMoment } from "./format";
import { fieldRefWords } from "./mail-step";
import type { WorkflowText } from "./workflow-text";
import type {
  RecipientNames,
  WorkflowApprovalAsksView,
  WorkflowApprovalWaitView,
  WorkflowStepRunView
} from "./workflow-views";

// Whose decision an `approval` step waits for, in words (workflow-canvas.md, Approval wait:
// "Who is asked"), and the line of a run that waits for it.

type Text = Pick<WorkflowText, "t" | "locale">;

/**
 * Who a step asks, as its definition says it: "Miriam Voss", "Responsible person from “Read
 * the record”", or whoever holds a right. A person the reader may not read is not named.
 */
export function askedWords(
  asks: WorkflowApprovalAsksView,
  names: RecipientNames,
  { t }: Pick<Text, "t">
): string {
  switch (asks.kind) {
    case "user":
      return names.people.get(asks.id) ?? t("workflows.recipients.peopleOne", { count: "1" });
    case "picked":
      return fieldRefWords(asks.ref, { t });
    case "right":
      return t("workflows.approval.holders", { right: asks.right });
  }
}

/** "Waiting for Miriam Voss since 14 October 2026 at 19:48", of a step that asked and waits. */
export function waitingWords(
  { since, user, right }: WorkflowApprovalWaitView,
  { t, locale }: Text
): string {
  const time = formatMoment(since, locale);
  if (right !== undefined) {
    return t("workflows.approval.waitingForHolders", { right: right.action, time });
  }
  return user?.name === undefined
    ? t("workflows.approval.waitingSince", { time })
    : t("workflows.approval.waitingFor", { person: user.name, time });
}

/** The step a waiting run waits at for a decision, where the page holds it. */
export function awaitedApproval(
  stepRuns: readonly WorkflowStepRunView[] | undefined
): WorkflowApprovalWaitView | undefined {
  return stepRuns?.find((stepRun) => stepRun.status === "waiting" && stepRun.approval !== undefined)
    ?.approval;
}
