import { INSTANCE_TARGET_KINDS } from "../conversation";
import { CONVERSATION_SHARE_REFUSALS } from "../conversation-people";
import { LEGACY_AUDIT, type PlatformEventDefinition } from "./definition";

export const conversationEvents = {
  "conversation.cleanup_completed": {
    ...LEGACY_AUDIT,
    name: "conversation.cleanup_completed",
    subject: "conversation"
  },
  "conversation.cleanup_failed": {
    ...LEGACY_AUDIT,
    name: "conversation.cleanup_failed",
    subject: "conversation"
  },
  "conversation.created": {
    ...LEGACY_AUDIT,
    name: "conversation.created",
    subject: "conversation"
  },
  // A person added a Data Store to a conversation for reading (STORE-USE-1): their own store
  // at their agent's call, or another store by their click on the card. Ids only: no name, no
  // row, no answer.
  "conversation.data_store_added": {
    name: "conversation.data_store_added",
    subject: "conversation",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["storeAssetId", "by"],
      properties: {
        storeAssetId: { type: "string" },
        by: { type: "string", enum: ["own_store", "card"] },
        confirmsToolCallId: { type: "string" },
        operationRunId: { type: "string" }
      }
    }
  },
  "conversation.deleted": {
    ...LEGACY_AUDIT,
    name: "conversation.deleted",
    subject: "conversation"
  },
  // A first save in a conversation started under Studio's scope "Instance" was refused: the
  // person may not create the kind for the instance (studio-chat-entry.md, section 4a). The
  // subject is the conversation. The metadata names the kind only: no name, no config.
  "conversation.instance_create_refused": {
    name: "conversation.instance_create_refused",
    subject: "conversation",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["kind"],
      properties: {
        kind: { type: "string", enum: [...INSTANCE_TARGET_KINDS] },
        operationRunId: { type: "string" }
      }
    }
  },
  "conversation.moved": { ...LEGACY_AUDIT, name: "conversation.moved", subject: "conversation" },
  // A conversation was put into a project of its workspace or taken out (PRJ-1). Ids and
  // visibilities only: never a title.
  // The creator named a member of the chat's workspace on their private chat, or was refused
  // (CHAT-SHARE). Ids only: never the title, a name or an email.
  "conversation.person_added": {
    name: "conversation.person_added",
    subject: "conversation",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["workspaceId", "personId"],
      properties: {
        workspaceId: { type: "string" },
        personId: { type: "string" },
        /** The person is outside the chat's workspace (CHAT-SHARE-6). */
        outside: { type: "boolean" },
        reason: { type: "string", enum: [...CONVERSATION_SHARE_REFUSALS] }
      }
    }
  },
  // A named person lost a private chat: its creator removed them, they left, their membership
  // of its workspace ended, or the chat moved to another workspace. Ids only.
  "conversation.person_removed": {
    name: "conversation.person_removed",
    subject: "conversation",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["personId", "reason"],
      properties: {
        personId: { type: "string" },
        reason: { type: "string", enum: ["removed", "left", "membership_ended", "moved"] }
      }
    }
  },
  // The sender of a private part (SPC-3) shared it with everyone who reads the chat, or it was
  // discarded: by them, or by the system as their access ended or their account went. Ids only:
  // never text, a Connection, a tool or a result.
  "conversation.private_part_shared": {
    name: "conversation.private_part_shared",
    subject: "conversation",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["workspaceId", "runId", "partId"],
      properties: {
        workspaceId: { type: "string" },
        runId: { type: "string" },
        partId: { type: "string" }
      }
    }
  },
  "conversation.private_part_discarded": {
    name: "conversation.private_part_discarded",
    subject: "conversation",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["workspaceId", "runId", "partId"],
      properties: {
        workspaceId: { type: "string" },
        runId: { type: "string" },
        partId: { type: "string" },
        /** Set where the system discarded it. */
        reason: { type: "string", enum: ["access_ended", "account_deleted"] }
      }
    }
  },
  "conversation.project_set": {
    name: "conversation.project_set",
    subject: "conversation",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["visibility"],
      properties: {
        fromProjectId: { type: "string" },
        toProjectId: { type: "string" },
        previousVisibility: { type: "string", enum: ["workspace", "private"] },
        visibility: { type: "string", enum: ["workspace", "private"] },
        operationRunId: { type: "string" }
      }
    }
  },
  "conversation.renamed": {
    ...LEGACY_AUDIT,
    name: "conversation.renamed",
    subject: "conversation"
  },
  "conversation.retention_expiration_failed": {
    ...LEGACY_AUDIT,
    name: "conversation.retention_expiration_failed",
    subject: "conversation"
  },
  "conversation.retention_expired": {
    ...LEGACY_AUDIT,
    name: "conversation.retention_expired",
    subject: "conversation"
  },
  "conversation.subject_opened": {
    ...LEGACY_AUDIT,
    name: "conversation.subject_opened",
    subject: "conversation"
  },
  "conversation.title_generated": {
    ...LEGACY_AUDIT,
    name: "conversation.title_generated",
    subject: "conversation"
  },
  "conversation.title_generation_failed": {
    ...LEGACY_AUDIT,
    name: "conversation.title_generation_failed",
    subject: "conversation"
  }
} as const satisfies Record<string, PlatformEventDefinition>;
