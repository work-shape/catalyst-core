import { randomBytes, randomInt } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  boxEgressRuleMatches,
  checkExecutionProfileDefinition,
  parseBoxEgressRule,
  parseBoxPackageMirror,
  type ExecutionProfileRelease
} from "@work-shape/catalyst-core";
import {
  CLIENT_HELLO_MAX_BYTES,
  ClientHelloReader,
  createEgressProxy,
  type EgressTunnelRecord
} from "@work-shape/catalyst-tool-execution";
import { clientHello, clientHelloHandshake, inRecords } from "./support/client-hello";

// The egress proxy of a box with network (agent-workspace.md, The egress proxy): its reading
// of a ClientHello whatever way the bytes arrive, and its checks before a byte goes out.

function readAll(bytes: Buffer, chunkSizes: () => number) {
  const reader = new ClientHelloReader();
  let position = 0;
  let read = reader.push(Buffer.alloc(0));
  while (position < bytes.length && read.state === "more") {
    const size = Math.max(1, chunkSizes());
    read = reader.push(bytes.subarray(position, position + size));
    position += size;
  }
  return read;
}

const whole = () => Number.MAX_SAFE_INTEGER;
const byteByByte = () => 1;

describe("the ClientHello reader", () => {
  it("reads the server name of a hello in one record, byte by byte and across records", () => {
    const handshake = clientHelloHandshake({ serverName: "pypi.org" });
    for (const bytes of [inRecords(handshake), inRecords(handshake, 7), inRecords(handshake, 1)])
      for (const chunks of [whole, byteByByte, () => randomInt(1, 40)]) {
        const read = readAll(bytes, chunks);
        expect(read).toMatchObject({ state: "done", serverName: "pypi.org" });
        if (read.state === "done") expect(read.bytes.equals(bytes)).toBe(true);
      }
  });

  it("keeps what follows the hello to send it on", () => {
    const hello = clientHello({ serverName: "pypi.org" });
    const after = Buffer.from([0x14, 0x03, 0x03, 0x00, 0x01, 0x01]);
    const read = readAll(Buffer.concat([hello, after]), whole);
    expect(read.state === "done" && read.bytes.equals(Buffer.concat([hello, after]))).toBe(true);
  });

  it("refuses an encrypted hello, a second name, no name and what is no TLS", () => {
    expect(readAll(clientHello({ serverName: "pypi.org", encrypted: true }), whole)).toEqual({
      state: "refused",
      reason: "encrypted_client_hello"
    });
    expect(
      readAll(clientHello({ serverName: "pypi.org", duplicateServerName: "evil.example" }), whole)
    ).toEqual({ state: "refused", reason: "duplicate_extension" });
    expect(
      readAll(clientHello({ serverName: "pypi.org", secondNameInList: "evil.example" }), whole)
    ).toEqual({ state: "refused", reason: "malformed" });
    expect(readAll(clientHello({}), whole)).toEqual({ state: "refused", reason: "no_server_name" });
    expect(readAll(Buffer.from("GET / HTTP/1.1\r\nHost: pypi.org\r\n\r\n"), byteByByte)).toEqual({
      state: "refused",
      reason: "not_tls"
    });
    // A TLS record of another type before the hello: an alert, or application data.
    expect(readAll(Buffer.from([0x17, 0x03, 0x03, 0x00, 0x02, 0x01, 0x00]), whole)).toEqual({
      state: "refused",
      reason: "not_tls"
    });
  });

  it("refuses a hello beyond its cap, whole or split into records that add up past it", () => {
    expect(
      readAll(clientHello({ serverName: "pypi.org", paddingBytes: CLIENT_HELLO_MAX_BYTES }), whole)
    ).toMatchObject({ state: "refused", reason: "too_large" });
    // A hello that fits by itself, in records whose headers take it past the cap.
    const handshake = clientHelloHandshake({ serverName: "pypi.org", paddingBytes: 4_000 });
    expect(readAll(inRecords(handshake, 1), () => randomInt(1, 500))).toMatchObject({
      state: "refused",
      reason: "too_large"
    });
  });

  it("refuses handshake bytes beyond the hello in its records", () => {
    const handshake = clientHelloHandshake({ serverName: "pypi.org" });
    const trailing = Buffer.concat([handshake, Buffer.from([0x0b, 0, 0, 0])]);
    expect(readAll(inRecords(trailing), whole)).toEqual({ state: "refused", reason: "malformed" });
  });

  it("never throws on altered bytes, answers alike however they arrive, and names only printable hosts", () => {
    const base = clientHello({ serverName: "registry.npmjs.org", paddingBytes: 100 });
    for (let round = 0; round < 3_000; round += 1) {
      const bytes = Buffer.from(base);
      for (let flips = randomInt(1, 6); flips > 0; flips -= 1)
        bytes[randomInt(0, bytes.length)] = randomInt(0, 256);
      const cut = round % 5 === 0 ? bytes.subarray(0, randomInt(1, bytes.length)) : bytes;
      const first = readAll(cut, whole);
      const second = readAll(cut, () => randomInt(1, 17));
      expect(second.state).toBe(first.state);
      if (first.state === "done") {
        expect(first.serverName).toMatch(/^[\x21-\x7e]+$/u);
        expect(second.state === "done" && second.serverName).toBe(first.serverName);
      }
      if (first.state === "refused") expect(second).toEqual(first);
    }
    for (let round = 0; round < 500; round += 1)
      expect(readAll(randomBytes(randomInt(1, 2_000)), whole).state).not.toBe("done");
  });
});

