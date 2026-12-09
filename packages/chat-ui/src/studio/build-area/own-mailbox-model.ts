import {
  completedOutput,
  type ApiClient,
  type ConnectionTestResult,
  type PersonalConnections
} from "@work-shape/catalyst-api-client";
import {
  EGRESS_DENIED,
  OWN_MAILBOX_CONNECTOR_TYPE,
  OWN_SERVER_REFUSALS
} from "@work-shape/catalyst-core";
import { readRefusalDetails } from "./build-refusals";
import {
  operationTitle,
  selectedCandidates,
  type ApprovalCandidate
} from "./connection-approval-model";
import { personalViewOf } from "./connection-people-model";
import type { OwnServerRow } from "./own-server-model";

// A person's own mailbox over IMAP (MBX-P, connections-and-secrets.md): what "Meine
// Verbindungen" reads and writes for it. The dialog and the cards hold the state, these
// functions read and make it, and `sendOwnMailbox` is the one place that sends an add. The
// instance decides every write, the hosts a mailbox may be on and whether the password is
// taken; these decide only what is shown and sent.

/** IMAP over implicit TLS: the port the dialog starts with. */
export const OWN_MAILBOX_PORT = 993;
/** Plain IMAP, which no mailbox is read over. */
const PLAIN_IMAP_PORT = 143;

/** What the add dialog holds. The password stays in this browser's memory until it is sent. */
export interface OwnMailboxDraft {
  host: string;
  username: string;
  password: string;
  /** As typed under "Technical details". */
  port: string;
}

/** A field of the add dialog a problem stands at. */
export type OwnMailboxField = keyof OwnMailboxDraft;

/** Why a field is not taken before anything is sent. */
export type OwnMailboxIssue = "empty" | "invalid" | "plain";

/**
 * Which fields cannot be sent as typed: an empty one, a server that is no bare host name (an
 * address with `imaps://`, a path, a port or a user name), and a port that is no port or is
 * 143. Which hosts a mailbox may be on the instance decides, by the operator's list.
 */
export function ownMailboxIssues(
  draft: OwnMailboxDraft
): Partial<Record<OwnMailboxField, OwnMailboxIssue>> {
  const issues: Partial<Record<OwnMailboxField, OwnMailboxIssue>> = {};
  const host = draft.host.trim();
  if (host === "") issues.host = "empty";
  else if (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/u.test(host)) issues.host = "invalid";
  if (draft.username.trim() === "") issues.username = "empty";
  if (draft.password === "") issues.password = "empty";
  const port = draft.port.trim();
  if (port === "") issues.port = "empty";
  else if (!/^[1-9]\d{0,4}$/u.test(port) || Number(port) > 65_535) issues.port = "invalid";
  else if (Number(port) === PLAIN_IMAP_PORT) issues.port = "plain";
  return issues;
}

/** The host as it is sent and named: trimmed and in lower case. */
export function ownMailboxHostOf(raw: string): string {
  return raw.trim().toLowerCase();
}

/** The host a card names: without the usual port, with any other. */
export function ownMailboxShownHost(host: string): string {
  return host.replace(new RegExp(`:${OWN_MAILBOX_PORT}$`, "u"), "");
}

/**
 * The definition the add writes: a mailbox in the person's own mode that only they use, the
 * whole mailbox as its boundary and no operation yet. The password is never part of it: it
 * goes once through `connections.set_own_secret`. The instance sets the owner.
 */
export function ownMailboxConfig(input: {
  name: string;
  title: string;
  draft: Pick<OwnMailboxDraft, "host" | "username" | "port">;
}): Record<string, unknown> {
  return {
    name: input.name,
    connectorType: OWN_MAILBOX_CONNECTOR_TYPE,
    credentialMode: "user",
    authScheme: "password",
    displayName: input.title,
    settings: {
      host: ownMailboxHostOf(input.draft.host),
      port: Number(input.draft.port.trim()),
      username: input.draft.username.trim(),
      wholeMailbox: true
    },
    operations: [],
    enabled: true,
    ownerOnly: true
  };
}

