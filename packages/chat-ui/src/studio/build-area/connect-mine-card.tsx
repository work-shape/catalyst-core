import { useEffect, useRef, useState } from "react";
import type { ConnectableSignIn } from "@work-shape/catalyst-core";
import { Mail } from "lucide-react";
import { Button, FormNotice, IconTile } from "@work-shape/catalyst-ui";
import { usePersonalConnectionsQuery } from "../../shared/api/personal-connections";
import { useTranslation } from "../../shared/i18n";
import { connectedSince, type ConnectMineCard } from "./connect-mine-card-model";
import { ConnectionConnectCard, ConnectionConnectCardView } from "./connection-connect-card";
import { withOwnSignIn, type ConnectCard } from "./connection-connect-card-model";
import { personalViewOf } from "./connection-people-model";
import { useConnectionDraftHost, type ConnectionDraftHost } from "./connection-draft-host";
import { OwnMailboxFields, useOwnMailboxAdd } from "./own-mailbox-add";
import {
  ownMailboxAllOperations,
  ownMailboxServerDraft,
  type OwnMailboxDraft,
  type OwnMailboxOperation,
  type OwnMailboxServer
} from "./own-mailbox-model";
import { OwnServerProposalCard } from "./own-server-proposal-card";

// The card of what a person asked any agent to connect for themself (CHAT-CONN-3): the Connect
// card of a personal Connection, the card of an own-server entry, or the Connect card that
// holds the form of their own mailbox. Only the person whose message the run answered gets a
// button; anyone else who reads the chat sees what was offered.

export function ConnectMineCardPart({
  card,
  toolCallId
}: {
  card: ConnectMineCard;
  /** The call that answered it: whose run it is decides who gets the buttons. */
  toolCallId: string;
}) {
  const { t } = useTranslation();
  const host = useConnectionDraftHost();
  if (card.kind === "own_server") {
    return <OwnServerProposalCard proposal={card.proposal} toolCallId={toolCallId} />;
  }
  // The run's person where the thread knows the run, else the person who started the chat.
  const mine = host !== undefined && (host.ownsCall?.(toolCallId) ?? host.ownsConversation);
  if (card.kind === "connection" && mine && card.signIn === undefined) {
    return <ConnectionConnectCard card={card.card} />;
  }
  return (
    <div className="chat-tool-part my-3 max-w-3xl" data-testid="tool-call-card">
      {card.kind === "connection" && mine && card.signIn !== undefined ? (
        <SecretConnectCard
          host={host}
          card={card.card}
          signIn={card.signIn}
          toolCallId={toolCallId}
        />
      ) : card.kind === "connection" ? (
        <ConnectionConnectCardView
          title={card.card.title}
          name={card.card.name}
          {...(card.card.service === undefined ? {} : { service: card.card.service })}
          state={card.card.state === "connected" ? "connect" : card.card.state}
          text={t("connectionCreate.connectMineReader")}
        />
      ) : mine ? (
        <OwnMailboxConnectCard
          host={host}
          privateChat={card.privateChat}
          toolCallId={toolCallId}
          {...(card.server === undefined ? {} : { server: card.server })}
        />
      ) : (
        <ConnectionConnectCardView
          title={card.server?.label ?? t("ownMailbox.cardName")}
          name=""
          state="connect"
          mark={<MailboxMark />}
          text={t("connectionCreate.connectMineReader")}
        />
      )}
    </div>
  );
}

/**
 * The card of a Connection that takes a password or a pasted token: no sign-in starts here.
 * Its button opens the person's Connections beside the chat, where they replace it; once the
 * person's own list says it is connected, the card says so.
 */
