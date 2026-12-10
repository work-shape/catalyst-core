import { lookup } from "node:dns/promises";
import { connect, createServer, isIP, type Server, type Socket } from "node:net";
import {
  boxEgressHostName,
  boxEgressRuleMatches,
  type BoxEgressRule
} from "@work-shape/catalyst-core";
import { isBlockedIpAddress } from "@work-shape/catalyst-web-access";
import { ClientHelloReader, type ClientHelloRefusal } from "./client-hello";

// The egress proxy of one box with network (agent-workspace.md, The egress proxy). It runs as
// the box's sidecar, its rules fixed by its start arguments. A box reaches it by address and
// asks with HTTP CONNECT; nothing else is served. In order:
// - the CONNECT host is a name, never an address, and host and port match a rule;
// - the proxy resolves the name itself, and every address it gets must be public, by the one
//   classifier the egress checker of Connections judges public entries by (`isBlockedIpAddress`
//   of web-access: private, loopback, link-local, metadata, multicast, reserved, and an IPv6
//   address that carries one: mapped, NAT64, 6to4, Teredo);
// - the box's first bytes in the tunnel must be a TLS ClientHello whose server name is the
//   CONNECT host and which offers no Encrypted Client Hello;
// - only then does the proxy connect, to the address it checked, and send on what it read.
// It never terminates TLS: it sees no path, header or body, and logs host, port, outcome and
// byte counts only.

/** How long a box has for its CONNECT request, and for its ClientHello after the answer. */
export const EGRESS_PROXY_HEAD_TIMEOUT_MS = 5_000;
/** The most bytes of a CONNECT request with its headers. */
const REQUEST_MAX_BYTES = 8 * 1024;
const RESOLVE_TIMEOUT_MS = 5_000;
const CONNECT_TIMEOUT_MS = 10_000;
/** A tunnel without a byte either way for this long is closed. */
const IDLE_TIMEOUT_MS = 5 * 60_000;
/** Tunnels at once: what a sidecar of 64 MiB holds with room. */
const MAX_TUNNELS = 64;

export type EgressRefusalReason =
  | "not_connect"
  | "malformed_request"
  | "address"
  | "not_a_name"
  | "unlisted"
  | "unresolved"
  | "blocked_address"
  | "server_name_mismatch"
  | ClientHelloRefusal
  | "timeout";

/** How a tunnel ended: passed through, refused by a rule or a check, or failed upstream. */
export const EGRESS_TUNNEL_OUTCOMES = ["allowed", "refused", "failed"] as const;
export type EgressTunnelOutcome = (typeof EGRESS_TUNNEL_OUTCOMES)[number];

/** One line of the sidecar's log: a tunnel and how it ended. Never a path, header or byte. */
export interface EgressTunnelRecord {
  /** Counts up from one per sidecar, so a reader skips what it has read. */
  seq: number;
  host: string;
  port: number;
  outcome: EgressTunnelOutcome;
  reason?: EgressRefusalReason | "upstream_unreachable";
  up: number;
  down: number;
}

export type EgressProxyResolver = (host: string) => Promise<{ address: string; family: number }[]>;

export interface EgressProxyOptions {
  rules: readonly BoxEgressRule[];
  log: (record: EgressTunnelRecord) => void;
  /** The system resolver unless given; tests give their own. */
  resolve?: EgressProxyResolver;
  /** Opens the connection out; tests point it elsewhere. */
  connectOut?: (target: { address: string; family: number; port: number }) => Socket;
  /** Replaces the five seconds for a request and for a hello. */
  headTimeoutMs?: number;
}

const systemResolver: EgressProxyResolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map(({ address, family }) => ({
    address,
    family
  }));