/** Why the instance refused to save the mailbox, at a field or under the form. */
export type OwnMailboxSaveRefusal =
  | { at: "host"; why: "egress" | "invalid" }
  /** The server is the administration's to name: the person typed one, or changed theirs. */
  | { at: "form"; why: "serverFixed" }
  | { at: "port" | "username"; why: "invalid" }
  | { at: "form"; why: "limit"; limit: number }
  | { at: "form"; why: "off" | "failed" };

/**
 * Where a refused save is told: a host the operator's list does not admit and a setting the
 * type refuses at their fields, the person's limit and the operator's switch under the form.
 */
export function ownMailboxSaveRefusal(
  details: Pick<ReturnType<typeof readRefusalDetails>, "reason" | "limit" | "issues">
): OwnMailboxSaveRefusal {
  if (details.reason === OWN_SERVER_REFUSALS.limit) {
    return { at: "form", why: "limit", limit: details.limit ?? 0 };
  }
  if (details.reason === OWN_SERVER_REFUSALS.off) return { at: "form", why: "off" };
  if (details.reason === OWN_SERVER_REFUSALS.mailboxServerFixed) {
    return { at: "form", why: "serverFixed" };
  }
  if (
    details.reason === EGRESS_DENIED ||
    details.issues.some((issue) => issue.code === EGRESS_DENIED)
  ) {
    return { at: "host", why: "egress" };
  }
  for (const field of ["host", "port", "username"] as const) {
    if (details.issues.some((issue) => issue.path.includes(field))) {
      return { at: field, why: "invalid" };
    }
  }
  return { at: "form", why: "failed" };
}

/** What the dialog does after the owner's test logged in, or did not. */
export type OwnMailboxTestStep = "ready" | "password" | "egress" | "unreachable";

/**
 * The owner's test logs in with the password just set: `token_required` is a login the server
 * refused, which deleted the password, so it is typed again.
 */
export function ownMailboxTestStep(status: ConnectionTestResult["status"]): OwnMailboxTestStep {
  switch (status) {
    case "ready":
      return "ready";
    case "token_required":
    case "oauth_required":
      return "password";
    case "network_denied":
      return "egress";
    case "unauthorized":
    case "unavailable":
      return "unreachable";
  }
}

/** The owner's test: a login with the password just set. No answer reads as unreachable. */
export async function testOwnMailbox(
  client: Pick<ApiClient, "connections">,
  name: string
): Promise<OwnMailboxTestStep> {
  try {
    return ownMailboxTestStep(
      completedOutput(await client.connections.test({ params: { name } })).status
    );
  } catch {
    return "unreachable";
  }
}

/** A mailbox as the add saved it: what its later writes and its removal start from. */
export interface OwnMailboxSaved {
  name: string;
  revision: number;
  config: Record<string, unknown>;
}

/** How far an add came. Past the save, whoever sent it removes a mailbox that did not log in. */
export type OwnMailboxSent =
  | { step: "ready"; saved: OwnMailboxSaved }
  /** The instance refused the save: nothing is there, and the password was never sent. */
  | { step: "save_refused"; refusal: OwnMailboxSaveRefusal }
  /** Whoever asked went away while it was saved: the password was never sent. */
  | { step: "left"; saved: OwnMailboxSaved }
  | { step: "password_failed"; saved: OwnMailboxSaved }
  | { step: "test_refused"; saved: OwnMailboxSaved; test: Exclude<OwnMailboxTestStep, "ready"> };

/**
 * Sends an add: the definition without the password, then the password once through
 * `connections.set_own_secret`, then the owner's test, which logs in. The password goes into
 * that one call and nowhere else. `onSaved` hears of the mailbox as soon as it is there and
 * answers whether to go on.
 */