function SecretConnectCard({
  host,
  card,
  signIn,
  toolCallId
}: {
  host: ConnectionDraftHost;
  card: ConnectCard;
  signIn: ConnectableSignIn;
  toolCallId: string;
}) {
  const { t } = useTranslation();
  const mine = usePersonalConnectionsQuery({});
  const own = mine.data?.connections.find((connection) => connection.name === card.name);
  // Once the person replaced it on their Connections page, their word goes to the agent once.
  const first = useRef<string | undefined>(undefined);
  const ownState = own?.state;
  useEffect(() => {
    if (ownState === undefined) return;
    first.current ??= ownState;
    if (!connectedSince(first.current, ownState) || told.has(toolCallId)) return;
    told.add(toolCallId);
    host
      .tell?.(t("connectionCreate.connectCardTold", { title: card.title }))
      .catch(() => undefined);
  }, [ownState, toolCallId, host, t, card.title]);
  const shown = withOwnSignIn(card, own ? personalViewOf(own) : mine.data ? "unusable" : undefined);
  const service = card.service ?? own?.service;
  const open = host.openMyConnections;
  return (
    <ConnectionConnectCardView
      title={card.title}
      name={card.name}
      {...(service ? { service } : {})}
      {...(signIn === "password" ? { mark: <MailboxMark /> } : {})}
      state={shown.state}
      unusable={shown.unusable === true}
      {...(own?.state === "connected" && own.account ? { account: own.account } : {})}
      {...(shown.state === "connect" || shown.state === "reconnect"
        ? {
            // "neu" only where a password or token was set before and refused since.
            text: t(
              shown.state === "reconnect"
                ? signIn === "password"
                  ? "connectionCreate.connectMinePassword"
                  : "connectionCreate.connectMineToken"
                : signIn === "password"
                  ? "connectionCreate.connectMinePasswordFirst"
                  : "connectionCreate.connectMineTokenFirst"
            ),
            action: open ? (
              <Button size="sm" data-connect-mine-open={signIn} onClick={() => open()}>
                {t("ownServers.proposalOpen")}
              </Button>
            ) : null
          }
        : {})}
    />
  );
}

function MailboxMark() {
  return (
    <IconTile>
      <Mail aria-hidden="true" />
    </IconTile>
  );
}

/** A mailbox a card added: its id, its name and the account it signs in with. */
interface AddedMailbox {
  name: string;
  title: string;
  account?: string | undefined;
}

/**
 * What a card keeps while the thread draws it anew, as it does when a run ends: whether its
 * form is open, what was typed that is no secret, and the mailbox it added. Never the password.
 */
interface KeptCard {
  open: boolean;
  fields?: Pick<OwnMailboxDraft, "host" | "username" | "port">;
  added?: AddedMailbox;
}
const kept = new Map<string, KeptCard>();

/** The calls whose card sent the person's word that a replaced secret works: once each. */
const told = new Set<string>();

/**
 * The Connect card of a person's own mailbox: "Verbinden" opens the form of server, user name
 * and password in the card. Once the mail server took the login, the card says which account
 * is connected and sends the person's word, so the agent carries on. The password goes from
 * the form's own state to the add's one call and never into a message.
 */
function OwnMailboxConnectCard({
  host,
  privateChat,
  toolCallId,
  server
}: {
  host: ConnectionDraftHost;
  /** Others read the chat: only the person sees what their agents read from the mailbox (SPC). */
  privateChat: boolean;
  toolCallId: string;
  /** The mail server the operator named, where the card is for one. */
  server?: { id: string; label: string };
}) {
  const { t } = useTranslation();
  const [card, setCard] = useState<KeptCard>(() => kept.get(toolCallId) ?? { open: false });
  const keep = (next: KeptCard) => {
    kept.set(toolCallId, next);
    setCard(next);
  };
  const query = usePersonalConnectionsQuery({});
  // A mailbox on the named server the person connected since, here or on their page.
  const onServer =
    server === undefined
      ? undefined
      : query.data?.connections.find(
          (row) => row.ownServer?.server === server.id && row.state === "connected"
        );
  const added =
    card.added ??
    (onServer === undefined
      ? undefined
      : { name: onServer.name, title: server?.label ?? onServer.title, account: onServer.account });
  if (added) {
    return (
      <ConnectionConnectCardView
        title={added.title}
        name={added.name}
        state="connected"
        {...(added.account === undefined ? {} : { account: added.account })}
        mark={<MailboxMark />}
      />
    );
  }
  const operations = query.data?.ownMailboxes?.operations;
  // Where the person's list names the server, its host and port are fixed.
  const preset =
    server === undefined
      ? undefined
      : query.data?.ownMailboxes?.servers?.find((candidate) => candidate.id === server.id);
  // The server is the administration's to name: the form types one only for whoever the list
  // offers any other server, and a card of a named server never falls back to a typed one.
  const offered =
    query.data === undefined
      ? undefined
      : server === undefined
        ? query.data.ownMailboxes?.otherServers === true
        : preset !== undefined;
  return (
    <ConnectionConnectCardView
      title={server?.label ?? t("ownMailbox.cardName")}
      name=""
      state="connect"
      mark={<MailboxMark />}
      text={t(offered === false ? "ownMailbox.serverFixed" : "ownMailbox.intro")}
      action={
        card.open || offered !== true ? null : (
          <Button size="sm" data-own-mailbox-card-open="" onClick={() => keep({ open: true })}>
            {t("personalConnections.connect")}
          </Button>
        )
      }
    >
      {card.open && offered === true ? (
        <OwnMailboxCardForm
          key={preset?.id ?? "any"}
          host={host}
          server={preset}
          operations={operations}
          initial={card.fields}
          privateChat={privateChat}
          onFields={(fields) => kept.set(toolCallId, { open: true, fields })}
          onCancel={() => keep({ open: false })}
          onAdded={(added) => {
            keep({ open: false, added });
            // Told only where the mailbox works: the person's word, sent as theirs.
            if (privateChat) {
              host
                .tell?.(t("connectionCreate.connectCardTold", { title: added.title }))
                .catch(() => undefined);
            }
          }}
        />
      ) : null}
    </ConnectionConnectCardView>
  );
}

