import type { ComponentProps, ReactNode } from "react";
import {
  RunStateBadge as StateBadge,
  TestRunBadge as TestBadge,
  WorkflowUiProvider,
  type WorkflowSurroundings
} from "@work-shape/catalyst-workflow-ui/internal";
import { MarkdownArtifact } from "../../chat/markdown/markdown-text";
import { useTranslation } from "../../shared/i18n";
import { failureHappened } from "./workflow-model";
import { useWorkflowsHost } from "./workflows-host";

const renderMarkdown: WorkflowSurroundings["renderMarkdown"] = (markdown) => (
  <MarkdownArtifact>{markdown}</MarkdownArtifact>
);

/** The interface's language, and what its Workflows area knows, for the parts of the package. */
export function WorkflowUi({ children }: { children: ReactNode }) {
  const { locale, t } = useTranslation();
  const host = useWorkflowsHost();
  return (
    <WorkflowUiProvider
      locale={locale}
      recipients={host?.recipients}
      brand={host?.brand}
      instanceTimeZone={host?.instanceTimeZone}
      administersAccounts={host?.rights.administersAccounts}
      describeFailure={(failure, names) => failureHappened(failure, t, names)}
      renderMarkdown={renderMarkdown}
    >
      {children}
    </WorkflowUiProvider>
  );
}

/** The state of a run as its badge, in the interface's language. */
export function RunStateBadge(props: ComponentProps<typeof StateBadge>) {
  return (
    <WorkflowUiProvider locale={useTranslation().locale}>
      <StateBadge {...props} />
    </WorkflowUiProvider>
  );
}

/** Marks a test run, in the interface's language. */
export function TestRunBadge(props: ComponentProps<typeof TestBadge>) {
  return (
    <WorkflowUiProvider locale={useTranslation().locale}>
      <TestBadge {...props} />
    </WorkflowUiProvider>
  );
}
