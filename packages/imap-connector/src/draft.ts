import { randomUUID } from "node:crypto";

// A draft as the mailbox stores it: one RFC 5322 message with a plain UTF-8 text body, built
// here without a library. Every value that reaches a header was checked before (an address, a
// name or subject without a line break), and every header that holds more than plain ASCII is
// written as RFC 2047 encoded words, so nothing the model wrote can add a header or a part.

export interface DraftAddress {
  name?: string;
  /** `local@domain`, ASCII only. */
  address: string;
}

/** A file a draft carries: its name, media type and bytes. */
export interface DraftFile {
  name: string;
  type: string;
  bytes: Buffer;
}

export interface Draft {
  from?: DraftAddress;
  to: readonly DraftAddress[];
  cc: readonly DraftAddress[];
  subject: string;
  text: string;
  /** The Message-ID of the message the draft answers, with its angle brackets. */
  inReplyTo?: string;
  /** The thread the draft answers, oldest first, each with its angle brackets. */
  references?: readonly string[];
  /** Files the draft carries, in order; the draft is `multipart/mixed` where there is one. */
  attachments?: readonly DraftFile[];
  date: Date;
}

/** A plain address: dot-atom local part, a host name with at least one dot. ASCII only. */
const ADDRESS =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/u;
const ADDRESS_MAX_CHARS = 254;
const NAME_MAX_CHARS = 200;
/** `Name <address>`, the name optionally in double quotes. */
const NAMED = /^\s*(?:"([^"]*)"|([^<>"]*?))\s*<([^<>\s]+)>\s*$/u;
const CONTROLS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** One message id as it travels: `<…>` of printable ASCII, without space or brackets inside. */
const MESSAGE_ID = /<[\x21-\x3b\x3d\x3f-\x7e]{1,994}>/gu;
/** How many ids a References header keeps: the first and the latest ones. */
const REFERENCES_MAX = 20;

/** The address of `Name <a@b>` or `a@b`; undefined for anything else. */
export function readAddress(value: string): DraftAddress | undefined {
  const named = NAMED.exec(value);
  const address = (named?.[3] ?? value).trim();
  if (address.length > ADDRESS_MAX_CHARS || !ADDRESS.test(address)) return undefined;
  const name = (named?.[1] ?? named?.[2] ?? "").trim();
  if (name.length > NAME_MAX_CHARS || CONTROLS.test(name)) return undefined;
  return name === "" ? { address } : { name, address };
}

/** The message ids in a header value, at most REFERENCES_MAX: the first and the latest. */
export function messageIdsOf(value: string | undefined): string[] {
  const ids = value?.match(MESSAGE_ID) ?? [];
  if (ids.length <= REFERENCES_MAX) return ids;
  return [ids[0] ?? "", ...ids.slice(ids.length - REFERENCES_MAX + 1)];
}

const ASCII_PRINTABLE = /^[\x20-\x7e]*$/u;
/** Bytes of UTF-8 in one encoded word: 45 bytes are 60 characters of base64. */
const WORD_BYTES = 45;

/** RFC 2047 encoded words of the text, each at most 75 characters, never splitting a character. */
function encodedWords(value: string): string[] {
  const words: string[] = [];
  let chunk = "";
  for (const char of value) {
    if (Buffer.byteLength(chunk + char) > WORD_BYTES) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk !== "" || words.length === 0) words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word, "utf8").toString("base64")}?=`);
}

/** A header value of free text: as it is where it is short ASCII, else encoded and folded. */
function textValue(value: string): string {
  if (ASCII_PRINTABLE.test(value) && value.length <= 900 && !/=\?/u.test(value)) return value;
  return encodedWords(value).join("\r\n ");
}

function addressValue({ name, address }: DraftAddress): string {
  if (name === undefined) return address;
  const shown =
    ASCII_PRINTABLE.test(name) && !/=\?/u.test(name)
      ? `"${name.replace(/[\\"]/gu, (char) => `\\${char}`)}"`
      : encodedWords(name).join(" ");
  return `${shown} <${address}>`;
}

function addressesValue(list: readonly DraftAddress[]): string {
  return list.map(addressValue).join(",\r\n ");
}

/** RFC 5322 date in UTC: `Wed, 18 Nov 2026 09:30:00 +0000`. */
function dateValue(date: Date): string {
  return date.toUTCString().replace(/GMT$/u, "+0000");
}

/** Base64 in lines of 76 characters (RFC 2045). */
function base64Lines(bytes: Buffer): string {
  return (bytes.toString("base64").match(/.{1,76}/gu) ?? []).join("\r\n");
}

type Header = [name: string, value: string];

/** One MIME entity: the headers that describe its content, and its body as it travels. */
interface MimeEntity {
  headers: Header[];
  body: string;
}

/** The draft's text as one `text/plain` entity in UTF-8, base64 in lines of 76. */
function textEntity(text: string): MimeEntity {
  const lines = text.replace(/\r\n?/gu, "\n").replace(/\n/gu, "\r\n");
  return {
    headers: [
      ["Content-Type", "text/plain; charset=utf-8"],
      ["Content-Transfer-Encoding", "base64"]
    ],
    body: base64Lines(Buffer.from(lines, "utf8"))
  };
}