/** The proxy as a server; the caller listens. */
export function createEgressProxy(options: EgressProxyOptions): Server {
  const resolve = options.resolve ?? systemResolver;
  const connectOut =
    options.connectOut ??
    ((target) => connect({ host: target.address, port: target.port, family: target.family }));
  const headTimeoutMs = options.headTimeoutMs ?? EGRESS_PROXY_HEAD_TIMEOUT_MS;
  let seq = 0;
  const record = (entry: Omit<EgressTunnelRecord, "seq">) => {
    seq += 1;
    options.log({ seq, ...entry });
  };
  const server = createServer({ allowHalfOpen: false }, (socket) => {
    void handle(socket).catch(() => socket.destroy());
  });
  server.maxConnections = MAX_TUNNELS;

  async function handle(socket: Socket): Promise<void> {
    socket.on("error", () => undefined);
    const head = await readRequest(socket, headTimeoutMs);
    if ("reason" in head) {
      record({
        host: head.host ?? "",
        port: head.port ?? 0,
        outcome: "refused",
        reason: head.reason,
        up: 0,
        down: 0
      });
      answer(socket, head.reason === "not_connect" ? 405 : 400);
      return;
    }
    const { target, rest } = head;
    const refuse = (reason: EgressRefusalReason, status?: number) => {
      record({ host: target.host, port: target.port, outcome: "refused", reason, up: 0, down: 0 });
      if (status) answer(socket, status);
      else socket.destroy();
    };
    if (!options.rules.some((rule) => boxEgressRuleMatches(rule, target.host, target.port))) {
      refuse("unlisted", 403);
      return;
    }
    let addresses: { address: string; family: number }[];
    try {
      addresses = await withTimeout(resolve(target.host), RESOLVE_TIMEOUT_MS);
    } catch {
      refuse("unresolved", 403);
      return;
    }
    if (addresses.length === 0) {
      refuse("unresolved", 403);
      return;
    }
    // One answer that is not public refuses the name, whatever the others are.
    if (
      addresses.some((answer) => isIP(answer.address) === 0 || isBlockedIpAddress(answer.address))
    ) {
      refuse("blocked_address", 403);
      return;
    }
    const pinned = addresses.find((answer) => answer.family === 4) ?? addresses[0];
    if (!pinned) {
      refuse("unresolved", 403);
      return;
    }
    socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
    const hello = await readClientHello(socket, rest, headTimeoutMs);
    if ("reason" in hello) {
      refuse(hello.reason);
      return;
    }
    if (boxEgressHostName(hello.serverName) !== target.host) {
      refuse("server_name_mismatch");
      return;
    }
    tunnel(socket, hello.bytes, target, pinned);
  }

  function tunnel(
    socket: Socket,
    first: Buffer,
    target: { host: string; port: number },
    pinned: { address: string; family: number }
  ): void {
    let up = first.length;
    let down = 0;
    let connected = false;
    let ended = false;
    const upstream = connectOut({ ...pinned, port: target.port });
    const end = (outcome: EgressTunnelRecord["outcome"]) => {
      if (ended) return;
      ended = true;
      socket.destroy();
      upstream.destroy();
      record({
        host: target.host,
        port: target.port,
        outcome,
        ...(outcome === "failed" ? { reason: "upstream_unreachable" as const } : {}),
        up,
        down
      });
    };
    const connectTimer = setTimeout(() => end("failed"), CONNECT_TIMEOUT_MS);
    upstream.on("connect", () => {
      clearTimeout(connectTimer);
      connected = true;
      upstream.write(first);
      socket.on("data", (chunk: Buffer) => {
        up += chunk.length;
      });
      upstream.on("data", (chunk: Buffer) => {
        down += chunk.length;
      });
      socket.pipe(upstream);
      upstream.pipe(socket);
      socket.resume();
    });
    for (const side of [socket, upstream]) {
      side.setTimeout(IDLE_TIMEOUT_MS, () => end("allowed"));
      side.on("error", () => end(connected ? "allowed" : "failed"));
      side.on("close", () => {
        clearTimeout(connectTimer);
        end(connected ? "allowed" : "failed");
      });
    }
  }

  return server;
}

