import {
  CONNECTABLE_SIGN_INS,
  CONNECTION_PROPOSAL_BINDING_STATES,
  type ConnectableSignIn,
  type ConnectionProposalBindingState,
  type ToolExecutionContext,
  type ToolHandlerResult
} from "@work-shape/catalyst-core";
import { defineTool, toolSuccess, type AnyToolDefinition } from "@work-shape/catalyst-tool-sdk";
import { z } from "zod";
import { CONNECTION_PROPOSE_TOOL_NAME } from "./connection-propose-tool";

// "Verknüpf mein Postfach" in any chat (CHAT-CONN-3): every agent may list what the person of the
// run may connect themself and answer the Connect card of the one they chose. The tool reads only
// the person's own list with their rights and saves nothing: the card signs in, or holds the
// form, and the person's own press is the only write. It never names an account, a host the
// person typed, or a token.

export const CONNECTION_CONNECT_MINE_TOOL_NAME = "platform.connections.connect_mine";

/** The id of the own mailbox (MBX-P) on the list: one new mailbox, however many they have. */
export const OWN_MAILBOX_CONNECTABLE_ID = "own_mailbox";

/**
 * The id of a mailbox on a mail server the operator named, not yet added:
 * `own_mailbox:<server id>`.
 */
export function ownMailboxServerConnectableId(server: string): string {
  return `${OWN_MAILBOX_CONNECTABLE_ID}:${server}`;
}

/** The prefix of an own-server entry's id (PMCP-CAT) not yet added, beside Connection names. */
export const OWN_SERVER_ENTRY_CONNECTABLE_PREFIX = "entry:";

/** Something the person may connect themself, as the list names it. */
export type Connectable =
  /** A personal Connection they may use, an own server or mailbox they added among them. */
  | {
      kind: "connection";
      id: string;
      title: string;
      service?: string;
      state: ConnectionProposalBindingState;
      /** Signed in with a password (an own mailbox) or a pasted token, not in a popup. */
      signIn?: ConnectableSignIn;
    }
  /** An own-server entry they have not added: its card opens the add screen beside the chat. */
  | { kind: "own_server_entry"; id: string; entry: string; title: string; url: string }
  /**
   * A mailbox of their own over IMAP: the card holds its form. With `server`, on the mail
   * server the operator named, titled by its label: the form asks only user name and password.
   */
  | { kind: "own_mailbox"; id: string; title: string; server?: string };

export { CONNECTABLE_SIGN_INS, type ConnectableSignIn };

/** What the person of a call may connect, and whether no one but them reads the chat. */
export interface ConnectableSource {
  /** Nothing where the run may not offer the person's own: not their own run in a chat. */
  of(
    context: ToolExecutionContext
  ): Promise<{ connectables: Connectable[]; privateChat: boolean } | undefined>;
}

const inputSchema = z.strictObject({
  connect: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "The id of one item of the list, to show its Connect card. Leave it out to read the list."
    )
});

const stateSchema = z.enum(CONNECTION_PROPOSAL_BINDING_STATES);

/** The list as the agent reads it: no address, no account. */
const listedSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(["connection", "own_server_entry", "own_mailbox"]),
  state: stateSchema
});

/** The card the chat draws for the item chosen. */
const cardSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("connection"),
    name: z.string(),
    title: z.string(),
    service: z.string().optional(),
    state: stateSchema,
    signIn: z.enum(CONNECTABLE_SIGN_INS).optional()
  }),
  z.object({
    kind: z.literal("own_server_entry"),
    entry: z.string(),
    title: z.string(),
    url: z.string()
  }),
  z.object({ kind: z.literal("own_mailbox"), title: z.string(), server: z.string().optional() })
]);

const outputSchema = z.object({
  connectable: z.array(listedSchema),
  card: cardSchema.optional(),
  /** No one but the person reads the chat; where others do, `note` says what to tell them. */
  privateChat: z.boolean(),
  note: z.string().optional()
});

type Output = z.infer<typeof outputSchema>;

/** What the answer tells the agent in a chat others read, as PMCP-CHAT-2 and SPC-2. */
const SHARED_CHAT_NOTE =
  "Others read this chat. Once connected, you use the person's own connection here too wherever its tools are offered to you: what you read from it is shown to them alone until they share it, and steps that bring nothing back, such as saving a draft, wait for them to confirm each. Only where they or the administration turned it off for shared chats are its tools missing here; then say in one sentence that it works in their private chats.";