describe("the egress rules", () => {
  it("takes names and one leading wildcard label, never an address or a range", () => {
    expect(parseBoxEgressRule({ host: "PyPI.org" })).toEqual({
      rule: { host: "pypi.org", port: 443 }
    });
    expect(parseBoxEgressRule({ host: "*.pythonhosted.org", port: 443 })).toMatchObject({
      rule: { host: "*.pythonhosted.org" }
    });
    for (const [host, issue] of [
      ["10.0.0.1", "host_is_address"],
      ["[::1]", "host_is_address"],
      ["::ffff:7f00:1", "host_is_address"],
      ["10.0.0.0/8", "host_is_range"],
      ["*.com", "host_not_a_name"],
      ["localhost", "host_not_a_name"],
      ["0x7f.1", "host_is_address"],
      ["evil.2130706433", "host_not_a_name"],
      ["a.*.example.com", "host_not_a_name"],
      ["example.com.", "host_not_a_name"]
    ] as const)
      expect(parseBoxEgressRule({ host })).toEqual({ issue });
    expect(parseBoxEgressRule({ host: "example.com", port: 0 })).toEqual({ issue: "port" });
  });

  it("lets a wildcard stand for exactly one label, on its port only", () => {
    const rule = { host: "*.example.com", port: 443 };
    expect(boxEgressRuleMatches(rule, "files.example.com", 443)).toBe(true);
    expect(boxEgressRuleMatches(rule, "example.com", 443)).toBe(false);
    expect(boxEgressRuleMatches(rule, "a.b.example.com", 443)).toBe(false);
    expect(boxEgressRuleMatches(rule, "evilexample.com", 443)).toBe(false);
    expect(boxEgressRuleMatches(rule, "files.example.com", 80)).toBe(false);
  });

  it("takes a mirror only as an https address without a credential or a query", () => {
    expect(parseBoxPackageMirror("https://pypi.org/simple")).toEqual({
      url: "https://pypi.org/simple",
      rule: { host: "pypi.org", port: 443 }
    });
    expect(parseBoxPackageMirror("https://user:pass@pypi.org/simple")).toEqual({
      issue: "credentials"
    });
    expect(parseBoxPackageMirror("https://pypi.org/simple?token=x")).toEqual({ issue: "query" });
    expect(parseBoxPackageMirror("https://pypi.org/simple?")).toEqual({ issue: "query" });
    expect(parseBoxPackageMirror("http://pypi.org/simple")).toEqual({ issue: "not_https" });
    expect(parseBoxPackageMirror("https://10.1.2.3/simple")).toEqual({ issue: "host_not_a_name" });
    expect(parseBoxPackageMirror("https://0x7f.1/simple")).toEqual({ issue: "host_not_a_name" });
  });

  it("refuses a profile beyond the release, and network where production data needs a sandbox host", () => {
    const release: ExecutionProfileRelease = {
      images: ["runner"],
      ceilings: {
        cpu: 1,
        memoryBytes: 4 * 1024 ** 3,
        pids: 128,
        diskBytes: 1024 ** 3,
        commandTimeoutSeconds: 900,
        lifetimeSeconds: 7_200,
        idleTimeoutSeconds: 900
      },
      standardRevision: 2
    };
    const networked = {
      image: "runner",
      limits: {},
      network: { mode: "allowlist" as const, allow: [{ host: "pypi.org", port: 443 }] },
      packages: {}
    };
    expect(checkExecutionProfileDefinition("py", networked, release).network).toEqual(
      networked.network
    );
    const reasonOf = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return z.object({ details: z.object({ reason: z.string() }) }).parse(error).details.reason;
      }
      return undefined;
    };
    expect(reasonOf(() => checkExecutionProfileDefinition("standard", networked, release))).toBe(
      "release_profile"
    );
    expect(
      reasonOf(() =>
        checkExecutionProfileDefinition("py", { ...networked, limits: { pids: 4096 } }, release)
      )
    ).toBe("above_ceiling");
    expect(
      reasonOf(() =>
        checkExecutionProfileDefinition("py", { ...networked, image: "anything" }, release)
      )
    ).toBe("image_not_in_release");
    expect(
      reasonOf(() =>
        checkExecutionProfileDefinition("py", networked, {
          ...release,
          networkRefusal: "separate_host_required"
        })
      )
    ).toBe("separate_host_required");
    expect(
      reasonOf(() =>
        checkExecutionProfileDefinition(
          "py",
          {
            ...networked,
            network: { mode: "none" },
            packages: { pypi: "https://pypi.org/simple" }
          },
          release
        )
      )
    ).toBe("mirror_needs_network");
  });
});

