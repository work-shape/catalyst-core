import { OWN_MAILBOX_CONNECTOR_TYPE } from "@work-shape/catalyst-core";
import type { TranslationKey } from "../../shared/i18n/translations";
import { connectionOperationOfTool } from "../../shared/connection-facts";

/**
 * The words of an operation a Connector type of the platform defines, where the interface
 * knows them: a call that changes says in one sentence what it did ("Speichert einen Entwurf
 * in Firmenpostfach"), and its confirmation asks for it by `title`; a read names what it read.
 * An operation the interface does not know is named from its id.
 */
type OperationWords =
  | {
      sentences: Record<"running" | "completed" | "failed", TranslationKey>;
      title: TranslationKey;
    }
  | { object: TranslationKey };

/** By Connector type, then by operation. Each sentence and title takes `{name}`. */
const OPERATION_WORDS: Record<string, Record<string, OperationWords>> = {
  // A mailbox over IMAP, a person's own or a shared one.
  [OWN_MAILBOX_CONNECTOR_TYPE]: {
    list_folders: { object: "mailboxOperation.folders" },
    search_messages: { object: "mailboxOperation.messages" },
    get_message: { object: "mailboxOperation.message" },
    save_attachments: { object: "mailboxOperation.attachments" },
    create_draft: changing("createDraft"),
    move_message: changing("moveMessage"),
    mark_read: changing("markRead"),
    flag_messages: changing("flagMessages"),
    create_folder: changing("createFolder")
  }
};

function changing(
  operation: "createDraft" | "moveMessage" | "markRead" | "flagMessages" | "createFolder"
): OperationWords {
  return {
    sentences: {
      running: `mailboxOperation.${operation}.running`,
      completed: `mailboxOperation.${operation}.completed`,
      failed: `mailboxOperation.${operation}.failed`
    },
    title: `mailboxOperation.${operation}.title`
  };
}

/** The words of the operation a tool call of a Connection of this type stands for, if known. */
export function connectionOperationWords(
  connectorType: string | undefined,
  toolName: string
): OperationWords | undefined {
  const operation = connectionOperationOfTool(toolName);
  if (connectorType === undefined || operation === undefined) return undefined;
  return OPERATION_WORDS[connectorType]?.[operation];
}