/** `type/subtype` of tokens (RFC 2045), lower case; anything else travels as octet-stream. */
const MEDIA_TYPE = /^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,64}$/u;
const FILE_NAME_MAX_CHARS = 200;
/** A file name that travels as a plain quoted parameter: short printable ASCII, no quote. */
const PLAIN_FILE_NAME = /^[\x20-\x7e]{1,60}$/u;
/** The characters RFC 2231 leaves as they are in an extended value; every other byte is %XX. */
const ATTRIBUTE_CHAR = /[A-Za-z0-9!#$&+\-.^_`|~]/u;
/** Characters of one RFC 2231 continuation, so each header line stays short. */
const CONTINUATION_CHARS = 60;

function mediaTypeOf(type: string): string {
  const lower = type.trim().toLowerCase();
  return MEDIA_TYPE.test(lower) ? lower : "application/octet-stream";
}

/** The name a file travels under: its last path part, one line, at most 200 characters. */
function fileNameOf(name: string): string {
  const last = name.split(/[\\/]/u).at(-1) ?? "";
  const clean = [...last.replace(new RegExp(CONTROLS, "gu"), "").trim()]
    .slice(0, FILE_NAME_MAX_CHARS)
    .join("")
    .trim();
  return clean === "" || clean === "." || clean === ".." ? "attachment" : clean;
}

/** RFC 2231 extended value of the name in UTF-8, cut into continuations of whole escapes. */
function extendedValue(name: string): string[] {
  const escaped = [...Buffer.from(name, "utf8")].map((byte) => {
    const char = String.fromCharCode(byte);
    return byte < 0x80 && ATTRIBUTE_CHAR.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  });
  const pieces: string[] = [];
  let piece = "utf-8''";
  for (const one of escaped) {
    if (piece.length + one.length > CONTINUATION_CHARS) {
      pieces.push(piece);
      piece = "";
    }
    piece += one;
  }
  pieces.push(piece);
  return pieces;
}

/**
 * The name as the parameters of Content-Type and Content-Disposition: a plain quoted value
 * where it is short ASCII, else `name` as RFC 2047 encoded words, which most mail programs
 * read, and `filename*` as RFC 2231 continuations in UTF-8, which the standard says.
 */
function nameParameters(name: string): { type: string; disposition: string } {
  if (PLAIN_FILE_NAME.test(name) && !/["\\]|=\?/u.test(name))
    return { type: `name="${name}"`, disposition: `filename="${name}"` };
  const pieces = extendedValue(name);
  return {
    type: `name="${encodedWords(name).join("\r\n  ")}"`,
    disposition:
      pieces.length === 1
        ? `filename*=${pieces[0] ?? ""}`
        : pieces.map((piece, index) => `filename*${index}*=${piece}`).join(";\r\n ")
  };
}

/** One file of the draft as an attachment entity, base64 in lines of 76. */
function fileEntity(file: DraftFile): MimeEntity {
  const { type, disposition } = nameParameters(fileNameOf(file.name));
  return {
    headers: [
      ["Content-Type", `${mediaTypeOf(file.type)};\r\n ${type}`],
      ["Content-Disposition", `attachment;\r\n ${disposition}`],
      ["Content-Transfer-Encoding", "base64"]
    ],
    body: base64Lines(file.bytes)
  };
}

const headerLines = (headers: readonly Header[]): string =>
  headers.map(([name, value]) => `${name}: ${value}\r\n`).join("");

/**
 * The draft's content: the text alone, or, where it carries files, `multipart/mixed` of the
 * text entity and one entity per file. Every entity's body is base64, whose alphabet holds no
 * `_`, so no line of it can be the boundary.
 */
function contentOf(draft: Draft): MimeEntity {
  const text = textEntity(draft.text);
  const files = draft.attachments ?? [];
  if (files.length === 0) return text;
  const boundary = `=_part_${randomUUID()}`;
  const entities = [text, ...files.map(fileEntity)];
  return {
    headers: [["Content-Type", `multipart/mixed;\r\n boundary="${boundary}"`]],
    body: [
      ...entities.map(
        (entity) => `--${boundary}\r\n${headerLines(entity.headers)}\r\n${entity.body}\r\n`
      ),
      `--${boundary}--`
    ].join("")
  };
}

/** The draft as the bytes that APPEND sends, and the Message-ID it carries. */
export function buildDraft(draft: Draft): { bytes: Buffer; messageId: string } {
  const domain = draft.from?.address.split("@")[1] ?? "draft.invalid";
  const messageId = `<${randomUUID()}@${domain}>`;
  const content = contentOf(draft);
  const headers: Header[] = [
    ...(draft.from === undefined ? [] : [["From", addressValue(draft.from)] as Header]),
    ...(draft.to.length === 0 ? [] : [["To", addressesValue(draft.to)] as Header]),
    ...(draft.cc.length === 0 ? [] : [["Cc", addressesValue(draft.cc)] as Header]),
    ["Subject", textValue(draft.subject)],
    ["Date", dateValue(draft.date)],
    ["Message-ID", messageId],
    ...(draft.inReplyTo === undefined ? [] : [["In-Reply-To", draft.inReplyTo] as Header]),
    ...(draft.references === undefined || draft.references.length === 0
      ? []
      : [["References", draft.references.join("\r\n ")] as Header]),
    ["MIME-Version", "1.0"],
    ...content.headers
  ];
  return {
    bytes: Buffer.from(`${headerLines(headers)}\r\n${content.body}\r\n`, "utf8"),
    messageId
  };
}
