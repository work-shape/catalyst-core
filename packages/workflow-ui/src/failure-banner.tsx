import { Banner, Disclosure, DisclosureContent, DisclosureTrigger } from "@work-shape/catalyst-ui";
import { failureAdvice, happenedText } from "./workflow-model";
import type { FailureNames, WorkflowFailure } from "./workflow-views";
import { useWorkflowUi } from "./workflow-text";

/**
 * Why a step or a run failed: what happened, what the reader can do about it, and behind a
 * fold what the instance wrote. Contract need C5: until a failure carries its own sentence,
 * the sentence is the one of its reason, with the account and the Connection the screen knows.
 */
export function FailureBanner({
  failure,
  account,
  connection
}: { failure: WorkflowFailure } & FailureNames) {
  const text = useWorkflowUi();
  const { t } = text;
  const administers = text.administersAccounts === true;
  const names = { account, connection };
  return (
    <Banner tone="danger" layout="inline">
      <p data-failure-happened="">{happenedText(failure, text, names)}</p>
      <p data-failure-advice="">{failureAdvice(failure, t, { ...names, administers })}</p>
      <Disclosure className="mt-1">
        <DisclosureTrigger>{t("workflows.technicalDetails")}</DisclosureTrigger>
        <DisclosureContent>{failure.detail}</DisclosureContent>
      </Disclosure>
    </Banner>
  );
}