/**
 * The form in the card. It adds the mailbox with every operation, named after its host, or
 * after the label of the named server it is on.
 */
function OwnMailboxCardForm({
  host,
  server,
  operations,
  initial,
  privateChat,
  onFields,
  onCancel,
  onAdded
}: {
  host: ConnectionDraftHost;
  /** The named server the mailbox is on: only user name and password are typed. */
  server: OwnMailboxServer | undefined;
  /** The mailbox's operations, once the person's list is read. */
  operations: readonly OwnMailboxOperation[] | undefined;
  initial: KeptCard["fields"];
  privateChat: boolean;
  onFields(fields: NonNullable<KeptCard["fields"]>): void;
  onCancel(): void;
  onAdded(added: AddedMailbox): void;
}) {
  const { t } = useTranslation();
  const add = useOwnMailboxAdd(
    { apiBaseUrl: host.apiBaseUrl, client: host.client },
    server === undefined
      ? initial
      : {
          ...ownMailboxServerDraft(server),
          ...(initial?.username ? { username: initial.username } : {})
        }
  );
  const { username } = add.draft;
  /** The card keeps what is typed that is no secret. */
  const typed: typeof add = {
    ...add,
    change(field, value) {
      add.change(field, value);
      const { host: server, port } = add.draft;
      if (field !== "password") onFields({ host: server, username, port, [field]: value });
    }
  };

  const connect = async () => {
    if (operations === undefined || !(await add.connect())) return;
    const title = server?.label ?? add.host;
    const name = await add.finish({ title, chosen: ownMailboxAllOperations(operations) });
    // Logged in but not saved with its tools: it goes again, and the next try starts afresh.
    if (name === undefined) await add.discard();
    else onAdded({ name, title, account: username.trim() });
  };

  return (
    <form
      className="grid min-w-0 gap-4 border-t pt-3"
      data-own-mailbox-card-form=""
      onSubmit={(event) => {
        event.preventDefault();
        connect().catch(() => undefined);
      }}
    >
      <OwnMailboxFields add={typed} server={server} />
      {add.problem ? (
        <FormNotice tone="error" data-own-mailbox-problem="">
          {add.problem}
        </FormNotice>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          type="submit"
          size="sm"
          loading={add.busy}
          disabled={operations === undefined}
          data-own-mailbox-connect=""
        >
          {t("ownMailbox.connect")}
        </Button>
        <Button size="sm" variant="ghost" disabled={add.busy} onClick={onCancel}>
          {t("connectionSignIn.cancel")}
        </Button>
        {privateChat ? null : (
          <span className="min-w-0 text-caption text-muted-foreground">
            {t("ownServers.proposalSharedChat")}
          </span>
        )}
      </div>
    </form>
  );
}
