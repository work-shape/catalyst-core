// ClientHellos made by hand for the egress proxy's tests: a plain one with a server name, and
// each way a box could try to get past the proxy's reading of one.

export interface HelloShape {
  /** The server name; none where left out. */
  serverName?: string;
  /** A second server name extension. */
  duplicateServerName?: string;
  /** A second name inside the one server name extension. */
  secondNameInList?: string;
  /** An Encrypted Client Hello extension (`0xfe0d`). */
  encrypted?: boolean;
  /** A padding extension of this many bytes. */
  paddingBytes?: number;
}

function u16(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
}

function extension(type: number, data: Buffer): Buffer {
  return Buffer.concat([u16(type), u16(data.length), data]);
}

function serverNameExtension(names: readonly string[]): Buffer {
  const entries = Buffer.concat(
    names.map((name) =>
      Buffer.concat([Buffer.from([0]), u16(name.length), Buffer.from(name, "ascii")])
    )
  );
  return extension(0, Buffer.concat([u16(entries.length), entries]));
}

/** The handshake message: type, three bytes of length, the ClientHello body. */
export function clientHelloHandshake(shape: HelloShape): Buffer {
  const extensions: Buffer[] = [];
  if (shape.serverName !== undefined)
    extensions.push(
      serverNameExtension(
        shape.secondNameInList ? [shape.serverName, shape.secondNameInList] : [shape.serverName]
      )
    );
  if (shape.duplicateServerName !== undefined)
    extensions.push(serverNameExtension([shape.duplicateServerName]));
  // supported_versions: TLS 1.3 and 1.2, as a current client sends.
  extensions.push(extension(0x002b, Buffer.from([4, 0x03, 0x04, 0x03, 0x03])));
  if (shape.encrypted) extensions.push(extension(0xfe0d, Buffer.alloc(64, 7)));
  if (shape.paddingBytes) extensions.push(extension(0x0015, Buffer.alloc(shape.paddingBytes)));
  const allExtensions = Buffer.concat(extensions);
  const body = Buffer.concat([
    u16(0x0303),
    Buffer.alloc(32, 1),
    Buffer.from([32]),
    Buffer.alloc(32, 2),
    u16(4),
    u16(0x1301),
    u16(0x1302),
    Buffer.from([1, 0]),
    u16(allExtensions.length),
    allExtensions
  ]);
  const header = Buffer.alloc(4);
  header.writeUInt8(1, 0);
  header.writeUIntBE(body.length, 1, 3);
  return Buffer.concat([header, body]);
}

/** The handshake in records of at most `recordBytes` each. */
export function inRecords(handshake: Buffer, recordBytes = 16_384): Buffer {
  const records: Buffer[] = [];
  for (let start = 0; start < handshake.length; start += recordBytes) {
    const fragment = handshake.subarray(start, start + recordBytes);
    records.push(Buffer.concat([Buffer.from([0x16, 0x03, 0x01]), u16(fragment.length), fragment]));
  }
  return Buffer.concat(records);
}

export function clientHello(shape: HelloShape, recordBytes?: number): Buffer {
  return inRecords(clientHelloHandshake(shape), recordBytes);
}