export async function sendOwnMailbox(
  client: Pick<ApiClient, "assets" | "connections">,
  input: { name: string; title: string; draft: OwnMailboxDraft },
  onSaved: (saved: OwnMailboxSaved) => boolean = () => true
): Promise<OwnMailboxSent> {
  const { name, draft } = input;
  const config = ownMailboxConfig({ name, title: input.title, draft });
  let saved: OwnMailboxSaved;
  try {
    const { revision } = completedOutput(
      await client.assets.put({
        params: { kind: "connection", name },
        body: { config, expectedRevision: null }
      })
    );
    saved = { name, revision, config };
  } catch (error) {
    return { step: "save_refused", refusal: ownMailboxSaveRefusal(readRefusalDetails(error)) };
  }
  if (!onSaved(saved)) return { step: "left", saved };
  try {
    await client.connections.set_own_secret({
      params: { name },
      body: { value: draft.password, expectedVersion: null }
    });
  } catch {
    return { step: "password_failed", saved };
  }
  const test = await testOwnMailbox(client, name);
  return test === "ready" ? { step: "ready", saved } : { step: "test_refused", saved, test };
}

/** A mailbox's operations, as `connections.mine` lists them while the person may add one. */
export type OwnMailboxOperation = NonNullable<
  NonNullable<PersonalConnections["ownMailboxes"]>["operations"]
>[number];

/** The operations as rows of the approval list, each with whether it reads or changes. */
export function ownMailboxCandidates(
  operations: readonly OwnMailboxOperation[]
): ApprovalCandidate[] {
  return operations.map((operation) => ({
    name: operation.name,
    title: operationTitle(operation.name),
    ...(operation.description === "" ? {} : { description: operation.description }),
    effect: operation.effect
  }));
}

/**
 * What the list starts with: every operation ticked, the changing ones too. The mailbox is the
 * person's alone, and a changing operation still asks before each call.
 */
export function ownMailboxStart(candidates: readonly ApprovalCandidate[]): {
  selected: Set<string>;
  effects: Map<string, ApprovalCandidate["effect"]>;
} {
  return { selected: new Set(candidates.map((candidate) => candidate.name)), effects: new Map() };
}

/** Every operation, changing ones too: what an add without the list of tools accepts. */
export function ownMailboxAllOperations(
  operations: readonly OwnMailboxOperation[]
): ApprovalCandidate[] {
  const candidates = ownMailboxCandidates(operations);
  const start = ownMailboxStart(candidates);
  return selectedCandidates(candidates, start.selected, start.effects);
}

/** A mail server the operator set mailboxes up for, as the person's list names it. */
export type OwnMailboxServer = NonNullable<
  NonNullable<PersonalConnections["ownMailboxes"]>["servers"]
>[number];

/** What an add on a named server starts with: its host and port, fixed, and the user name. */
export function ownMailboxServerDraft(
  server: OwnMailboxServer
): Pick<OwnMailboxDraft, "host" | "username" | "port"> {
  return { host: server.host, port: String(server.port), username: server.username ?? "" };
}

/** Where a mailbox is added: a named server by its id, or a server the person types. */
export type OwnMailboxPlace = { server: OwnMailboxServer } | { server: undefined };

/**
 * The places the add dialog offers, in order: each named server, then any other server where
 * the operator allows one. Nothing where the person may add no mailbox.
 */
export function ownMailboxPlaces(
  mailboxes: PersonalConnections["ownMailboxes"]
): OwnMailboxPlace[] {
  if (mailboxes?.mayAdd !== true) return [];
  const servers = mailboxes.servers ?? [];
  return [
    ...servers.map((server) => ({ server })),
    ...(mailboxes.otherServers !== false ? [{ server: undefined }] : [])
  ];
}

/** A row of the person's list that is their own mailbox. */
export function isOwnMailbox(row: OwnServerRow): boolean {
  return row.ownServer.mailbox === true;
}

/**
 * What the card of an own mailbox says of it: connected, the password to be typed (none yet,
 * or one the server refused, which is deleted), or switched off.
 */
export type OwnMailboxView = "connected" | "password" | "off";

export function ownMailboxViewOf(row: OwnServerRow): OwnMailboxView {
  if (!row.ownServer.enabled) return "off";
  return personalViewOf(row) === "connected" ? "connected" : "password";
}
