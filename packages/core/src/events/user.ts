import type { JsonObject } from "../json";
import { LEGACY_AUDIT, type PlatformEventDefinition } from "./definition";

const ROLE_CHANGE_PAYLOAD: JsonObject = {
  type: "object",
  additionalProperties: false,
  required: ["roleId"],
  properties: { roleId: { type: "string" }, operationRunId: { type: "string" } }
};

export const userEvents = {
  "user.created": { ...LEGACY_AUDIT, name: "user.created", subject: "user" },
  "user.deleted": { ...LEGACY_AUDIT, name: "user.deleted", subject: "user" },
  "user.deletion_requested": {
    ...LEGACY_AUDIT,
    name: "user.deletion_requested",
    subject: "user"
  },
  "user.deletion_stalled": { ...LEGACY_AUDIT, name: "user.deletion_stalled", subject: "user" },
  "user.identity_deleted": { ...LEGACY_AUDIT, name: "user.identity_deleted", subject: "user" },
  "user.identity_linked": { ...LEGACY_AUDIT, name: "user.identity_linked", subject: "user" },
  "user.identity_upserted": { ...LEGACY_AUDIT, name: "user.identity_upserted", subject: "user" },
  "user.invitation_sent": { ...LEGACY_AUDIT, name: "user.invitation_sent", subject: "user" },
  "user.password_changed": { ...LEGACY_AUDIT, name: "user.password_changed", subject: "user" },
  "user.password_reset": { ...LEGACY_AUDIT, name: "user.password_reset", subject: "user" },
  "user.password_reset_requested": {
    ...LEGACY_AUDIT,
    name: "user.password_reset_requested",
    subject: "user"
  },
  "user.password_sign_in_created": {
    ...LEGACY_AUDIT,
    name: "user.password_sign_in_created",
    subject: "user"
  },
  // A person set, changed or removed their own confirmation setting for one operation (OP-6):
  // the operation and the value, never what any call of it carried.
  "user.operation_setting_changed": {
    name: "user.operation_setting_changed",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  // A person switched one skill of their Personal Workspace on or off for their own chats
  // (SCOPE-MYCHATS): the skill's name and the switch, never its content.
  "user.chat_skill_changed": {
    name: "user.chat_skill_changed",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  // A person switched one of their own Connections on or off for their own chats
  // (PCONN-FOLLOW): the Connection's name and the switch, nothing of its data.
  "user.connection_in_my_chats_changed": {
    name: "user.connection_in_my_chats_changed",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  // A person set one of their own Connections for chats others read (SPC-2): the Connection's
  // name and the choice, nothing of its data.
  "user.connection_in_shared_chats_changed": {
    name: "user.connection_in_shared_chats_changed",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  // Two-factor sign-in (TWO-FACTOR-1): the event and the person, never a secret or a code.
  "user.two_factor_enabled": {
    name: "user.two_factor_enabled",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  "user.two_factor_disabled": {
    name: "user.two_factor_disabled",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  "user.two_factor_backup_codes_regenerated": {
    name: "user.two_factor_backup_codes_regenerated",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  "user.two_factor_backup_code_used": {
    name: "user.two_factor_backup_code_used",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  "user.two_factor_locked": {
    name: "user.two_factor_locked",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  "user.two_factor_reset": {
    name: "user.two_factor_reset",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"]
  },
  // A person accepted the instance's usage notice (USAGE-NOTICE-1): the version, never the text.
  "user.notice_accepted": {
    name: "user.notice_accepted",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["version"],
      properties: { version: { type: "string" } }
    }
  },
  "user.profile_updated": { ...LEGACY_AUDIT, name: "user.profile_updated", subject: "user" },
  "user.updated": { ...LEGACY_AUDIT, name: "user.updated", subject: "user" },
  // A custom role given to a person or taken from them (P30). The person and the role: ids only.
  "user.role_assigned": {
    name: "user.role_assigned",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: ROLE_CHANGE_PAYLOAD
  },
  "user.role_removed": {
    name: "user.role_removed",
    subject: "user",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: ROLE_CHANGE_PAYLOAD
  }
} as const satisfies Record<string, PlatformEventDefinition>;