function answer(socket: Socket, status: number): void {
  const text = status === 403 ? "Forbidden" : status === 405 ? "Method Not Allowed" : "Bad Request";
  socket.end(
    `HTTP/1.1 ${String(status)} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
  );
}

type RequestRead =
  | { target: { host: string; port: number }; rest: Buffer }
  | { reason: EgressRefusalReason; host?: string; port?: number };

/** Reads the request line and headers of a CONNECT; the headers are never looked at. */
function readRequest(socket: Socket, timeoutMs: number): Promise<RequestRead> {
  return new Promise((resolve) => {
    let buffered = Buffer.alloc(0);
    const done = (read: RequestRead) => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.pause();
      resolve(read);
    };
    const timer = setTimeout(() => done({ reason: "timeout" }), timeoutMs);
    const onClose = () => done({ reason: "malformed_request" });
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end === -1) {
        if (buffered.length > REQUEST_MAX_BYTES) done({ reason: "malformed_request" });
        return;
      }
      if (end > REQUEST_MAX_BYTES) {
        done({ reason: "malformed_request" });
        return;
      }
      const line = buffered.subarray(0, buffered.indexOf("\r\n")).toString("latin1");
      const parsed = readRequestLine(line);
      done(
        "target" in parsed ? { target: parsed.target, rest: buffered.subarray(end + 4) } : parsed
      );
    };
    socket.on("data", onData);
    socket.on("close", onClose);
  });
}

/** The target of a request line, or why it is refused: anything but `CONNECT name:port`. */
function readRequestLine(
  line: string
):
  | { target: { host: string; port: number } }
  | { reason: EgressRefusalReason; host?: string; port?: number } {
  const match = /^([A-Z]+) (\S+) HTTP\/1\.[01]$/u.exec(line);
  if (!match) return { reason: "malformed_request" };
  const [, method = "", authority = ""] = match;
  if (method !== "CONNECT") {
    // A forwarding request names its target: kept by host and port, never by path.
    const named = absoluteTarget(authority);
    return { reason: "not_connect", ...named };
  }
  const parts = /^(\[[^\]]*\]|[^:]+):(\d{1,5})$/u.exec(authority);
  if (!parts) return { reason: "malformed_request" };
  const [, rawHost = "", rawPort = ""] = parts;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return { reason: "malformed_request" };
  if (rawHost.startsWith("[") || isIP(rawHost) !== 0) return { reason: "address", port };
  const host = boxEgressHostName(rawHost);
  if (!host) return { reason: "not_a_name", port };
  return { target: { host, port } };
}

function absoluteTarget(target: string): { host?: string; port?: number } {
  try {
    const url = new URL(target);
    const host = boxEgressHostName(url.hostname);
    const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
    return { ...(host ? { host } : {}), port };
  } catch {
    return {};
  }
}

/** Reads the ClientHello that follows the answer, within the time and byte caps. */
function readClientHello(
  socket: Socket,
  already: Buffer,
  timeoutMs: number
): Promise<{ serverName: string; bytes: Buffer } | { reason: EgressRefusalReason }> {
  return new Promise((resolve) => {
    const reader = new ClientHelloReader();
    let settled = false;
    const done = (
      read: { serverName: string; bytes: Buffer } | { reason: EgressRefusalReason }
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.pause();
      resolve(read);
    };
    const onData = (chunk: Buffer) => {
      const read = reader.push(chunk);
      if (read.state === "refused") done({ reason: read.reason });
      else if (read.state === "done") done({ serverName: read.serverName, bytes: read.bytes });
    };
    const onClose = () => done({ reason: "malformed" });
    const timer = setTimeout(() => done({ reason: "timeout" }), timeoutMs);
    socket.on("data", onData);
    socket.on("close", onClose);
    if (already.length > 0) onData(already);
    if (!settled) socket.resume();
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("failed"));
      }
    );
  });
}
