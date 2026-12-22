import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { connectionConfigSchema } from "@work-shape/catalyst-config-schema";
import {
  connectionOriginOf,
  createConnectionCredentialResolver,
  createEgressChecker,
  createSecretStore,
  loadSecretKeyring,
  openConnectorContext
} from "@work-shape/catalyst-connections";
import {
  CONNECTION_CONVERSATION_FILE_MAX_BYTES,
  SHARED_CREDENTIAL_SUBJECT,
  asClientInstanceId,
  connectionCallError,
  connectionCallReasonOf,
  connectionCallsArePersonal,
  createConnectionSecretHandle,
  createConnectorTypeRegistry,
  findConnectorTypeIssues,
  type ConnectorContext,
  type ConnectorConversationFiles,
  type ConnectorInputFile,
  type ConnectorTypeDefinition,
  type JsonObject,
  type JsonValue
} from "@work-shape/catalyst-core";
import {
  IMAP_CONNECTOR_TYPE,
  MESSAGE_TEXT_MAX_CHARS,
  createImapConnectorType
} from "@work-shape/catalyst-imap-connector";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { required } from "./support/assertions";
import { connection } from "./support/connections";
import {
  startImapTestServer,
  type FakeFolder,
  type FakeMessage,
  type ImapTestServer,
  type ImapTestServerOptions
} from "./support/imap-test-server";
import { loopbackEgress, refusal, told } from "./support/mcp-test-server";
import { makeTestCertificate, type TestCertificate } from "./support/test-certificate";
import {
  captureProcessOutput,
  findLeak,
  generateSecretStoreKey,
  generateTestSecret
} from "./support/test-connector";
import { createTestInstance, type TestPostgresStore } from "./support/test-instance";

// The Connector type `imap` against an IMAP server in this process over TLS, through the real
// egress checker (with a resolver of the test), the real Secret Store over real rows and
// `openConnectorContext`. The account and every message are made up here.

const clientInstanceId = asClientInstanceId("imap-connector-test");
const HOST = "mail.example.test";
const USERNAME = "desk@example.test";

const at = (day: number) => new Date(Date.UTC(2026, 9, day, 9, 30));
const person = (mailbox: string, name?: string) => ({
  mailbox,
  host: "example.test",
  ...(name === undefined ? {} : { name })
});
const plain = (body: string): FakeMessage["body"] => ({
  type: "text/plain",
  charset: "utf-8",
  body
});

function message(uid: number, overrides: Partial<FakeMessage> = {}): FakeMessage {
  return {
    uid,
    date: at(uid),
    subject: `Request ${uid}`,
    from: [person(`sender${uid}`, `Sender ${uid}`)],
    to: [person("desk")],
    messageId: `<m${uid}@example.test>`,
    body: plain(`Body of message ${uid}.`),
    ...overrides
  };
}

const inbox = (messages: FakeMessage[], uidValidity = 7): FakeFolder => ({
  uidValidity,
  messages
});

const MiB = 1024 * 1024;
type Part = FakeMessage["body"];
/** An attachment as it travels: base64 in lines of 76 unless another encoding is named. */
const file = (
  filename: string | undefined,
  type: string,
  bytes: Buffer,
  encoding = "base64"
): Part => ({
  type,
  encoding,
  ...(filename === undefined ? {} : { disposition: "attachment" as const, filename }),
  body:
    encoding === "base64" ? (bytes.toString("base64").match(/.{1,76}/gu) ?? []).join("\r\n") : bytes
});
/** A message's body: a line of text, then the parts, from section 2 on. */
const mixed = (...children: Part[]): Part => ({
  type: "multipart/mixed",
  children: [plain("See the files."), ...children]
});
/** A conversation file as the call path hands it to the type. */
const chatFile = (name: string, mediaType: string, bytes: Buffer): ConnectorInputFile => ({
  byteSize: bytes.length,
  name,
  mediaType,
  read: () => Promise.resolve(new Uint8Array(bytes)),
  async *stream() {
    yield await Promise.resolve(new Uint8Array(bytes));
  }
});

