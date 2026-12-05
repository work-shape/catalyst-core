import { CONNECTABLE_SIGN_INS, type ConnectableSignIn } from "@work-shape/catalyst-core";
import { toolAnswer } from "../../chat/conversation/subject-run";
import { recordOf, textOf } from "./connection-approval-model";
import type { ConnectCard } from "./connection-connect-card-model";
import type { OwnServerProposal } from "./own-server-model";

// "Verknüpf mein Postfach" in any chat (CHAT-CONN-3): the card an agent's call of
// `platform.connections.connect_mine` answers for the one the person chose, read into the card
// the conversation draws for it. Pure. A call that only read the list carries no card and
// stays an ordinary step.

export const CONNECTION_CONNECT_MINE_TOOL_NAME = "platform.connections.connect_mine";

/** What the conversation draws for the person's choice. */
export type ConnectMineCard =
  /**
   * A personal Connection: the Connect card, which signs their own account in. With `signIn`
   * it takes a password (an own mailbox) or a pasted token instead: the card starts no sign-in
   * and opens the person's Connections, where they replace it.
   */
  | { kind: "connection"; card: ConnectCard; signIn?: ConnectableSignIn }
  /** An own-server entry not yet added: the card that opens the add screen beside the chat. */
  | { kind: "own_server"; proposal: OwnServerProposal }
  /**
   * A mailbox of their own: the Connect card that holds its form, under the card's own name.
   * With `server`, on the mail server the operator named, under its label: the form takes only
   * user name and password.
   */
  | { kind: "own_mailbox"; privateChat: boolean; server?: { id: string; label: string } };

/** The card of a completed call, or nothing where it carries none the conversation knows. */
export function readConnectMineCard(result: unknown): ConnectMineCard | undefined {
  const answer = toolAnswer(result);
  const card = recordOf(answer?.card);
  const title = textOf(card?.title);
  if (card === undefined || title === undefined) return undefined;
  // Only an answer that says others read the chat withholds what a private chat gets.
  const privateChat = answer?.privateChat !== false;
  switch (card.kind) {
    case "connection": {
      const name = textOf(card.name);
      const service = textOf(card.service);
      if (name === undefined) return undefined;
      const signIn = CONNECTABLE_SIGN_INS.find((known) => known === card.signIn);
      return {
        kind: "connection",
        card: {
          name,
          title,
          ...(service === undefined ? {} : { service }),
          personal: true,
          state:
            card.state === "connected"
              ? "connected"
              : card.state === "needs_reconnect"
                ? "reconnect"
                : "connect"
        },
        ...(signIn === undefined ? {} : { signIn })
      };
    }
    case "own_server_entry": {
      const entry = textOf(card.entry);
      const url = textOf(card.url);
      if (entry === undefined || url === undefined) return undefined;
      return {
        kind: "own_server",
        proposal: { title, url, entry, ...(privateChat ? {} : { privateChat: false as const }) }
      };
    }
    case "own_mailbox": {
      const server = textOf(card.server);
      return {
        kind: "own_mailbox",
        privateChat,
        ...(server === undefined ? {} : { server: { id: server, label: title } })
      };
    }
    default:
      return undefined;
  }
}

/**
 * Whether a card whose password or token the person replaced on their Connections page now
 * sends their word that it is connected: only where the person's own list said otherwise when
 * the card first read it, so a card drawn anew after that sends nothing.
 */
export function connectedSince(first: string | undefined, now: string | undefined): boolean {
  return first !== undefined && first !== "connected" && now === "connected";
}
