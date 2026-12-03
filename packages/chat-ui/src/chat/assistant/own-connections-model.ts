import type { PersonalConnections, SafeConfig } from "@work-shape/catalyst-api-client";
import { personalConnectionLetIn } from "@work-shape/catalyst-core";

// The composer's switch of the person's own Connections (PCONN-FOLLOW): in a chat only they
// read, every Connection they connected is offered to the agent, and they switch one off for
// this chat. The instance decides what a run is offered; this decides what the switch lists.

type PersonalConnection = PersonalConnections["connections"][number];
type AgentPersonalConnections = SafeConfig["agents"][number]["personalConnections"];

/** One of the person's own connected Connections, as the composer's switch lists it. */
export interface OwnConnectionRow {
  /** The Connection's name, as the chat's list of those switched off holds it. */
  name: string;
  title: string;
  /** The service behind it by the name people read, where the Connection names one. */
  serviceTitle?: PersonalConnection["serviceTitle"];
  mark?: PersonalConnection["mark"];
  /** The account the person connected, where the service names it. */
  account?: string;
  /** Not switched off for this chat. */
  on: boolean;
}

/**
 * The Connections the switch lists: those the person connected, sign-ins and their own MCP
 * servers alike, that the chat's agent lets in, each on unless the chat holds it switched off.
 * An agent's `personalConnections` governs the sign-ins; a person's own server follows the
 * agent's own field, so it is listed while it is switched on.
 */
export function ownConnectionRows(input: {
  connections: readonly PersonalConnection[] | undefined;
  /** The chat's agent's `personalConnections`; missing means all. */
  agent: AgentPersonalConnections;
  /** The names the chat holds switched off. */
  off: readonly string[];
}): OwnConnectionRow[] {
  return (input.connections ?? [])
    .filter(
      (connection) =>
        connection.state === "connected" &&
        (connection.ownServer === undefined
          ? personalConnectionLetIn(input.agent, connection.name)
          : connection.ownServer.enabled)
    )
    .map((connection) => ({
      name: connection.name,
      title: connection.title.trim() || connection.name,
      ...(connection.serviceTitle === undefined ? {} : { serviceTitle: connection.serviceTitle }),
      ...(connection.mark === undefined ? {} : { mark: connection.mark }),
      ...(connection.account === undefined ? {} : { account: connection.account }),
      on: !input.off.includes(connection.name)
    }));
}

/**
 * The chat's list after one Connection is switched: a name the switch does not list, such as a
 * Connection the agent picked meanwhile does not let in, stays as it was.
 */
export function withOwnConnectionSwitched(
  off: readonly string[],
  name: string,
  on: boolean
): string[] {
  const others = off.filter((candidate) => candidate !== name);
  return on ? others : [...others, name];
}