describe("the Connector type imap", () => {
  let stores: TestPostgresStore;
  let certificate: TestCertificate;
  let caBefore: string[];
  const servers: ImapTestServer[] = [];
  const type: ConnectorTypeDefinition = createImapConnectorType();
  const storeKey = generateSecretStoreKey();
  let connected = 0;

  beforeAll(() => {
    certificate = makeTestCertificate(HOST);
    caBefore = getCACertificates("default");
    setDefaultCACertificates([...caBefore, certificate.authority]);
  });

  afterAll(() => {
    setDefaultCACertificates(caBefore);
  });

  beforeEach(async () => {
    stores = (await createTestInstance({ postgres: {} })).stores;
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  async function serve(
    folders: Record<string, FakeFolder>,
    options: Partial<ImapTestServerOptions> & { password?: string } = {}
  ): Promise<ImapTestServer & { password: string }> {
    const password = options.password ?? generateTestSecret();
    const server = await startImapTestServer({
      tls: certificate,
      account: { username: USERNAME, password },
      folders,
      ...options
    });
    servers.push(server);
    return Object.assign(server, { password });
  }

  interface Setup {
    port: number;
    password: string;
    folders?: string[];
    draftsFolder?: string;
    wholeMailbox?: true;
    username?: string;
    allow?: { host: string; port: number; protocol: "imaps" | "https" }[];
  }

  async function connect(setup: Setup) {
    connected += 1;
    const name = `mailbox-${connected}`;
    const handle = createConnectionSecretHandle();
    const config = connection(name, {
      connectorType: IMAP_CONNECTOR_TYPE,
      settings: {
        host: HOST,
        port: setup.port,
        username: setup.username ?? USERNAME,
        ...(setup.wholeMailbox ? { wholeMailbox: true } : { folders: setup.folders ?? ["INBOX"] }),
        ...(setup.draftsFolder === undefined ? {} : { draftsFolder: setup.draftsFolder })
      },
      authScheme: "password",
      secretHandle: handle,
      operations: [
        { name: "list_folders", effect: "reading", exposure: ["agent"], enabled: true },
        { name: "search_messages", effect: "reading", exposure: ["agent"], enabled: true },
        { name: "get_message", effect: "reading", exposure: ["agent"], enabled: true },
        { name: "save_attachments", effect: "reading", exposure: ["agent"], enabled: true },
        { name: "create_draft", effect: "changing", exposure: ["agent"], enabled: true },
        { name: "move_message", effect: "changing", exposure: ["agent"], enabled: true },
        { name: "mark_read", effect: "changing", exposure: ["agent"], enabled: true },
        { name: "flag_messages", effect: "changing", exposure: ["agent"], enabled: true }
      ]
    });
    await applyAtCurrentRevisions(stores.configAssets, {
      clientInstanceId,
      mutations: [{ type: "upsert", kind: "connection", name, config }]
    });
    const stored = required(
      await stores.configAssets.getConfigAsset({ clientInstanceId, kind: "connection", name })
    );
    const parsed = connectionConfigSchema.parse(stored.config);
    const keyring = await loadSecretKeyring({
      keys: [{ id: "k1", ref: "STORE_KEY" }],
      secrets: { resolve: () => Promise.resolve(storeKey) }
    });
    await createSecretStore({ clientInstanceId, keyring, store: stores.connections }).put({
      binding: { connectionAssetId: stored.id, subject: SHARED_CREDENTIAL_SUBJECT },
      value: setup.password,
      source: "runtime",
      handle,
      origin: connectionOriginOf(type, parsed)
    });
    const egress = loopbackEgress(
      setup.allow ?? [{ host: HOST, port: setup.port, protocol: "imaps" }]
    );
    const open = (signal: AbortSignal = new AbortController().signal): Promise<ConnectorContext> =>
      openConnectorContext({
        type,
        connection: { id: stored.id, revision: stored.revision, config: parsed },
        egress: egress.checker,
        credentials: createConnectionCredentialResolver({
          clientInstanceId,
          keyring,
          store: stores.connections
        }),
        signal
      });
    return {
      egress,
      test: async () => type.test(await open()),
      execute: async (
        operation: string,
        input: JsonObject = {},
        extra: Partial<ConnectorContext> = {}
      ): Promise<JsonValue> => type.execute(operation, input, { ...(await open()), ...extra })
    };
  }

  const reasonOf = async (work: Promise<unknown>) => connectionCallReasonOf(await refusal(work));
  const sent = (server: ImapTestServer) => server.commands.map((command) => command.name);
  const pageSchema = z.object({
    items: z.array(z.looseObject({ id: z.string(), subject: z.string().optional() })),
    nextCursor: z.string().optional()
  });
  const messageSchema = z.looseObject({ text: z.string() });
  const pageOf = (value: JsonValue) => pageSchema.parse(value);
  const messageOf = (value: JsonValue) => messageSchema.parse(value);
  /** Every section the client fetched, as it asked for them. */
  const fetched = (server: ImapTestServer) =>
    server.commands
      .filter((command) => command.name === "UID FETCH")
      .map((command) => command.args)
      .join(" ");

  describe("reading", () => {
    it("searches newest first and leaves every flag as it was, with EXAMINE and no change", async () => {
      const server = await serve({
        INBOX: inbox([
          message(1, { flags: ["\\Seen"] }),
          message(2),
          message(3, {
            body: {
              type: "multipart/mixed",
              children: [
                plain("See the file."),
                {
                  type: "application/pdf",
                  encoding: "base64",
                  disposition: "attachment",
                  filename: "offer.pdf",
                  body: "JVBERi0="
                }
              ]
            }
          })
        ])
      });
      const w = await connect({ port: server.port, password: server.password });
      const result = pageOf(await w.execute("search_messages", {}));
      const { items } = result;
      expect(items.map((item) => item.subject)).toEqual(["Request 3", "Request 2", "Request 1"]);
      expect(items[0]).toMatchObject({
        from: "Sender 3 <sender3@example.test>",
        attachmentCount: 1,
        seen: false,
        date: at(3).toISOString()
      });
      expect(items[2]?.seen).toBe(true);
      expect(result.nextCursor).toBeUndefined();
      expect(sent(server)).toContain("EXAMINE");
      expect(sent(server)).not.toContain("SELECT");
      expect(sent(server).some((name) => name.includes("STORE"))).toBe(false);
      expect(sent(server).at(-1)).toBe("LOGOUT");
      expect(server.flagsOf("INBOX", 1)).toEqual(["\\Seen"]);
      expect(server.flagsOf("INBOX", 2)).toEqual([]);
      expect(server.serverNames).toEqual([HOST]);
    });

    it("reads a message with BODY.PEEK: plain text before HTML, attachments named and never fetched", async () => {
      const server = await serve({
        INBOX: inbox([
          message(5, {
            cc: [person("colleague", "A Colleague")],
            inReplyTo: "<m4@example.test>",
            body: {
              type: "multipart/mixed",
              children: [
                {
                  type: "multipart/alternative",
                  children: [
                    {
                      type: "text/plain",
                      charset: "iso-8859-1",
                      encoding: "quoted-printable",
                      body: "Gr=FC=DFe aus dem B=FCro"
                    },
                    { type: "text/html", charset: "utf-8", body: "<p>HTML version</p>" }
                  ]
                },
                {
                  type: "application/pdf",
                  encoding: "base64",
                  disposition: "attachment",
                  filename: "plan.pdf",
                  body: "JVBERi0xLjQK"
                }
              ]
            }
          })
        ])
      });
      const w = await connect({ port: server.port, password: server.password });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      const read = messageOf(await w.execute("get_message", { id: required(found).id }));
      expect(read).toMatchObject({
        subject: "Request 5",
        from: "Sender 5 <sender5@example.test>",
        to: ["desk@example.test"],
        cc: ["A Colleague <colleague@example.test>"],
        inReplyTo: "<m4@example.test>",
        messageId: "<m5@example.test>",
        text: "Grüße aus dem Büro",
        truncated: false,
        attachments: [{ part: "2", name: "plan.pdf", type: "application/pdf", size: 12 }]
      });
      const fetches = server.commands.filter((command) => command.name === "UID FETCH");
      const bodies = fetches.map((command) => command.args).join(" ");
      expect(bodies).toMatch(/BODY\.PEEK\[1\.1\]/u);
      expect(bodies).not.toMatch(/BODY\[/u);
      expect(bodies).not.toMatch(/BINARY/u);
      expect(bodies).not.toMatch(/\[2\]|\[1\.2\]/u);
      expect(server.flagsOf("INBOX", 5)).toEqual([]);
    });

    it("reduces an HTML-only message to its text, without script or style", async () => {
      const server = await serve({
        INBOX: inbox([
          message(1, {
            body: {
              type: "text/html",
              charset: "utf-8",
              encoding: "base64",
              body: Buffer.from(
                '<html><head><style>p{}</style><script>steal()</script></head><body><p>First</p><p>Second &amp; last</p><img src="https://tracker.example.test/p.gif"></body></html>'
              ).toString("base64")
            }
          })
        ])
      });
      const w = await connect({ port: server.port, password: server.password });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      const read = messageOf(await w.execute("get_message", { id: required(found).id }));
      expect(read.text).toBe("First\n\nSecond & last");
      expect(read.attachments).toEqual([]);
    });

    it("reads an HTML message nested far deeper than a call stack reaches", async () => {
      const html = `<p>Top</p>${"<div>".repeat(20_000)}Deep <b>text</b>`;
      const server = await serve({
        INBOX: inbox([message(1, { body: { type: "text/html", charset: "utf-8", body: html } })])
      });
      const w = await connect({ port: server.port, password: server.password });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      const read = messageOf(await w.execute("get_message", { id: required(found).id }));
      expect(read.text).toBe("Top\n\nDeep text");
    });

    it("caps the text and the address lists, and says so", async () => {
      const recipients = Array.from({ length: 25 }, (_, index) => person(`r${index}`));
      const server = await serve({
        INBOX: inbox([
          message(1, { to: recipients, body: plain("x".repeat(MESSAGE_TEXT_MAX_CHARS + 500)) })
        ])
      });
      const w = await connect({ port: server.port, password: server.password });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      const read = messageOf(await w.execute("get_message", { id: required(found).id }));
      expect(read.text.length).toBe(MESSAGE_TEXT_MAX_CHARS);
      expect(read.truncated).toBe(true);
      expect(read.to).toHaveLength(20);
      expect(read.toOmitted).toBe(5);
    });

    it("pages with a cursor and refuses one whose folder was renumbered", async () => {
      const server = await serve({
        INBOX: inbox(Array.from({ length: 5 }, (_, index) => message(index + 1)))
      });
      const w = await connect({ port: server.port, password: server.password });
      const first = pageOf(await w.execute("search_messages", { limit: 2 }));
      expect(first.items.map((item) => item.subject)).toEqual(["Request 5", "Request 4"]);
      const second = pageOf(
        await w.execute("search_messages", { limit: 2, cursor: required(first.nextCursor) })
      );
      expect(second.items.map((item) => item.subject)).toEqual(["Request 3", "Request 2"]);
      const third = pageOf(
        await w.execute("search_messages", { limit: 2, cursor: required(second.nextCursor) })
      );
      expect(third.items.map((item) => item.subject)).toEqual(["Request 1"]);
      expect(third.nextCursor).toBeUndefined();

      const [kept] = first.items;
      required(server.folders.INBOX).uidValidity = 8;
      expect(
        await reasonOf(w.execute("search_messages", { cursor: required(second.nextCursor) }))
      ).toBe("cursor_expired");
      expect(await reasonOf(w.execute("get_message", { id: required(kept).id }))).toBe(
        "message_not_found"
      );
    });

    it("filters by sender, subject and day on the server", async () => {
      const server = await serve({
        INBOX: inbox([
          message(1, { subject: "Invoice March" }),
          message(2, { subject: "Invoice April", from: [person("billing", "Billing")] }),
          message(12, { subject: "Invoice May", from: [person("billing", "Billing")] })
        ])
      });
      const w = await connect({ port: server.port, password: server.password });
      const found = pageOf(
        await w.execute("search_messages", {
          from: "billing",
          subject: "invoice",
          before: "2026-10-10"
        })
      );
      expect(found.items.map((item) => item.subject)).toEqual(["Invoice April"]);
      const since = pageOf(await w.execute("search_messages", { since: "2026-10-02" }));
      expect(since.items.map((item) => item.subject)).toEqual(["Invoice May", "Invoice April"]);
    });

    it("filters by recipient, unread and flagged on the server, and answers to and flagged", async () => {
      const server = await serve({
        INBOX: inbox([
          message(1, { to: [person("team")], flags: ["\\Flagged"] }),
          message(2, { to: [person("team")], flags: ["\\Flagged", "\\Seen"] }),
          message(3, { to: [person("team")] }),
          message(4, { flags: ["\\Flagged"] })
        ])
      });
      const w = await connect({ port: server.port, password: server.password });
      const found = pageOf(
        await w.execute("search_messages", { to: "team", unread: true, flagged: true })
      );
      expect(found.items).toEqual([
        expect.objectContaining({ subject: "Request 1", to: "team@example.test", flagged: true })
      ]);
      const search = required(server.commands.find((command) => command.name === "UID SEARCH"));
      expect(search.args).toMatch(/TO team/u);
      expect(search.args).toMatch(/UNSEEN/u);
      expect(search.args).toMatch(/FLAGGED/u);
      expect(server.flagsOf("INBOX", 1)).toEqual(["\\Flagged"]);
    });

    it("narrows to attachments on the server, confirms each from its structure and pages exactly", async () => {
      const withFile = (uid: number) =>
        message(uid, {
          body: {
            type: "multipart/mixed",
            children: [
              plain("See the file."),
              { type: "application/pdf", disposition: "attachment", filename: "a.pdf", body: "x" }
            ]
          }
        });
      const server = await serve({
        INBOX: inbox([
          withFile(1),
          message(2),
          message(3, { body: { type: "multipart/mixed", children: [plain("Only text.")] } }),
          withFile(4)
        ])
      });
      const w = await connect({ port: server.port, password: server.password });
      const first = pageOf(await w.execute("search_messages", { hasAttachments: true, limit: 2 }));
      expect(first.items.map((item) => item.subject)).toEqual(["Request 4"]);
      const second = pageOf(
        await w.execute("search_messages", {
          hasAttachments: true,
          limit: 2,
          cursor: required(first.nextCursor)
        })
      );
      expect(second.items.map((item) => item.subject)).toEqual(["Request 1"]);
      expect(second.nextCursor).toBeUndefined();
      const search = required(server.commands.find((command) => command.name === "UID SEARCH"));
      expect(search.args).toMatch(/HEADER CONTENT-TYPE multipart\/mixed/u);
    });

    it("answers a message's folder, thread ids and flags, and changes none", async () => {
      const server = await serve({
        INBOX: inbox([
          message(6, {
            flags: ["\\Flagged", "\\Answered"],
            references: "<m1@example.test> <m4@example.test>"
          })
        ])
      });
      const w = await connect({ port: server.port, password: server.password });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      const read = messageOf(await w.execute("get_message", { id: required(found).id }));
      expect(read).toMatchObject({
        folder: "INBOX",
        references: ["<m1@example.test>", "<m4@example.test>"],
        flags: { seen: false, flagged: true, answered: true, draft: false }
      });
      expect(server.flagsOf("INBOX", 6)).toEqual(["\\Answered", "\\Flagged"]);
      expect(sent(server)).not.toContain("SELECT");
    });
  });

  describe("the folder boundary", () => {
    it("refuses a folder and an id outside the Connection's folders before it connects", async () => {
      const server = await serve({ INBOX: inbox([message(1)]), Private: inbox([message(1)]) });
      const w = await connect({ port: server.port, password: server.password });
      expect(await reasonOf(w.execute("search_messages", { folder: "Private" }))).toBe(
        "folder_not_found"
      );
      const outside = Buffer.from(JSON.stringify([1, "Private", "7", 1])).toString("base64url");
      expect(await reasonOf(w.execute("get_message", { id: outside }))).toBe("message_not_found");
      expect(await reasonOf(w.execute("get_message", { id: "not-an-id" }))).toBe(
        "message_not_found"
      );
      expect(server.connections()).toBe(0);
    });

    it("answers folder_not_found for a listed folder the server does not have", async () => {
      const server = await serve({ INBOX: inbox([message(1)]) });
      const w = await connect({
        port: server.port,
        password: server.password,
        folders: ["INBOX", "Gone"]
      });
      expect(await reasonOf(w.execute("search_messages", { folder: "Gone" }))).toBe(
        "folder_not_found"
      );
      expect(await reasonOf(w.test())).toBe("folder_not_found");
    });

    it("refuses input it does not read without repeating it", async () => {
      const server = await serve({ INBOX: inbox([]) });
      const w = await connect({ port: server.port, password: server.password });
      const error = await refusal(
        w.execute("search_messages", { limit: 500, subject: "secret words" })
      );
      expect(connectionCallReasonOf(error)).toBe("input_invalid");
      expect(told(error)).not.toContain("secret words");
      expect(await reasonOf(w.execute("delete_message", {}))).toBe("operation_unknown");
      expect(server.connections()).toBe(0);
    });
  });

  describe("folders", () => {
    it("lists the boundary folders with their counts, without opening one", async () => {
      const server = await serve({
        INBOX: inbox([message(1, { flags: ["\\Seen"] }), message(2), message(3)]),
        Orders: inbox([message(1)]),
        Private: inbox([message(1)])
      });
      const w = await connect({
        port: server.port,
        password: server.password,
        folders: ["INBOX", "Orders", "Gone"]
      });
      expect(await w.execute("list_folders")).toEqual({
        folders: [
          { name: "INBOX", available: true, messages: 3, unread: 2 },
          { name: "Orders", available: true, messages: 1, unread: 1 },
          { name: "Gone", available: false }
        ]
      });
      expect(sent(server)).not.toContain("EXAMINE");
      expect(sent(server)).not.toContain("SELECT");
      expect(server.flagsOf("INBOX", 2)).toEqual([]);
      expect(server.commands.map((command) => command.args).join(" ")).not.toContain("Private");
    });
  });

  describe("drafts", () => {
    /** The headers of a draft, unfolded, and its body decoded. */
    function draftOf(raw: string) {
      const [head = "", body = ""] = raw.split("\r\n\r\n");
      const headers = new Map<string, string>();
      for (const line of head.replace(/\r\n[ \t]+/gu, " ").split("\r\n")) {
        const colon = line.indexOf(":");
        headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
      }
      // Space between two encoded words is no text (RFC 2047, 6.2).
      const decoded = (value: string | undefined) =>
        (value ?? "")
          .replace(/(\?=)\s+(?==\?UTF-8\?B\?)/gu, "$1")
          .replace(/=\?UTF-8\?B\?([^?]*)\?=/gu, (_, text: string) =>
            Buffer.from(text, "base64").toString("utf8")
          );
      return {
        headers,
        subject: decoded(headers.get("subject")),
        to: decoded(headers.get("to")),
        text: Buffer.from(body.replace(/\s+/gu, ""), "base64").toString("utf8")
      };
    }

    /** The entities of a multipart draft: each one's headers, unfolded, and its body decoded. */
    function entitiesOf(raw: string) {
      const [head = ""] = raw.split("\r\n\r\n", 1);
      const boundary = required(/boundary="([^"]+)"/u.exec(head)?.[1]);
      return raw
        .slice(head.length + 4)
        .split(`--${boundary}`)
        .slice(1, -1)
        .map((entity) => {
          const [entityHead = "", body = ""] = entity.replace(/^\r\n/u, "").split("\r\n\r\n");
          const headers = new Map<string, string>();
          for (const line of entityHead.replace(/\r\n[ \t]+/gu, " ").split("\r\n")) {
            const colon = line.indexOf(":");
            headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
          }
          return { headers, bytes: Buffer.from(body.replace(/\s+/gu, ""), "base64") };
        });
    }

    /** The file name of a Content-Disposition in RFC 2231, its continuations joined. */
    const extendedName = (disposition: string | undefined) =>
      decodeURIComponent(
        [...(disposition ?? "").matchAll(/filename\*(?:\d+\*)?=([^;\s]+)/gu)]
          .map((match) => match[1] ?? "")
          .join("")
          .replace(/^utf-8''/u, "")
      );

    it("appends a draft to the server's drafts folder, flagged, in UTF-8, and sends nothing", async () => {
      const server = await serve(
        {
          INBOX: inbox([message(1)]),
          Entwürfe: { uidValidity: 3, messages: [], specialUse: "\\Drafts" }
        },
        { capabilities: ["SPECIAL-USE", "UIDPLUS"] }
      );
      const w = await connect({ port: server.port, password: server.password });
      const result = await w.execute("create_draft", {
        to: ["Jörg Müller <joerg@example.test>", "office@example.test"],
        cc: ['"Team, Desk" <team@example.test>'],
        subject: "Rückfrage zu Ihrer Anfrage",
        text: "Guten Tag,\nvielen Dank für Ihre Nachricht.\n\nGrüße"
      });
      expect(result).toMatchObject({
        folder: "Entwürfe",
        messageId: expect.stringMatching(/^<.+@example\.test>$/u)
      });
      expect(result).not.toHaveProperty("id");
      expect(server.appends).toHaveLength(1);
      const [append] = server.appends;
      expect(required(append).folder).toBe("Entwürfe");
      expect(required(append).flags.sort()).toEqual(["\\Draft", "\\Seen"]);
      const draft = draftOf(required(append).raw);
      expect(draft.headers.get("from")).toBe(USERNAME);
      expect(draft.to).toBe("Jörg Müller <joerg@example.test>, office@example.test");
      expect(draft.headers.get("cc")).toBe('"Team, Desk" <team@example.test>');
      expect(draft.subject).toBe("Rückfrage zu Ihrer Anfrage");
      expect(draft.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(draft.headers.has("in-reply-to")).toBe(false);
      expect(draft.text).toBe("Guten Tag,\r\nvielen Dank für Ihre Nachricht.\r\n\r\nGrüße");
      // The raw message is ASCII: every header and line is at most 998 characters.
      expect(/^[\x20-\x7e\r\n\t]*$/u.test(required(append).raw)).toBe(true);
      expect(sent(server)).not.toContain("SELECT");
      expect(sent(server).some((name) => name.includes("STORE"))).toBe(false);
    });

    it("answers in the thread: In-Reply-To and References from the answered message, read with PEEK", async () => {
      const server = await serve(
        {
          INBOX: inbox([
            message(4, {
              messageId: "<m4@example.test>",
              references: "<m1@example.test> <m2@example.test>"
            })
          ]),
          Drafts: { uidValidity: 9, messages: [] }
        },
        { capabilities: ["UIDPLUS"] }
      );
      const w = await connect({
        port: server.port,
        password: server.password,
        folders: ["INBOX", "Drafts"],
        draftsFolder: "Drafts"
      });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      const result = await w.execute("create_draft", {
        to: ["sender4@example.test"],
        subject: "Re: Request 4",
        text: "Thanks.",
        inReplyToId: required(found).id
      });
      expect(result).toMatchObject({ folder: "Drafts", id: expect.any(String) });
      const draft = draftOf(required(server.appends[0]).raw);
      expect(draft.headers.get("in-reply-to")).toBe("<m4@example.test>");
      expect(draft.headers.get("references")).toBe(
        "<m1@example.test> <m2@example.test> <m4@example.test>"
      );
      expect(server.flagsOf("INBOX", 4)).toEqual([]);
      expect(sent(server)).not.toContain("SELECT");
    });

    it("replies to all: To from Reply-To and the other recipients, Cc kept, without the own address, Re: subject", async () => {
      const server = await serve({
        INBOX: inbox([
          message(4, {
            replyTo: [person("replies", "Replies")],
            to: [person("desk"), person("colleague", "A Colleague")],
            cc: [person("boss")]
          })
        ]),
        Drafts: { uidValidity: 9, messages: [] }
      });
      const w = await connect({
        port: server.port,
        password: server.password,
        draftsFolder: "Drafts"
      });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      await w.execute("create_draft", {
        inReplyToId: required(found).id,
        replyAll: true,
        text: "Thanks."
      });
      const draft = draftOf(required(server.appends[0]).raw);
      expect(draft.to).toBe(
        '"Replies" <replies@example.test>, "A Colleague" <colleague@example.test>'
      );
      expect(draft.headers.get("cc")).toBe("boss@example.test");
      expect(draft.subject).toBe("Re: Request 4");
      expect(draft.headers.get("in-reply-to")).toBe("<m4@example.test>");
      expect(server.flagsOf("INBOX", 4)).toEqual([]);
    });

    it("forwards: Fwd: subject, the original's header block and text quoted below, read with PEEK", async () => {
      const server = await serve({
        INBOX: inbox([message(3, { cc: [person("boss")] })]),
        Drafts: { uidValidity: 9, messages: [] }
      });
      const w = await connect({
        port: server.port,
        password: server.password,
        draftsFolder: "Drafts"
      });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      await w.execute("create_draft", {
        forwardId: required(found).id,
        to: ["office@example.test"],
        text: "For you."
      });
      const draft = draftOf(required(server.appends[0]).raw);
      expect(draft.subject).toBe("Fwd: Request 3");
      expect(draft.to).toBe("office@example.test");
      expect(draft.headers.has("in-reply-to")).toBe(false);
      expect(draft.text).toBe(
        [
          "For you.",
          "",
          "---------- Forwarded message ----------",
          "From: Sender 3 <sender3@example.test>",
          `Date: ${at(3).toUTCString()}`,
          "Subject: Request 3",
          "To: desk@example.test",
          "Cc: boss@example.test",
          "",
          "Body of message 3."
        ].join("\r\n")
      );
      expect(server.flagsOf("INBOX", 3)).toEqual([]);
      expect(sent(server)).not.toContain("SELECT");
    });

    it("attaches files of the chat as multipart/mixed, names in RFC 2231 and 2047 where they are not plain", async () => {
      const server = await serve({ INBOX: inbox([]), Drafts: { uidValidity: 9, messages: [] } });
      const w = await connect({
        port: server.port,
        password: server.password,
        draftsFolder: "Drafts"
      });
      const pdf = Buffer.from("%PDF-1.4 report");
      const long = `Übersicht der Objekte ${"und weitere Angaben ".repeat(3)}2026.pdf`;
      await w.execute(
        "create_draft",
        {
          to: ["office@example.test"],
          subject: "Files",
          text: "See attached.",
          attachments: ["file_1", "outputs/notes.txt"]
        },
        {
          inputFileLists: {
            attachments: [
              chatFile(long, "application/pdf", pdf),
              chatFile("notes.txt", "text/plain", Buffer.from("Notes"))
            ]
          }
        }
      );
      const raw = required(server.appends[0]).raw;
      expect(/^[\x20-\x7e\r\n\t]*$/u.test(raw)).toBe(true);
      expect(raw.split("\r\n").every((line) => line.length <= 998)).toBe(true);
      expect(raw).toMatch(/\r\nContent-Type: multipart\/mixed;\r\n boundary="/u);
      const [text, first, second] = entitiesOf(raw);
      expect(required(text).headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(required(text).bytes.toString("utf8")).toBe("See attached.");
      expect(required(first).headers.get("content-type")).toMatch(
        /^application\/pdf; name="=\?UTF-8\?B\?/u
      );
      expect(required(first).headers.get("content-disposition")).toMatch(/filename\*1\*=/u);
      expect(extendedName(required(first).headers.get("content-disposition"))).toBe(long);
      expect(required(first).bytes).toEqual(pdf);
      expect(required(second).headers.get("content-type")).toBe('text/plain; name="notes.txt"');
      expect(required(second).headers.get("content-disposition")).toBe(
        'attachment; filename="notes.txt"'
      );
      expect(required(second).bytes.toString("utf8")).toBe("Notes");
    });

    it("carries a forwarded message's attachments into the draft, read with BODY.PEEK", async () => {
      const pdf = Buffer.from("%PDF-1.4 plan");
      const server = await serve({
        INBOX: inbox([message(3, { body: mixed(file("plan.pdf", "application/pdf", pdf)) })]),
        Drafts: { uidValidity: 9, messages: [] }
      });
      const w = await connect({
        port: server.port,
        password: server.password,
        draftsFolder: "Drafts"
      });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      await w.execute("create_draft", {
        forwardId: required(found).id,
        to: ["office@example.test"],
        text: "For you."
      });
      const [text, carried] = entitiesOf(required(server.appends[0]).raw);
      expect(required(text).bytes.toString("utf8")).toContain("See the files.");
      expect(required(carried).headers.get("content-disposition")).toBe(
        'attachment; filename="plan.pdf"'
      );
      expect(required(carried).bytes).toEqual(pdf);
      expect(fetched(server)).toMatch(/BODY\.PEEK\[2\]<0\.\d+>/u);
      expect(fetched(server)).not.toMatch(/BODY\[/u);
      expect(server.flagsOf("INBOX", 3)).toEqual([]);
    });

    it("refuses more than 25 MiB of attachments: the chat's before it connects, a forward's before it fetches", async () => {
      const server = await serve({
        INBOX: inbox([
          message(3, {
            body: mixed({ ...file("scan.tif", "image/tiff", Buffer.from("x")), size: 40 * MiB })
          })
        ]),
        Drafts: { uidValidity: 9, messages: [] }
      });
      const w = await connect({
        port: server.port,
        password: server.password,
        draftsFolder: "Drafts"
      });
      const unread = (byteSize: number): ConnectorInputFile => ({
        byteSize,
        read: () => Promise.reject(new Error("not read")),
        stream: () => {
          throw new Error("not read");
        }
      });
      expect(
        await reasonOf(
          w.execute(
            "create_draft",
            { to: ["office@example.test"], subject: "Big", text: "x", attachments: ["a", "b"] },
            { inputFileLists: { attachments: [unread(20 * MiB), unread(6 * MiB)] } }
          )
        )
      ).toBe("draft_too_large");
      expect(server.connections()).toBe(0);
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      expect(
        await reasonOf(
          w.execute("create_draft", { forwardId: required(found).id, text: "For you." })
        )
      ).toBe("draft_too_large");
      expect(fetched(server)).not.toMatch(/\[2\]/u);
      expect(server.appends).toEqual([]);
    });

    it("refuses a reply and forward at once, replyAll without a reply and a new draft without subject, before it connects", async () => {
      const server = await serve({ INBOX: inbox([]), Drafts: { uidValidity: 1, messages: [] } });
      const w = await connect({
        port: server.port,
        password: server.password,
        draftsFolder: "Drafts"
      });
      const id = Buffer.from(JSON.stringify([1, "INBOX", "7", 1])).toString("base64url");
      const inputs: JsonObject[] = [
        { text: "x", inReplyToId: id, forwardId: id },
        { text: "x", subject: "Hello", replyAll: true },
        { text: "x" }
      ];
      for (const input of inputs)
        expect(await reasonOf(w.execute("create_draft", input)), JSON.stringify(input)).toBe(
          "input_invalid"
        );
      expect(server.connections()).toBe(0);
    });

    it("refuses a header written into a value, and an answered id outside the boundary, before it connects", async () => {
      const server = await serve({ INBOX: inbox([]), Drafts: { uidValidity: 1, messages: [] } });
      const w = await connect({
        port: server.port,
        password: server.password,
        draftsFolder: "Drafts"
      });
      const base = { to: ["a@example.test"], subject: "Hello", text: "Body" };
      expect(
        await reasonOf(
          w.execute("create_draft", { ...base, subject: "Hello\r\nBcc: x@example.test" })
        )
      ).toBe("input_invalid");
      expect(
        await reasonOf(
          w.execute("create_draft", { ...base, to: ["a@example.test\r\nBcc: x@example.test"] })
        )
      ).toBe("input_invalid");
      expect(
        await reasonOf(
          w.execute("create_draft", { ...base, to: ["Name <a@example.test>, b@example.test"] })
        )
      ).toBe("input_invalid");
      expect(await reasonOf(w.execute("create_draft", { ...base, text: "a\u0000b" }))).toBe(
        "input_invalid"
      );
      const outside = Buffer.from(JSON.stringify([1, "Private", "7", 1])).toString("base64url");
      expect(await reasonOf(w.execute("create_draft", { ...base, inReplyToId: outside }))).toBe(
        "message_not_found"
      );
      expect(server.connections()).toBe(0);
      expect(server.appends).toEqual([]);
    });

    it("answers folder_not_found where the server marks no drafts folder and the settings name none", async () => {
      const server = await serve({ INBOX: inbox([]) }, { capabilities: ["SPECIAL-USE"] });
      const w = await connect({ port: server.port, password: server.password });
      expect(await reasonOf(w.execute("create_draft", { subject: "Hello", text: "Body" }))).toBe(
        "folder_not_found"
      );
      expect(server.appends).toEqual([]);
    });

    it("tests the drafts folder the settings name", async () => {
      const server = await serve({ INBOX: inbox([]) });
      const w = await connect({
        port: server.port,
        password: server.password,
        draftsFolder: "Drafts"
      });
      expect(await reasonOf(w.test())).toBe("folder_not_found");
    });
  });

  describe("attachments", () => {
    const savedSchema = z.object({
      files: z.array(
        z.object({
          part: z.string(),
          fileId: z.string(),
          name: z.string(),
          type: z.string(),
          size: z.number()
        })
      ),
      skipped: z.array(z.object({ part: z.string(), reason: z.string() }))
    });

    /** The conversation's files as a call gets them; a refused name is a type it cannot keep. */
    function chatFiles(refused?: string) {
      const saved: { name: string; mediaType?: string; bytes: Buffer }[] = [];
      const conversationFiles: ConnectorConversationFiles = {
        maxBytes: CONNECTION_CONVERSATION_FILE_MAX_BYTES,
        save(saving) {
          if (saving.name === refused)
            return Promise.reject(connectionCallError("output_file_unavailable"));
          saved.push({ ...saving, bytes: Buffer.from(saving.bytes) });
          return Promise.resolve({
            fileId: `file_${saved.length}`,
            name: saving.name,
            byteSize: saving.bytes.byteLength,
            status: "ready"
          });
        }
      };
      return { conversationFiles, saved };
    }

    async function saving(body: Part, input: JsonObject = {}, refused?: string) {
      const server = await serve({ INBOX: inbox([message(1, { body })]) });
      const w = await connect({ port: server.port, password: server.password });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      const { conversationFiles, saved } = chatFiles(refused);
      const result = savedSchema.parse(
        await w.execute(
          "save_attachments",
          { id: required(found).id, ...input },
          { conversationFiles }
        )
      );
      return { server, w, id: required(found).id, result, saved };
    }

    it("saves every attachment as a file of the chat, decoded, read with BODY.PEEK", async () => {
      const pdf = Buffer.from("%PDF-1.4 offer");
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
      const { server, result, saved } = await saving(
        mixed(
          // A server answers a name outside ASCII as the mail wrote it, here RFC 2047.
          file("=?UTF-8?Q?Angebot_M=C3=A4rz.pdf?=", "application/pdf", pdf),
          {
            type: "text/csv",
            encoding: "quoted-printable",
            disposition: "attachment",
            filename: "list.csv",
            body: "Name;Ort\r\nM=C3=BCller;K=\r\n=C3=B6ln"
          },
          file(undefined, "image/png", png)
        )
      );
      const csv = Buffer.from("Name;Ort\r\nMüller;Köln");
      expect(result).toEqual({
        files: [
          {
            part: "2",
            fileId: "file_1",
            name: "Angebot März.pdf",
            type: "application/pdf",
            size: pdf.length
          },
          { part: "3", fileId: "file_2", name: "list.csv", type: "text/csv", size: csv.length },
          {
            part: "4",
            fileId: "file_3",
            name: "attachment-4.png",
            type: "image/png",
            size: png.length
          }
        ],
        skipped: []
      });
      expect(saved.map((one) => one.bytes)).toEqual([pdf, csv, png]);
      expect(saved.map((one) => one.mediaType)).toEqual([
        "application/pdf",
        "text/csv",
        "image/png"
      ]);
      expect(fetched(server)).toMatch(/BODY\.PEEK\[2\]<0\.\d+>/u);
      expect(fetched(server)).not.toMatch(/BODY\[|BINARY/u);
      expect(server.flagsOf("INBOX", 1)).toEqual([]);
    });

    it("saves the named parts only, answers a part that is no attachment, and needs the chat's files", async () => {
      const { server, w, id, result } = await saving(
        mixed(
          file("a.pdf", "application/pdf", Buffer.from("a")),
          file("b.pdf", "application/pdf", Buffer.from("b"))
        ),
        { parts: ["3", "1", "7"] }
      );
      expect(result).toEqual({
        files: [{ part: "3", fileId: "file_1", name: "b.pdf", type: "application/pdf", size: 1 }],
        skipped: [
          { part: "1", reason: "part_not_found" },
          { part: "7", reason: "part_not_found" }
        ]
      });
      expect(fetched(server)).not.toMatch(/\[2\]/u);
      const connections = server.connections();
      expect(await reasonOf(w.execute("save_attachments", { id }))).toBe("output_file_unavailable");
      expect(server.connections()).toBe(connections);
    });

    it("leaves out one over 25 MiB by the size the server reports, before fetching it, and saves the others", async () => {
      const { server, result } = await saving(
        mixed(
          { ...file("huge.zip", "application/zip", Buffer.from("x")), size: 40 * MiB },
          file("small.pdf", "application/pdf", Buffer.from("small"))
        )
      );
      expect(result.skipped).toEqual([{ part: "2", reason: "attachment_too_large" }]);
      expect(result.files.map((one) => one.part)).toEqual(["3"]);
      expect(fetched(server)).not.toMatch(/\[2\]/u);
    });

    it("saves at most 50 MiB in one call, in pieces, and still saves a smaller one after one that does not fit", async () => {
      const one = Buffer.alloc(13 * MiB, 0x61);
      const two = Buffer.alloc(13 * MiB, 0x62);
      const { server, result, saved } = await saving(
        mixed(
          file("one.bin", "application/octet-stream", one, "binary"),
          file("two.bin", "application/octet-stream", two, "binary"),
          {
            ...file("three.bin", "application/octet-stream", Buffer.from("x"), "binary"),
            size: 24.5 * MiB
          },
          file("four.pdf", "application/pdf", Buffer.from("four"))
        )
      );
      expect(result.files.map((entry) => entry.part)).toEqual(["2", "3", "5"]);
      expect(result.skipped).toEqual([{ part: "4", reason: "attachment_too_large" }]);
      expect(required(saved[0]).bytes.equals(one)).toBe(true);
      expect(required(saved[1]).bytes.equals(two)).toBe(true);
      const pieces = fetched(server).match(/BODY\.PEEK\[2\]/gu) ?? [];
      expect(pieces.length).toBeGreaterThan(1);
    });

    it("saves at most 20 in one call and leaves out a type the instance cannot keep", async () => {
      const parts = Array.from({ length: 22 }, (_, index) =>
        file(`part${index + 2}.bin`, "application/octet-stream", Buffer.from(`file ${index}`))
      );
      const { result } = await saving(mixed(...parts), {}, "part4.bin");
      expect(result.files).toHaveLength(19);
      expect(result.skipped).toEqual([
        { part: "22", reason: "attachment_limit" },
        { part: "23", reason: "attachment_limit" },
        { part: "4", reason: "output_file_unavailable" }
      ]);
    });
  });

  describe("changing messages", () => {
    const folders = ["INBOX", "Archive"];

    it("moves a message with UID MOVE and answers its new id", async () => {
      const server = await serve(
        { INBOX: inbox([message(1)]), Archive: inbox([message(5)], 11) },
        { capabilities: ["MOVE", "UIDPLUS"] }
      );
      const w = await connect({ port: server.port, password: server.password, folders });
      const [found] = pageOf(await w.execute("search_messages", {})).items;
      const moved = z
        .object({ id: z.string() })
        .parse(await w.execute("move_message", { id: required(found).id, folder: "Archive" }));
      expect(required(server.folders.INBOX).messages).toEqual([]);
      const read = messageOf(await w.execute("get_message", { id: moved.id }));
      expect(read).toMatchObject({ folder: "Archive", subject: "Request 1" });
      expect(sent(server)).toContain("UID MOVE");
      expect(sent(server).some((name) => name.includes("EXPUNGE"))).toBe(false);
    });

    it("without MOVE copies and expunges that one message, never another marked deleted", async () => {
      const server = await serve(
        {
          INBOX: inbox([message(1), message(2, { flags: ["\\Deleted"] })]),
          Archive: inbox([])
        },
        { capabilities: ["UIDPLUS"] }
      );
      const w = await connect({ port: server.port, password: server.password, folders });
      const one = Buffer.from(JSON.stringify([1, "INBOX", "7", 1])).toString("base64url");
      await w.execute("move_message", { id: one, folder: "Archive" });
      expect(required(server.folders.INBOX).messages.map((entry) => entry.uid)).toEqual([2]);
      expect(required(server.folders.Archive).messages.map((entry) => entry.subject)).toEqual([
        "Request 1"
      ]);
      expect(sent(server)).toEqual(expect.arrayContaining(["UID COPY", "UID EXPUNGE"]));
      expect(sent(server)).not.toContain("EXPUNGE");
    });

    it("refuses a move the server cannot keep to one message, and leaves it where it is", async () => {
      const server = await serve({ INBOX: inbox([message(1)]), Archive: inbox([]) });
      const w = await connect({ port: server.port, password: server.password, folders });
      const one = Buffer.from(JSON.stringify([1, "INBOX", "7", 1])).toString("base64url");
      expect(await reasonOf(w.execute("move_message", { id: one, folder: "Archive" }))).toBe(
        "move_unsupported"
      );
      expect(required(server.folders.INBOX).messages).toHaveLength(1);
      expect(sent(server).some((name) => /COPY|MOVE|STORE|EXPUNGE/u.test(name))).toBe(false);
    });

    it("refuses a move to a folder outside the boundary before it connects", async () => {
      const server = await serve({ INBOX: inbox([message(1)]), Private: inbox([]) });
      const w = await connect({ port: server.port, password: server.password });
      const one = Buffer.from(JSON.stringify([1, "INBOX", "7", 1])).toString("base64url");
      expect(await reasonOf(w.execute("move_message", { id: one, folder: "Private" }))).toBe(
        "folder_not_found"
      );
      expect(server.connections()).toBe(0);
    });

    it("marks messages read or unread and counts only those that changed", async () => {
      const server = await serve({
        INBOX: inbox([message(1, { flags: ["\\Seen"] }), message(2)])
      });
      const w = await connect({ port: server.port, password: server.password });
      const ids = pageOf(await w.execute("search_messages", {})).items.map((item) => item.id);
      expect(await w.execute("mark_read", { ids, read: true })).toEqual({ changed: 1 });
      expect([server.flagsOf("INBOX", 1), server.flagsOf("INBOX", 2)]).toEqual([
        ["\\Seen"],
        ["\\Seen"]
      ]);
      expect(await w.execute("mark_read", { ids, read: false })).toEqual({ changed: 2 });
      expect(server.flagsOf("INBOX", 1)).toEqual([]);
      expect(sent(server)).toContain("SELECT");
    });

    it("flags a message and removes the flag", async () => {
      const server = await serve({ INBOX: inbox([message(1)]) });
      const w = await connect({ port: server.port, password: server.password });
      const ids = pageOf(await w.execute("search_messages", {})).items.map((item) => item.id);
      expect(await w.execute("flag_messages", { ids, flagged: true })).toEqual({ changed: 1 });
      expect(server.flagsOf("INBOX", 1)).toEqual(["\\Flagged"]);
      expect(await w.execute("flag_messages", { ids, flagged: false })).toEqual({ changed: 1 });
      expect(server.flagsOf("INBOX", 1)).toEqual([]);
    });

    it("refuses ids of two folders before it connects", async () => {
      const server = await serve({ INBOX: inbox([message(1)]), Archive: inbox([message(1)]) });
      const w = await connect({ port: server.port, password: server.password, folders });
      const id = (folder: string) =>
        Buffer.from(JSON.stringify([1, folder, "7", 1])).toString("base64url");
      expect(
        await reasonOf(w.execute("mark_read", { ids: [id("INBOX"), id("Archive")], read: true }))
      ).toBe("input_invalid");
      expect(server.connections()).toBe(0);
    });

    it("creates a folder inside another of the whole mailbox, and answers one that exists as it is", async () => {
      const server = await serve({ INBOX: inbox([]), Projects: inbox([]) });
      const w = await connect({ port: server.port, password: server.password, wholeMailbox: true });
      expect(await w.execute("create_folder", { name: "Done", parent: "Projects" })).toEqual({
        folder: "Projects/Done",
        created: true
      });
      expect(server.folders["Projects/Done"]).toBeDefined();
      expect(await w.execute("create_folder", { name: "Projects" })).toEqual({
        folder: "Projects",
        created: false
      });
      expect(await reasonOf(w.execute("create_folder", { name: "a/b" }))).toBe("input_invalid");
      expect(await reasonOf(w.execute("create_folder", { name: "x", parent: "Gone" }))).toBe(
        "folder_not_found"
      );
      expect(sent(server).filter((name) => name === "CREATE")).toHaveLength(1);
    });

    it("creates no folder where the boundary is a list of folders, at save and at call", async () => {
      expect(
        type.operationRefusal?.(
          "create_folder",
          { host: HOST, port: 993, username: USERNAME, folders: ["INBOX"] },
          "shared"
        )
      ).toMatch(/wholeMailbox/u);
      const server = await serve({ INBOX: inbox([]) });
      const w = await connect({ port: server.port, password: server.password });
      expect(await reasonOf(w.execute("create_folder", { name: "Done" }))).toBe(
        "operation_disabled"
      );
      expect(server.connections()).toBe(0);
    });
  });

  describe("test", () => {
    it("is ready after a login and an EXAMINE of every folder", async () => {
      const server = await serve({ INBOX: inbox([]), Orders: inbox([]) });
      const w = await connect({
        port: server.port,
        password: server.password,
        folders: ["INBOX", "Orders"]
      });
      expect(await w.test()).toEqual({ status: "ready" });
      expect(sent(server).filter((name) => name === "EXAMINE")).toHaveLength(2);
    });

    it("logs in with AUTHENTICATE PLAIN in UTF-8 where the server offers it, never LOGIN", async () => {
      const server = await serve(
        { INBOX: inbox([]) },
        { capabilities: ["AUTH=PLAIN"], password: `Pässwört-${generateTestSecret()}` }
      );
      const w = await connect({ port: server.port, password: server.password });
      expect(await w.test()).toEqual({ status: "ready" });
      expect(sent(server)).toContain("AUTHENTICATE");
      expect(sent(server)).not.toContain("LOGIN");
    });

    it("refuses a wrong password as upstream_unauthorized and repeats nothing of it", async () => {
      const server = await serve({ INBOX: inbox([]) });
      const wrong = generateTestSecret();
      const w = await connect({ port: server.port, password: wrong });
      const output = captureProcessOutput();
      let error;
      try {
        error = await refusal(w.test());
      } finally {
        const printed = output.stop();
        expect(findLeak(printed, wrong)).toBeUndefined();
      }
      expect(connectionCallReasonOf(error)).toBe("upstream_unauthorized");
      expect(findLeak(told(error), wrong)).toBeUndefined();
    });
  });

  describe("transport", () => {
    it("connects to nothing the egress list does not name for imaps", async () => {
      const server = await serve({ INBOX: inbox([]) });
      const w = await connect({
        port: server.port,
        password: server.password,
        allow: [{ host: HOST, port: server.port, protocol: "https" }]
      });
      expect(await reasonOf(w.test())).toBe("egress_denied");
      expect(server.connections()).toBe(0);
    });

    it("is not opened by allowPublicHttps", async () => {
      const checker = createEgressChecker({
        allow: [],
        allowPublicHttps: true,
        resolve: () => Promise.resolve([{ address: "93.184.215.14", family: 4 }])
      });
      expect(await reasonOf(checker.check({ protocol: "imaps", host: HOST, port: 993 }))).toBe(
        "egress_denied"
      );
    });

    it("refuses plain IMAP on port 143 in the settings", () => {
      const settings = { host: HOST, port: 143, username: USERNAME, folders: ["INBOX"] };
      expect(type.settingsSchema.safeParse(settings).success).toBe(false);
      expect(type.settingsSchema.safeParse({ ...settings, port: 993 }).success).toBe(true);
      expect(type.settingsSchema.safeParse({ ...settings, port: 993, password: "x" }).success).toBe(
        false
      );
    });

    it("sends no login to a server that speaks plain IMAP or offers STARTTLS", async () => {
      const server = await serve({ INBOX: inbox([]) }, { tls: false, capabilities: ["STARTTLS"] });
      const w = await connect({ port: server.port, password: server.password });
      expect(await reasonOf(w.test())).toBe("connection_unavailable");
      expect(server.connections()).toBe(1);
      expect(server.commands).toEqual([]);
    });

    it("sends no login to a server whose certificate names another host", async () => {
      const other = makeTestCertificate("other.example.test");
      const before = getCACertificates("default");
      setDefaultCACertificates([...before, other.authority]);
      try {
        const server = await serve({ INBOX: inbox([]) }, { tls: other });
        const w = await connect({ port: server.port, password: server.password });
        expect(await reasonOf(w.test())).toBe("connection_unavailable");
        expect(server.commands).toEqual([]);
      } finally {
        setDefaultCACertificates(before);
      }
    });
  });

  describe("the type", () => {
    it("binds the secret to the server and a digest of the user name, never the name", () => {
      const of = (settings: JsonObject) => required(connectionOriginOf(type, { settings }));
      const base = { host: HOST, port: 993, username: USERNAME, folders: ["INBOX"] };
      const origin = of(base);
      expect(origin).not.toContain(USERNAME);
      expect(origin).not.toContain("desk");
      expect(origin.startsWith(`imaps://${HOST}:993`)).toBe(true);
      expect(of({ ...base, folders: ["INBOX", "Orders"] })).toBe(origin);
      expect(of({ ...base, username: "other@example.test" })).not.toBe(origin);
      expect(of({ ...base, host: "mail2.example.test" })).not.toBe(origin);
      expect(of({ ...base, port: 1993 })).not.toBe(origin);
    });

    it("makes every call personal and accepts the exposure agent only", () => {
      expect(type.privateResults).toBe(true);
      expect(connectionCallsArePersonal({ credentialMode: "shared" }, type)).toBe(true);
      const registry = createConnectorTypeRegistry([type]);
      const config = connectionConfigSchema.parse(
        connection("mailbox", {
          connectorType: IMAP_CONNECTOR_TYPE,
          settings: { host: HOST, username: USERNAME },
          authScheme: "password",
          operations: [
            {
              name: "search_messages",
              effect: "reading",
              exposure: ["agent", "workflow"],
              enabled: true
            },
            { name: "get_message", effect: "reading", exposure: ["bridge"], enabled: true }
          ]
        })
      );
      const issues = findConnectorTypeIssues(registry, config);
      expect(issues.map((issue) => issue.path)).toEqual([
        ["operations", 0, "exposure"],
        ["operations", 1, "exposure"]
      ]);
      expect(
        Object.fromEntries(
          (type.catalog ?? []).map((operation) => [operation.name, operation.proposedEffect])
        )
      ).toEqual({
        list_folders: "reading",
        search_messages: "reading",
        get_message: "reading",
        save_attachments: "reading",
        create_draft: "changing",
        move_message: "changing",
        mark_read: "changing",
        flag_messages: "changing",
        create_folder: "changing"
      });
    });
  });
});
