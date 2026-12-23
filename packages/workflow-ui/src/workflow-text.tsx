import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { LocaleCode } from "@work-shape/catalyst-api-client";
import { workflowMessages, type WorkflowMessageKey } from "./messages";
import type {
  FailureNames,
  InstanceTimeZone,
  RecipientNames,
  WorkflowFailure
} from "./workflow-views";

export const NO_RECIPIENT_NAMES: RecipientNames = { people: new Map(), workspaces: new Map() };

/** The messages and the formats of one language. */
export interface WorkflowText {
  locale: LocaleCode;
  t(key: WorkflowMessageKey, values?: Record<string, string | number>): string;
  /** The host's own sentence for what happened, where it has a more exact one. */
  describeFailure?: ((failure: WorkflowFailure, names: FailureNames) => string) | undefined;
}

/** The package's own messages in one language. */
export function workflowText(locale: LocaleCode): WorkflowText {
  return {
    locale,
    t: (key, values = {}) =>
      Object.entries(values).reduce(
        // A function as the replacement keeps "$&" in a value as plain text.
        (message, [name, value]) => message.replaceAll(`{${name}}`, () => String(value)),
        workflowMessages[locale][key]
      )
  };
}

/** What a host may know beside the run, each part optional: without it the view says less. */
export interface WorkflowSurroundings {
  /** The names the reader may read of the people and workspaces a step reaches. */
  recipients?: RecipientNames | undefined;
  /** The instance's name and logo, which frame the e-mails a Workflow sends. */
  brand?: { name: string; logoUrl?: string; logoUrlDark?: string } | undefined;
  /** The instance's zone, for a schedule saved without one of its own. */
  instanceTimeZone?: InstanceTimeZone | undefined;
  /** The reader administers technical accounts: advice names the place, not an administrator. */
  administersAccounts?: boolean | undefined;
  describeFailure?: WorkflowText["describeFailure"];
  /** Draws the Markdown body of a sent e-mail. Without it the body stands as its text. */
  renderMarkdown?: ((markdown: string) => ReactNode) | undefined;
}

interface WorkflowUiValue extends WorkflowText, WorkflowSurroundings {
  recipients: RecipientNames;
}

const WorkflowUiContext = createContext<WorkflowUiValue>({
  ...workflowText("en"),
  recipients: NO_RECIPIENT_NAMES
});

/** The language and the surroundings of every part of the package below it. */
export function WorkflowUiProvider({
  locale,
  recipients,
  brand,
  instanceTimeZone,
  administersAccounts,
  describeFailure,
  renderMarkdown,
  children
}: WorkflowSurroundings & { locale: LocaleCode; children: ReactNode }) {
  const value = useMemo<WorkflowUiValue>(
    () => ({
      ...workflowText(locale),
      recipients: recipients ?? NO_RECIPIENT_NAMES,
      brand,
      instanceTimeZone,
      administersAccounts,
      describeFailure,
      renderMarkdown
    }),
    [
      locale,
      recipients,
      brand,
      instanceTimeZone,
      administersAccounts,
      describeFailure,
      renderMarkdown
    ]
  );
  return <WorkflowUiContext.Provider value={value}>{children}</WorkflowUiContext.Provider>;
}

export function useWorkflowUi(): WorkflowUiValue {
  return useContext(WorkflowUiContext);
}
