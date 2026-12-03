import { PERSONAL_CONNECTIONS_MAX } from "@work-shape/catalyst-core";
import type { AgentFormState } from "./asset-form-model";
import type { ConnectionToolsRead } from "./connection-tools";

// The agent setting "Persönliche Verbindungen" (PCONN-FOLLOW), without React: which of its
// person's own connected Connections an agent lets into that person's private chats. The form
// holds the agent field as it is stored (`all`, `none` or the names); these read the three
// choices from it and write them back. A person's own MCP servers are not part of it: they
// follow `ownServers`.

type Setting = AgentFormState["personalConnections"];

/** The three choices of the setting: Alle, Keine, Ausgewählte. */
export const PERSONAL_CONNECTIONS_MODES = ["all", "none", "selected"] as const;
export type PersonalConnectionsMode = (typeof PERSONAL_CONNECTIONS_MODES)[number];

export function personalConnectionsMode(setting: Setting): PersonalConnectionsMode {
  return typeof setting === "string" ? setting : "selected";
}

/** A personal Connection of the instance, as the setting offers it. */
export interface PersonalConnectionOffer {
  name: string;
  title: string;
}

/**
 * The instance's personal Connections an agent can name: those of the Connections' tools the
 * reader may read where each person uses their own account, without the reader's own servers.
 * Nothing until the tools are read.
 */
export function offeredPersonalConnections(
  read: ConnectionToolsRead,
  ownServerNames: ReadonlySet<string> = new Set()
): PersonalConnectionOffer[] | undefined {
  if (read.status !== "ready") return undefined;
  return read.connections
    .filter((connection) => connection.personal === true && !ownServerNames.has(connection.name))
    .map(({ name, title }) => ({ name, title: title.trim() || name }));
}

/**
 * The setting after a choice. Ausgewählte starts from what the agent let in before: every
 * Connection on offer after Alle, none after Keine. A list the agent holds is kept.
 */
export function withPersonalConnectionsMode(
  setting: Setting,
  mode: PersonalConnectionsMode,
  offered: readonly PersonalConnectionOffer[] = []
): Setting {
  if (mode !== "selected") return mode;
  if (typeof setting !== "string") return setting;
  return setting === "all"
    ? offered.slice(0, PERSONAL_CONNECTIONS_MAX).map((offer) => offer.name)
    : [];
}

/** One check box of Ausgewählte. */
export interface PersonalConnectionChoice extends PersonalConnectionOffer {
  checked: boolean;
  /** The agent names it and the instance offers no such personal Connection (any more). */
  missing: boolean;
}

/**
 * The check boxes of Ausgewählte: the Connections on offer, then the names the agent holds
 * that are not among them, which stay until the reader removes them.
 */
export function personalConnectionChoices(
  setting: Setting,
  offered: readonly PersonalConnectionOffer[] | undefined
): PersonalConnectionChoice[] {
  if (typeof setting === "string") return [];
  const known = offered ?? [];
  const names = new Set(known.map((offer) => offer.name));
  return [
    ...known.map((offer) => ({
      ...offer,
      checked: setting.includes(offer.name),
      missing: false
    })),
    ...setting
      .filter((name) => !names.has(name))
      // What is not read yet is not judged.
      .map((name) => ({ name, title: name, checked: true, missing: offered !== undefined }))
  ];
}

/** Ausgewählte with one Connection ticked or not. The other choices are left as they are. */
export function togglePersonalConnection(
  setting: Setting,
  name: string,
  checked: boolean
): Setting {
  if (typeof setting === "string") return setting;
  const rest = setting.filter((candidate) => candidate !== name);
  return checked ? [...rest, name] : rest;
}
