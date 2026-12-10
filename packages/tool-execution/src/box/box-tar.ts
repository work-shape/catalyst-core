// The tar streams files go into and out of a box in (agent-workspace.md: the engine's copy does
// not reach the box's in-memory file systems, so files pass through `tar` in the box). POSIX
// pax: a long path travels in an extended header. The reader takes regular files and nothing
// else: a link, a device or a folder in the stream is skipped, never followed.

const BLOCK = 512;

function octal(value: number, length: number): Buffer {
  const text = value.toString(8).padStart(length - 1, "0");
  return Buffer.from(`${text}\0`, "ascii");
}

function header(input: { name: string; size: number; mode: number; type: "0" | "x" }): Buffer {
  const block = Buffer.alloc(BLOCK, 0);
  block.write(input.name.slice(0, 100), 0, 100, "utf8");
  octal(input.mode, 8).copy(block, 100);
  octal(0, 8).copy(block, 108);
  octal(0, 8).copy(block, 116);
  octal(input.size, 12).copy(block, 124);
  octal(Math.floor(Date.now() / 1000), 12).copy(block, 136);
  block.fill(0x20, 148, 156);
  block.write(input.type, 156, 1, "ascii");
  block.write("ustar\0", 257, 6, "ascii");
  block.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const byte of block) sum += byte;
  octal(sum, 7).copy(block, 148);
  block[155] = 0x20;
  return block;
}

function padding(size: number): Buffer {
  const rest = size % BLOCK;
  return Buffer.alloc(rest === 0 ? 0 : BLOCK - rest, 0);
}

/** One pax record, `<length> path=<value>\n`, whose length counts itself. */
function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body) + 1;
  while (String(length).length + Buffer.byteLength(body) !== length) length += 1;
  return Buffer.from(`${String(length)}${body}`, "utf8");
}

/** A tar stream of regular files. Each path is relative; the caller checked it. */
export function* writeTar(
  files: Iterable<{ path: string; bytes: Uint8Array; executable?: boolean }>
): Generator<Buffer> {
  for (const file of files) {
    const mode = file.executable ? 0o755 : 0o644;
    if (Buffer.byteLength(file.path) > 100) {
      const pax = paxRecord("path", file.path);
      yield header({ name: "PaxHeader", size: pax.byteLength, mode: 0o644, type: "x" });
      yield pax;
      yield padding(pax.byteLength);
    }
    yield header({ name: file.path, size: file.bytes.byteLength, mode, type: "0" });
    yield Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
    yield padding(file.bytes.byteLength);
  }
  yield Buffer.alloc(BLOCK * 2, 0);
}

function readOctal(block: Buffer, start: number, length: number): number {
  const text = block
    .subarray(start, start + length)
    .toString("ascii")
    .replace(/\0.*$/su, "")
    .trim();
  return text === "" ? 0 : Number.parseInt(text, 8);
}

function readString(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString("utf8");
}

function paxPath(data: Buffer): string | undefined {
  let offset = 0;
  let path: string | undefined;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number(data.subarray(offset, space).toString("ascii"));
    if (!Number.isInteger(length) || length <= 0) break;
    const record = data.subarray(space + 1, offset + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals > 0 && record.slice(0, equals) === "path") path = record.slice(equals + 1);
    offset += length;
  }
  return path;
}

const PAX_HEADER_MAX_BYTES = 64 * 1024;

/**
 * The regular files of a tar stream, read as it arrives. A file larger than `maxFileBytes`
 * or a stream past `maxTotalBytes` fails the read: nothing beyond the bounds is held.
 */
export async function* readTar(
  chunks: AsyncIterable<Buffer>,
  limits: { maxFileBytes: number; maxTotalBytes: number }
): AsyncGenerator<{ path: string; bytes: Buffer }> {
  // The chunks not yet taken, and how far into the first one: each byte is copied once.
  const queue: Buffer[] = [];
  let head = 0;
  let queued = 0;
  let total = 0;
  const iterator = chunks[Symbol.asyncIterator]();
  let ended = false;
  const need = async (bytes: number): Promise<boolean> => {
    while (queued < bytes && !ended) {
      const next = await iterator.next();
      if (next.done) {
        ended = true;
        break;
      }
      total += next.value.length;
      if (total > limits.maxTotalBytes)
        throw new Error("The files read from the box are larger than allowed.");
      queue.push(next.value);
      queued += next.value.length;
    }
    return queued >= bytes;
  };
  const take = (bytes: number): Buffer => {
    const taken = Buffer.allocUnsafe(bytes);
    let filled = 0;
    while (filled < bytes) {
      const first = queue[0];
      if (!first) throw new Error("The tar stream from the box ended early.");
      const copied = first.copy(taken, filled, head, Math.min(first.length, head + bytes - filled));
      filled += copied;
      head += copied;
      if (head === first.length) {
        queue.shift();
        head = 0;
      }
    }
    queued -= bytes;
    return taken;
  };
  let nextPath: string | undefined;
  while (await need(BLOCK)) {
    const block = take(BLOCK);
    if (block.every((byte) => byte === 0)) break;
    const size = readOctal(block, 124, 12);
    const type = String.fromCharCode(block[156] ?? 0);
    const padded = size + (size % BLOCK === 0 ? 0 : BLOCK - (size % BLOCK));
    // A pax header holds a file's long name and times, never its bytes.
    if (size > (type === "x" || type === "g" ? PAX_HEADER_MAX_BYTES : limits.maxFileBytes))
      throw new Error("A file read from the box is larger than allowed.");
    if (!(await need(padded))) throw new Error("The tar stream from the box ended early.");
    const data = take(padded).subarray(0, size);
    if (type === "x") {
      nextPath = paxPath(data) ?? nextPath;
      continue;
    }
    if (type === "g") continue;
    const prefix = readString(block, 345, 155);
    const name = readString(block, 0, 100);
    const path = nextPath ?? (prefix ? `${prefix}/${name}` : name);
    nextPath = undefined;
    if (type === "0" || type === "\0") yield { path: path.replace(/^\.\//u, ""), bytes: data };
  }
}
