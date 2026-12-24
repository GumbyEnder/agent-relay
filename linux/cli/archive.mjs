import { chmodSync, constants, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

const BLOCK = 512;
const ZERO = Buffer.alloc(BLOCK);
const SECRET = /^[a-f0-9]{64}\n?$/i;
const padding = (size) => (BLOCK - size % BLOCK) % BLOCK;
// eslint-disable-next-line no-control-regex -- deliberate: a file name in a backup may not hold control bytes
const unsafeName = (name) => !name || name === "." || name === ".." || /[/\\\x00-\x1f\x7f]/.test(name);

function header(name, type, size, mode) {
  const block = Buffer.alloc(BLOCK);
  function octal(value, start, width) {
    const encoded = value.toString(8);
    if (encoded.length >= width) {
      // POSIX tar's common binary extension carries large database files.
      block[start] = 0x80;
      block.writeBigUInt64BE(BigInt(value), start + width - 8);
    } else {
      block.write(encoded.padStart(width - 1, "0"), start);
    }
  }
  block.write(name, 0, 100);
  octal(mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(Math.floor(Date.now() / 1000), 136, 12);
  block.fill(32, 148, 156);
  block.write(type, 156);
  block.write("ustar\0" + "00", 257);
  const sum = block.reduce((a, b) => a + b, 0);
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return block;
}

function* headers(name, type, size, mode) {
  if (Buffer.byteLength(name) > 100) {
    const record = " path=" + name + "\n";
    const bytes = Buffer.byteLength(record);
    let length = bytes + 1;
    while (length !== bytes + String(length).length) length = bytes + String(length).length;
    yield header("PaxHeader", "x", length, 0o600);
    yield Buffer.from(length + record);
    yield ZERO.subarray(0, padding(length));
    name = "PaxEntry";
  }
  yield header(name, type, size, mode);
}

async function* stateEntries(path, name) {
  const entry = lstatSync(path);
  if (entry.isDirectory()) {
    yield* headers(name, "5", 0, entry.mode & 0o777);
    for (const child of readdirSync(path).sort()) {
      if (unsafeName(child)) throw new Error("The BeeZilla state contains an unsupported filename.");
      yield* stateEntries(join(path, child), name + "/" + child);
    }
  } else if (entry.isFile()) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const current = await file.stat();
      if (!current.isFile() || current.size !== entry.size) throw new Error("BeeZilla state changed while it was being backed up.");
      yield* headers(name, "0", current.size, current.mode & 0o777);
      for (let offset = 0; offset < current.size;) {
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, current.size - offset));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
        if (!bytesRead) throw new Error("A BeeZilla state file changed during backup.");
        offset += bytesRead;
        yield chunk.subarray(0, bytesRead);
      }
      yield ZERO.subarray(0, padding(current.size));
    } finally {
      await file.close();
    }
  } else {
    throw new Error("BeeZilla state backups support directories and regular files.");
  }
}

function validatedKey(key) {
  const value = key.toString("utf8");
  if (!SECRET.test(value)) throw new Error("The archive's BeeZilla secret key must contain 64 hexadecimal digits.");
  return value.trim() + "\n";
}

export async function writeBackup({ stateDir, keyFile, output }) {
  async function* entries() {
    yield* stateEntries(stateDir, "state");
    if (keyFile) {
      const key = await open(keyFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await key.stat();
        if (!info.isFile() || info.size < 64 || info.size > 65) throw new Error("The BeeZilla secret key is invalid.");
        const data = Buffer.from(validatedKey(await key.readFile()));
        yield header("secret.key", "0", data.length, 0o600);
        yield data;
        yield ZERO.subarray(0, padding(data.length));
      } finally {
        await key.close();
      }
    }
    yield ZERO;
    yield ZERO;
  }
  if (!["data", "gateway"].some((dir) => {
    try { return lstatSync(join(stateDir, dir)).isDirectory(); } catch { return false; }
  })) throw new Error("BeeZilla state must contain a data or gateway directory.");
  await pipeline(Readable.from(entries()), createGzip(), output);
}

function number(block) {
  if (block[0] === 0x80 && block.length >= 8 && block.subarray(1, block.length - 8).every((byte) => byte === 0)) {
    const value = Number(block.readBigUInt64BE(block.length - 8));
    if (Number.isSafeInteger(value)) return value;
  }
  const value = block.toString("ascii").replaceAll("\0", "").trim();
  if (/^[0-7]+$/.test(value)) return Number.parseInt(value, 8);
  throw new Error("The BeeZilla backup has an invalid tar header.");
}

