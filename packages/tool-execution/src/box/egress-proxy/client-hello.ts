// The first bytes of a tunnel through the egress proxy (agent-workspace.md, The egress proxy):
// a TLS ClientHello, read across records split anywhere, at most `CLIENT_HELLO_MAX_BYTES`. Only
// what the proxy needs is read: the server name and whether Encrypted Client Hello is offered.
// The reader uses no TLS library and repairs nothing: whatever it does not know refuses.

/** The most bytes the hello and the records that carry it may take. */
export const CLIENT_HELLO_MAX_BYTES = 16 * 1024;

const RECORD_HEADER_BYTES = 5;
const HANDSHAKE_HEADER_BYTES = 4;
const CONTENT_TYPE_HANDSHAKE = 0x16;
const HANDSHAKE_CLIENT_HELLO = 0x01;
const EXTENSION_SERVER_NAME = 0x0000;
/**
 * Encrypted Client Hello (RFC 9849) and the drafts before it (`0xfe01` to `0xfe0d`), and the
 * encrypted server name that came first (`0xffce`). With any of them the outer name says
 * nothing about the site reached.
 */
function isEncryptedHelloExtension(type: number): boolean {
  return (type >= 0xfe01 && type <= 0xfe0d) || type === 0xffce;
}

/** Why a tunnel's first bytes are refused. */
export type ClientHelloRefusal =
  | "not_tls"
  | "not_client_hello"
  | "too_large"
  | "malformed"
  | "duplicate_extension"
  | "no_server_name"
  | "encrypted_client_hello";

export type ClientHelloRead =
  | { state: "more" }
  | { state: "refused"; reason: ClientHelloRefusal }
  /** `bytes` is everything read so far, to be sent on as it came. */
  | { state: "done"; serverName: string; bytes: Buffer };

/** Reads one ClientHello from the chunks of a stream, in the order they arrive. */
export class ClientHelloReader {
  private buffered = Buffer.alloc(0);
  private finished: ClientHelloRead | undefined;

  push(chunk: Buffer): ClientHelloRead {
    if (this.finished) return this.finished;
    if (this.buffered.length + chunk.length > CLIENT_HELLO_MAX_BYTES) {
      // What was read may already be whole: only the bytes beyond it are over the cap.
      const room = CLIENT_HELLO_MAX_BYTES - this.buffered.length;
      this.buffered = Buffer.concat([this.buffered, chunk.subarray(0, room)]);
      const within = this.read();
      if (within.state === "refused") return this.finish(within);
      if (within.state === "more") return this.finish({ state: "refused", reason: "too_large" });
      return this.finish({ ...within, bytes: Buffer.concat([within.bytes, chunk.subarray(room)]) });
    }
    this.buffered = Buffer.concat([this.buffered, chunk]);
    const read = this.read();
    return read.state === "more" ? read : this.finish(read);
  }

  private finish(read: ClientHelloRead): ClientHelloRead {
    this.finished = read;
    this.buffered = Buffer.alloc(0);
    return read;
  }

  private read(): ClientHelloRead {
    const all = this.buffered;
    const fragments: Buffer[] = [];
    let handshakeBytes = 0;
    let position = 0;
    for (;;) {
      if (all.length - position < RECORD_HEADER_BYTES) {
        // A first byte that is no handshake record is known before its header is whole.
        if (position === 0 && all.length > 0 && all[0] !== CONTENT_TYPE_HANDSHAKE)
          return { state: "refused", reason: "not_tls" };
        return { state: "more" };
      }
      const type = all[position];
      const major = all[position + 1];
      const minor = all[position + 2] ?? 0;
      const length = all.readUInt16BE(position + 3);
      if (type !== CONTENT_TYPE_HANDSHAKE) return { state: "refused", reason: "not_tls" };
      // The record version of a ClientHello: TLS 1.0 to 1.2 (TLS 1.3 keeps 1.0 or 1.2 here).
      if (major !== 3 || minor < 1 || minor > 3) return { state: "refused", reason: "not_tls" };
      if (length === 0 || length > CLIENT_HELLO_MAX_BYTES)
        return { state: "refused", reason: "malformed" };
      if (position + RECORD_HEADER_BYTES + length > CLIENT_HELLO_MAX_BYTES)
        return { state: "refused", reason: "too_large" };
      if (all.length - position - RECORD_HEADER_BYTES < length) return { state: "more" };
      fragments.push(
        all.subarray(position + RECORD_HEADER_BYTES, position + RECORD_HEADER_BYTES + length)
      );
      handshakeBytes += length;
      position += RECORD_HEADER_BYTES + length;
      if (handshakeBytes < HANDSHAKE_HEADER_BYTES) continue;
      const handshake = Buffer.concat(fragments);
      if (handshake[0] !== HANDSHAKE_CLIENT_HELLO)
        return { state: "refused", reason: "not_client_hello" };
      const bodyLength = handshake.readUIntBE(1, 3);
      if (HANDSHAKE_HEADER_BYTES + bodyLength > CLIENT_HELLO_MAX_BYTES)
        return { state: "refused", reason: "too_large" };
      if (handshake.length < HANDSHAKE_HEADER_BYTES + bodyLength) continue;
      // The records that carry the hello carry nothing else.
      if (handshake.length !== HANDSHAKE_HEADER_BYTES + bodyLength)
        return { state: "refused", reason: "malformed" };
      const parsed = parseClientHelloBody(handshake.subarray(HANDSHAKE_HEADER_BYTES));
      if ("reason" in parsed) return { state: "refused", reason: parsed.reason };
      return { state: "done", serverName: parsed.serverName, bytes: all };
    }
  }
}