const NOT_OFFERED =
  "A person connects their own account only in a chat they started this turn in themselves. Tell them to ask you in their own chat.";

/** The tool any agent shows a person's Connect card with. Offered where `connections` is on. */
export function createConnectionConnectMineTool(input: {
  source: ConnectableSource;
}): AnyToolDefinition {
  return defineTool({
    name: CONNECTION_CONNECT_MINE_TOOL_NAME,
    title: { en: "Connect your own", de: "Eigenes verbinden" },
    summary: {
      en: "Lists what the person may connect themself and shows the Connect card of one.",
      de: "Listet, was die Person selbst verbinden darf, und zeigt die Verbinden-Karte für eins."
    },
    group: "platform",
    icon: "connection",
    effect: "reading",
    description: [
      "When the person asks to connect their own account, mailbox or service (such as 'verknüpf mein Postfach', 'connect my Dropbox'), call this tool and show its card: it is the only way. Call it without connect to read what they may connect, each with an id, a name and whether it is connected; then call it again with connect set to the id they mean, which shows the Connect card in the chat. Ask which one only where the list leaves it open. A mailbox the administration set up is listed under its own name (kind 'own_mailbox' with an id 'own_mailbox:<server>'): for 'my mailbox' take that one, whose card asks only user name and password.",
      "Never ask for a password, key, token or server in chat, and never tell them to go to Settings: the card signs them in or holds the form, and their word that it is connected comes as their next message. Before you say something is not connected, call this tool without connect: its list says whether it is.",
      `Something not on the list: a remote MCP server of their own goes through ${CONNECTION_PROPOSE_TOOL_NAME} in mode 'own_server' where you have it; anything else an administrator sets up for everyone, so say that in one sentence.`
    ].join(" "),
    inputSchema,
    outputSchema,
    async execute(call, context): Promise<ToolHandlerResult<Output>> {
      const found = await input.source.of(context);
      const auditSummary = {
        action: CONNECTION_CONNECT_MINE_TOOL_NAME,
        metadata: { chosen: call.connect !== undefined }
      };
      if (found === undefined) {
        return {
          status: "failed",
          error: { code: "not_allowed", message: NOT_OFFERED },
          auditSummary
        };
      }
      const connectable = found.connectables.map(listedOf);
      const where = found.privateChat
        ? { privateChat: true }
        : { privateChat: false, note: SHARED_CHAT_NOTE };
      if (call.connect === undefined) {
        return toolSuccess<Output>({ connectable, ...where }, { auditSummary });
      }
      const chosen = found.connectables.find((item) => item.id === call.connect);
      if (chosen === undefined) {
        const ids = connectable.map((item) => `'${item.id}'`).join(", ");
        return {
          status: "failed",
          error: {
            code: "validation_failed",
            message: `The person may connect nothing of that id. ${
              ids === "" ? "They may connect nothing themself" : `Their ids: ${ids}`
            }.`
          },
          auditSummary
        };
      }
      return toolSuccess<Output>(
        { connectable, card: cardOf(chosen), ...where },
        // The kind only: the id of an own server or mailbox is no part of an audit record.
        { auditSummary: { ...auditSummary, metadata: { chosen: true, kind: chosen.kind } } }
      );
    }
  });
}

function listedOf(item: Connectable): z.infer<typeof listedSchema> {
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    state: item.kind === "connection" ? item.state : "not_connected"
  };
}

function cardOf(item: Connectable): z.infer<typeof cardSchema> {
  switch (item.kind) {
    case "connection":
      return {
        kind: "connection",
        name: item.id,
        title: item.title,
        ...(item.service === undefined ? {} : { service: item.service }),
        state: item.state,
        ...(item.signIn === undefined ? {} : { signIn: item.signIn })
      };
    case "own_server_entry":
      return { kind: "own_server_entry", entry: item.entry, title: item.title, url: item.url };
    case "own_mailbox":
      return {
        kind: "own_mailbox",
        title: item.title,
        ...(item.server === undefined ? {} : { server: item.server })
      };
  }
}