/** A server that stands for every host out there: it records what reached it and echoes. */
async function outside(): Promise<{
  server: Server;
  port: number;
  received: Buffer[];
  connections: number;
}> {
  const state = { received: [] as Buffer[], connections: 0 };
  const server = createServer((socket) => {
    state.connections += 1;
    socket.on("data", (chunk: Buffer) => {
      state.received.push(chunk);
      socket.write(chunk);
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(state, { server, port: portOf(server) });
}

const ANSWERS: Record<string, { address: string; family: number }[]> = {
  "pypi.org": [{ address: "151.101.0.223", family: 4 }],
  "files.pythonhosted.org": [{ address: "151.101.64.223", family: 4 }],
  "inside.example.com": [{ address: "10.0.0.7", family: 4 }],
  "metadata.example.com": [{ address: "169.254.169.254", family: 4 }],
  "mixed.example.com": [
    { address: "151.101.0.223", family: 4 },
    { address: "192.168.1.1", family: 4 }
  ],
  "mapped.example.com": [{ address: "::ffff:127.0.0.1", family: 6 }],
  "nat64.example.com": [{ address: "64:ff9b::a9fe:a9fe", family: 6 }],
  "teredo.example.com": [{ address: "2001:0:4136:e378:8000:63bf:3fff:fdd2", family: 6 }],
  "local-nat64.example.com": [{ address: "64:ff9b:1::a9fe:a9fe", family: 6 }]
};

describe("the egress proxy", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))
    );
  });

  async function start() {
    const target = await outside();
    const records: EgressTunnelRecord[] = [];
    const proxy = createEgressProxy({
      rules: [...Object.keys(ANSWERS).map((host) => ({ host, port: 443 }))],
      log: (record) => records.push(record),
      resolve: (host) =>
        ANSWERS[host] ? Promise.resolve(ANSWERS[host]) : Promise.reject(new Error("NXDOMAIN")),
      connectOut: () => connect({ host: "127.0.0.1", port: target.port }),
      headTimeoutMs: 1_000
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    servers.push(proxy, target.server);
    const port = portOf(proxy);
    return { target, records, port };
  }

  /** Sends bytes through a CONNECT and answers the status and what came back before the end. */
  function tunnel(
    port: number,
    request: string,
    after?: Buffer
  ): Promise<{ status: string; back: Buffer }> {
    return new Promise((resolve) => {
      const socket: Socket = connect({ host: "127.0.0.1", port });
      let received = Buffer.alloc(0);
      let sent = false;
      socket.on("data", (chunk: Buffer) => {
        received = Buffer.concat([received, chunk]);
        const end = received.indexOf("\r\n\r\n");
        if (
          end !== -1 &&
          !sent &&
          after &&
          received.toString("latin1").startsWith("HTTP/1.1 200")
        ) {
          sent = true;
          socket.write(after);
          setTimeout(() => socket.end(), 300);
        }
      });
      const finish = () => {
        const end = received.indexOf("\r\n\r\n");
        resolve({
          status: received.subarray(0, received.indexOf("\r\n")).toString("latin1"),
          back: end === -1 ? Buffer.alloc(0) : received.subarray(end + 4)
        });
      };
      socket.on("close", finish);
      socket.on("error", () => undefined);
      socket.write(request);
    });
  }

  const connectTo = (authority: string) =>
    `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`;

  it("tunnels a hello whose name is the CONNECT host, to the address it checked", async () => {
    const { target, records, port } = await start();
    const hello = clientHello({ serverName: "pypi.org" });
    const result = await tunnel(port, connectTo("pypi.org:443"), hello);
    expect(result.status).toBe("HTTP/1.1 200 Connection established");
    expect(Buffer.concat(target.received).equals(hello)).toBe(true);
    expect(result.back.equals(hello)).toBe(true);
    await expect
      .poll(() => records.at(-1))
      .toMatchObject({
        host: "pypi.org",
        port: 443,
        outcome: "allowed",
        up: hello.length,
        down: hello.length
      });
  });

  it("refuses what no rule names, an address, a name that resolves inside, and anything but CONNECT", async () => {
    const { target, records, port } = await start();
    const hello = clientHello({ serverName: "pypi.org" });
    for (const [request, status, reason] of [
      [connectTo("unlisted.example.org:443"), "HTTP/1.1 403 Forbidden", "unlisted"],
      [connectTo("pypi.org:8443"), "HTTP/1.1 403 Forbidden", "unlisted"],
      [connectTo("151.101.0.223:443"), "HTTP/1.1 400 Bad Request", "address"],
      [connectTo("[2a04:4e42::223]:443"), "HTTP/1.1 400 Bad Request", "address"],
      [connectTo("2130706433:443"), "HTTP/1.1 400 Bad Request", "not_a_name"],
      [connectTo("inside.example.com:443"), "HTTP/1.1 403 Forbidden", "blocked_address"],
      [connectTo("metadata.example.com:443"), "HTTP/1.1 403 Forbidden", "blocked_address"],
      [connectTo("mixed.example.com:443"), "HTTP/1.1 403 Forbidden", "blocked_address"],
      [connectTo("mapped.example.com:443"), "HTTP/1.1 403 Forbidden", "blocked_address"],
      [connectTo("nat64.example.com:443"), "HTTP/1.1 403 Forbidden", "blocked_address"],
      [connectTo("teredo.example.com:443"), "HTTP/1.1 403 Forbidden", "blocked_address"],
      [connectTo("local-nat64.example.com:443"), "HTTP/1.1 403 Forbidden", "blocked_address"],
      [
        "GET http://pypi.org/simple/secret-path HTTP/1.1\r\nHost: pypi.org\r\n\r\n",
        "HTTP/1.1 405 Method Not Allowed",
        "not_connect"
      ]
    ] as const) {
      const result = await tunnel(port, request, hello);
      expect(result.status, request).toBe(status);
      expect(records.at(-1)?.reason, request).toBe(reason);
    }
    expect(target.connections).toBe(0);
    // The log names host and port, never a path or a header.
    expect(JSON.stringify(records)).not.toContain("secret-path");
  });

  it("closes a tunnel whose first bytes name another host, offer ECH, run past the cap or are no TLS", async () => {
    const { target, records, port } = await start();
    for (const [bytes, reason] of [
      [clientHello({ serverName: "evil.example.org" }), "server_name_mismatch"],
      [clientHello({ serverName: "pypi.org", encrypted: true }), "encrypted_client_hello"],
      [clientHello({ serverName: "pypi.org", paddingBytes: CLIENT_HELLO_MAX_BYTES }), "too_large"],
      [
        inRecords(clientHelloHandshake({ serverName: "pypi.org", paddingBytes: 4_000 }), 1),
        "too_large"
      ],
      [Buffer.from("GET /upload?data=secret HTTP/1.1\r\nHost: pypi.org\r\n\r\n"), "not_tls"],
      [Buffer.alloc(0), "timeout"]
    ] as const) {
      const result = await tunnel(
        port,
        connectTo("pypi.org:443"),
        bytes.length > 0 ? bytes : undefined
      );
      expect(result.back.length, reason).toBe(0);
      await expect.poll(() => records.at(-1)?.reason).toBe(reason);
    }
    expect(target.connections).toBe(0);
  });
});

function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("not listening on TCP");
  return address.port;
}