/** A cursor over bytes that refuses every read past their end. */
class Cursor {
  private position = 0;
  constructor(private readonly bytes: Buffer) {}
  get remaining(): number {
    return this.bytes.length - this.position;
  }
  take(length: number): Buffer | undefined {
    if (length < 0 || length > this.remaining) return undefined;
    const taken = this.bytes.subarray(this.position, this.position + length);
    this.position += length;
    return taken;
  }
  u8(): number | undefined {
    return this.take(1)?.readUInt8(0);
  }
  u16(): number | undefined {
    return this.take(2)?.readUInt16BE(0);
  }
}

function parseClientHelloBody(
  body: Buffer
): { serverName: string } | { reason: ClientHelloRefusal } {
  const cursor = new Cursor(body);
  const version = cursor.u16();
  if (version === undefined || version < 0x0301 || version > 0x0303) return { reason: "malformed" };
  if (!cursor.take(32)) return { reason: "malformed" };
  const sessionIdLength = cursor.u8();
  if (sessionIdLength === undefined || sessionIdLength > 32 || !cursor.take(sessionIdLength))
    return { reason: "malformed" };
  const suitesLength = cursor.u16();
  if (
    suitesLength === undefined ||
    suitesLength < 2 ||
    suitesLength % 2 !== 0 ||
    !cursor.take(suitesLength)
  )
    return { reason: "malformed" };
  const compressionLength = cursor.u8();
  if (compressionLength === undefined || compressionLength < 1 || !cursor.take(compressionLength))
    return { reason: "malformed" };
  if (cursor.remaining === 0) return { reason: "no_server_name" };
  const extensionsLength = cursor.u16();
  if (extensionsLength === undefined || extensionsLength !== cursor.remaining)
    return { reason: "malformed" };
  const seen = new Set<number>();
  let serverName: string | undefined;
  while (cursor.remaining > 0) {
    const type = cursor.u16();
    const length = cursor.u16();
    const data = length === undefined ? undefined : cursor.take(length);
    if (type === undefined || data === undefined) return { reason: "malformed" };
    if (seen.has(type)) return { reason: "duplicate_extension" };
    seen.add(type);
    if (isEncryptedHelloExtension(type)) return { reason: "encrypted_client_hello" };
    if (type === EXTENSION_SERVER_NAME) {
      const name = parseServerName(data);
      if (name === undefined) return { reason: "malformed" };
      serverName = name;
    }
  }
  return serverName === undefined ? { reason: "no_server_name" } : { serverName };
}

/** The one `host_name` of a server name extension, printable ASCII, or nothing. */
function parseServerName(data: Buffer): string | undefined {
  const cursor = new Cursor(data);
  const listLength = cursor.u16();
  if (listLength === undefined || listLength !== cursor.remaining) return undefined;
  const nameType = cursor.u8();
  const nameLength = cursor.u16();
  const name = nameLength === undefined ? undefined : cursor.take(nameLength);
  // One entry, of type `host_name`: a second name is never chosen between.
  if (nameType !== 0 || name === undefined || name.length === 0 || cursor.remaining !== 0)
    return undefined;
  if (!name.every((byte) => byte > 0x20 && byte < 0x7f)) return undefined;
  return name.toString("ascii");
}