function entryHeader(block) {
  const checksum = block.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
  if (checksum !== number(block.subarray(148, 156)) || block.toString("utf8", 257, 262) !== "ustar") {
    throw new Error("The BeeZilla backup has an invalid tar header.");
  }
  const field = (start, end) => new TextDecoder("utf-8", { fatal: true }).decode(block.subarray(start, end).filter((_, i, bytes) => {
    const nul = bytes.indexOf(0);
    return nul === -1 || i < nul;
  }));
  const prefix = field(345, 500);
  const name = (prefix ? prefix + "/" : "") + field(0, 100);
  return { name, type: String.fromCharCode(block[156] || 48), mode: number(block.subarray(100, 108)) & 0o777, size: number(block.subarray(124, 136)) };
}

async function unpack(source, destination) {
  const iterator = source[Symbol.asyncIterator]();
  let chunk = Buffer.alloc(0);
  async function* take(bytes) {
    while (bytes > 0) {
      if (!chunk.length) {
        const next = await iterator.next();
        if (next.done) throw new Error("The BeeZilla backup is truncated.");
        chunk = next.value;
      }
      const size = Math.min(bytes, chunk.length);
      yield chunk.subarray(0, size);
      chunk = chunk.subarray(size);
      bytes -= size;
    }
  }
  async function read(bytes) {
    const pieces = [];
    for await (const piece of take(bytes)) pieces.push(piece);
    return Buffer.concat(pieces, bytes);
  }

  const entries = new Map();
  const modes = [];
  let extendedName;
  let key;
  for (;;) {
    const block = await read(BLOCK);
    if (block.equals(ZERO)) break;
    const { name, type, size, mode } = entryHeader(block);
    if (type === "x" && !extendedName && size <= 16_384) {
      const record = new TextDecoder("utf-8", { fatal: true }).decode(await read(size));
      const match = /^(\d+) path=([^\n]+)\n$/.exec(record);
      if (!match || Number(match[1]) !== size) throw new Error("The BeeZilla backup has an unsupported tar extension.");
      extendedName = match[2];
      await read(padding(size));
      continue;
    }
    const path = (extendedName ?? name).replace(/\/$/, "");
    extendedName = undefined;
    const parts = path.split("/");
    if (parts.some(unsafeName) || entries.has(path) || !["0", "5"].includes(type) || (type === "5" && size !== 0)) {
      throw new Error("The BeeZilla backup contains an unsafe or unsupported archive entry.");
    }
    entries.set(path, type);
    if (path === "secret.key" && type === "0" && (size === 64 || size === 65)) {
      key = validatedKey(await read(size));
    } else {
      const parent = parts.slice(0, -1).join("/");
      if (parts[0] !== "state" || (parts.length === 1 ? type !== "5" : entries.get(parent) !== "5")) {
        throw new Error("The archive must contain a BeeZilla state directory.");
      }
      const target = join(destination, ...parts.slice(1));
      if (type === "5") {
        if (parts.length > 1) mkdirSync(target, { mode: 0o700 });
        modes.push([target, parts.length === 1 ? 0o700 : mode]);
      } else {
        const file = await open(target, "wx", 0o600);
        try {
          for await (const piece of take(size)) {
            let written = 0;
            while (written < piece.length) written += (await file.write(piece, written, piece.length - written)).bytesWritten;
          }
          await file.chmod(mode);
        } finally {
          await file.close();
        }
      }
    }
    await read(padding(size));
  }
  if (extendedName || (!["state/data", "state/gateway"].some((dir) => entries.get(dir) === "5")) || !(await read(BLOCK)).equals(ZERO)) {
    throw new Error("The archive must contain a complete BeeZilla state directory.");
  }
  if (chunk.some(Boolean)) throw new Error("The BeeZilla backup has trailing archive content.");
  for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
    if (next.value.some(Boolean)) throw new Error("The BeeZilla backup has trailing archive content.");
  }
  for (const [path, mode] of modes.reverse()) chmodSync(path, mode);
  return key;
}

export async function extractBackup(input, destination) {
  let key;
  await pipeline(input, createGunzip(), async (source) => {
    key = await unpack(source, destination);
  });
  return key;
}

