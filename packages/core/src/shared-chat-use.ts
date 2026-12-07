import { SHARED_CHAT_LIMIT_KINDS, SHARED_CHAT_USES } from "@work-shape/catalyst-asset-schemas";

// A person's own Connections in chats others read (SPC-2, connections-and-secrets.md, "Personal
// Connections in shared chats", point 2). Each person chooses per Connection "Erst mir zeigen"
// (the default) or "Nicht verwenden"; an administrator sets an upper limit per catalogue entry
// or per connector type. The stricter of the two holds.

export { SHARED_CHAT_LIMIT_KINDS, SHARED_CHAT_USES };

/** What a person's own Connection may do in a chat others read: show first, or nothing. */
export type SharedChatUse = (typeof SHARED_CHAT_USES)[number];

/** What an administrator's limit is keyed by: the Connection's `service`, or its connector type. */
export type SharedChatLimitKind = (typeof SHARED_CHAT_LIMIT_KINDS)[number];

/** One limit an administrator set. A key without a row has none. */
export interface SharedChatLimit {
  kind: SharedChatLimitKind;
  key: string;
  use: SharedChatUse;
}

/** Who keeps a Connection out of chats others read. */
export type SharedChatSetBy = "person" | "admin";

/** What a limit is looked up by: a Connection's catalogue entry and connector type. */
export interface SharedChatLimitSubject {
  service?: string;
  connectorType: string;
  ownerOnly?: boolean;
}

/**
 * The catalogue entry an administrator's limit may be keyed by. A Connection a person added for
 * themselves (`ownerOnly`) has none: they wrote its `service`, and could pick a laxer entry's
 * limit with it. Its connector type's limit holds.
 */
export function sharedChatServiceOf(connection: SharedChatLimitSubject): string | undefined {
  return connection.ownerOnly === true ? undefined : connection.service;
}

/**
 * The administrator's limit on one Connection: its catalogue entry's, else its connector type's,
 * else "show first".
 */
export function sharedChatLimitOf(
  connection: SharedChatLimitSubject,
  limits: readonly SharedChatLimit[]
): SharedChatUse {
  const of = (kind: SharedChatLimitKind, key: string | undefined) =>
    key === undefined
      ? undefined
      : limits.find((limit) => limit.kind === kind && limit.key === key)?.use;
  return (
    of("service", sharedChatServiceOf(connection)) ??
    of("connector_type", connection.connectorType) ??
    "show_first"
  );
}

/**
 * What holds for one person and Connection in a chat others read: the stricter of the person's
 * choice and the administrator's limit, with who set "not used". Where both did, the
 * administration is named: the person cannot change it.
 */
export function effectiveSharedChatUse(input: {
  person: SharedChatUse;
  connection: SharedChatLimitSubject;
  limits: readonly SharedChatLimit[];
}): { use: "show_first" } | { use: "not_used"; setBy: SharedChatSetBy } {
  if (sharedChatLimitOf(input.connection, input.limits) === "not_used") {
    return { use: "not_used", setBy: "admin" };
  }
  return input.person === "not_used" ? { use: "not_used", setBy: "person" } : { use: "show_first" };
}
