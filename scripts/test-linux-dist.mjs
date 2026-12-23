#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGunzip } from "node:zlib";
import { prepareLinuxApp } from "../linux/dist.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist-linux");
const DEFAULT_FEED = "https://github.com/GumbyEnder/agent-relay/releases/download/linux-channel";
const version = JSON.parse(readFileSync(join(ROOT, "desktop/package.json"), "utf8")).version;
const files = {
  x86_64: { rpm: `beezilla-${version}-1.x86_64.rpm`, deb: `beezilla_${version}-1_amd64.deb`, machine: 0x3e },
  aarch64: { rpm: `beezilla-${version}-1.aarch64.rpm`, deb: `beezilla_${version}-1_arm64.deb`, machine: 0xb7 },
};
const required = [
  "opt/beezilla/node/bin/node",
  "opt/beezilla/app/.output/server/index.mjs",
  "opt/beezilla/app/linux/gateway.mjs",
  "usr/lib/systemd/system/beezilla.service",
  "etc/beezilla/beezilla.conf",
  "usr/lib/firewalld/services/beezilla.xml",
  "usr/bin/beezilla",
  "opt/beezilla/app/desktop/connect.mjs",
  "opt/beezilla/app/linux/gateway/connect.mjs",
  "opt/beezilla/app/linux/gateway/connect.js",
  "opt/beezilla/app/linux/gateway/relay.mjs",
];
const unit = required[3];

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: ROOT, maxBuffer: 16 * 1024 * 1024, encoding: "utf8", ...options });
}

function has(command) {
  return spawnSync("sh", ["-c", 'command -v "$1" >/dev/null 2>&1', "sh", command]).status === 0;
}

function done(child, description) {
  return new Promise((fulfil, reject) => {
    child.on("error", reject);
    child.on("close", (status, signal) => {
      if (status === 0) fulfil();
      else reject(new Error(`Could not ${description} (${signal ?? `exit ${status}`}).`));
    });
  });
}

async function pipeToFile(producer, consumer, fd) {
  const source = spawn(producer[0], producer.slice(1), { stdio: ["ignore", "pipe", "inherit"] });
  const target = spawn(consumer[0], consumer.slice(1), { stdio: ["pipe", fd, "inherit"] });
  target.stdin.on("error", (error) => {
    if (error.code !== "EPIPE") target.kill();
  });
  source.stdout.pipe(target.stdin);
  await Promise.all([done(source, `read ${producer[0]} payload`), done(target, `extract with ${consumer[0]}`)]);
}

function archiveReader(path, format, temp) {
  if (process.platform === "linux" && format === "deb" && has("dpkg-deb")) {
    const contents = run("dpkg-deb", ["-c", path]);
    return {
      list: () => contents.split("\n").filter(Boolean).map((line) =>
        line.replace(/^\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+/, "").split(" -> ")[0]),
      extract(member, fd) {
        return pipeToFile(["dpkg-deb", "--fsys-tarfile", path], ["tar", "-xOf", "-", member], fd);
      },
    };
  }
  const tar = process.platform === "linux" && format !== "tar" && has("bsdtar") ? "bsdtar" : "tar";
  const rpm = process.platform === "linux" && format === "rpm" && has("rpm");
  const cpio = process.platform === "linux" && format === "rpm" && has("rpm2cpio") && has("cpio");
  // Listing works with rpm, bsdtar or rpm2cpio+cpio, but extracting needs bsdtar or rpm2cpio+cpio.
  if (process.platform === "linux" && format === "rpm" && tar !== "bsdtar" && !cpio) {
    throw new Error("Reading .rpm packages needs bsdtar (Debian/Ubuntu: apt-get install libarchive-tools) or rpm2cpio and cpio; GNU tar cannot read RPM files.");
  }
  let payload = path;
  if (format === "deb") {
    // BSD tar reads the outer ar container. Read the inner data archive as well.
    const member = run("ar", ["t", path]).trimEnd().split("\n").find((name) => /^data\.tar(?:\.[a-z0-9]+)?$/.test(name));
    assert.ok(member, `${path} has no Debian data archive.`);
    payload = join(temp, member);
    const fd = openSync(payload, "w");
    try {
      run("ar", ["p", path, member], { stdio: ["ignore", fd, "inherit"] });
    } finally {
      closeSync(fd);
    }
  }
  const reader = {
    list: () => run(tar, ["-tf", payload]).trimEnd().split("\n"),
    extract(member, fd) {
      run(tar, ["-xOf", payload, member], { stdio: ["ignore", fd, "inherit"] });
    },
  };
  if (rpm || (process.platform === "linux" && format === "rpm" && tar !== "bsdtar" && cpio)) {
    if (rpm) reader.list = () => run("rpm", ["-qpl", path]).trimEnd().split("\n").filter((line) => line.startsWith("/"));
    else reader.list = async () => {
      const listing = join(temp, "rpm-listing");
      const fd = openSync(listing, "w");
      try { await pipeToFile(["rpm2cpio", path], ["cpio", "-t", "--quiet"], fd); } finally { closeSync(fd); }
      return readFileSync(listing, "utf8").trimEnd().split("\n");
    };
    if (cpio) {
      reader.extract = (member, fd) => {
        const name = member.replace(/^\//, "");
        return pipeToFile(["rpm2cpio", path], ["cpio", "-i", "--quiet", "--to-stdout", name, `./${name}`], fd);
      };
    } else {
      const tarExtract = reader.extract;
      reader.extract = (member, fd) => {
        const name = member.replace(/^\//, "");
        const archiveName = run(tar, ["-tf", path]).trimEnd().split("\n")
          .find((entry) => entry.replace(/^(\.\/|\/)+/, "") === name);
        assert.ok(archiveName, `${path} is missing ${name}.`);
        tarExtract(archiveName, fd);
      };
    }
  }
  return reader;
}

// Reads tar headers (ustar, pax and GNU long names) straight from the gzip stream, so
// every entry and every extended-header keyword is seen without unpacking the payload.
async function tarSummary(path) {
  const entries = [];
  const keywords = new Set();
  let carry = Buffer.alloc(0);
  let skip = 0;
  let meta = null;
  let overrides = {};
  let ended = false;
  const text = (block, start, length) => block.toString("utf8", start, start + length).replace(/\0[\s\S]*$/, "");
  const number = (block, start, length) => {
    if (block[start] & 0x80) {
      let value = 0;
      for (let i = start + 1; i < start + length; i++) value = value * 256 + block[i];
      return value;
    }
    return parseInt(text(block, start, length).trim() || "0", 8);
  };
  const applyMeta = ({ type, data }) => {
    if (type === "L" || type === "K") {
      overrides[type === "L" ? "path" : "linkpath"] = data.toString("utf8").replace(/\0[\s\S]*$/, "");
      return;
    }
    for (let offset = 0; offset < data.length;) {
      const space = data.indexOf(0x20, offset);
      const length = space < 0 ? 0 : Number(data.toString("latin1", offset, space));
      if (!length) break;
      const record = data.toString("utf8", space + 1, offset + length - 1);
      const key = record.slice(0, record.indexOf("="));
      const value = record.slice(key.length + 1);
      keywords.add(key);
      // A pax size replaces the header's size field for the next entry.
      if (type === "x" && (key === "path" || key === "linkpath")) overrides[key] = value;
      if (type === "x" && key === "size") overrides.size = Number(value);
      offset += length;
    }
  };
  for await (const chunk of createReadStream(path).pipe(createGunzip())) {
    const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    let at = 0;
    while (!ended) {
      if (skip) {
        const step = Math.min(skip, data.length - at);
        at += step;
        skip -= step;
        if (skip) break;
      } else if (meta) {
        const step = Math.min(meta.data.length - meta.read, data.length - at);
        data.copy(meta.data, meta.read, at, at + step);
        meta.read += step;
        at += step;
        if (meta.read < meta.data.length) break;
        applyMeta(meta);
        skip = (512 - (meta.data.length % 512)) % 512;
        meta = null;
      } else {
        if (data.length - at < 512) break;
        const block = data.subarray(at, at + 512);
        at += 512;
        if (block.every((byte) => byte === 0)) {
          ended = true;
          break;
        }
        const type = String.fromCharCode(block[156] || 0x30);
        const size = type === "x" || type === "g" || type === "L" || type === "K"
          ? number(block, 124, 12) : overrides.size ?? number(block, 124, 12);
        assert.ok(Number.isSafeInteger(size) && size >= 0, `${path} has an unreadable tar size field.`);
        if ("xgLK".includes(type)) {
          meta = { type, read: 0, data: Buffer.alloc(size) };
          continue;
        }
        const prefix = block.toString("latin1", 257, 263) === "ustar\0" ? text(block, 345, 155) : "";
        const name = (overrides.path ?? (prefix ? prefix + "/" : "") + text(block, 0, 100)).replace(/^(\.\/)+/, "");
        entries.push({ name, type, target: type === "2" ? overrides.linkpath ?? text(block, 157, 100) : undefined });
        overrides = {};
        // Only regular files carry data; links and directories may not.
        skip = type === "0" || type === "7" ? Math.ceil(size / 512) * 512 : 0;
      }
    }
    carry = data.subarray(at);
    if (ended) break;
  }
  assert.ok(ended, `${path} ended before its end-of-archive marker.`);
  return { entries, keywords };
}

// The same rules as install.sh's validate_tarball: relative targets whose ".." steps
// all come first and never climb to the archive's top directory.
function installerAcceptsLink(name, target) {
  // GNU tar's escaped C-locale listing turns anything but printable ASCII into a
  // backslash sequence, and the installer splits each link record on " -> ".
  if (target.startsWith("/") || /[^\x20-\x7e]|\\/.test(target) || !name.includes("/")) return false;
  if (name.includes(" -> ") || target.includes(" -> ")) return false;
  let depth = name.split("/").length - 1;
  let seenChild = false;
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") seenChild = true;
    else if (seenChild || --depth < 1) return false;
  }
  return true;
}

// Follows links at every step like realpath(3), as validate_tree_links does after
// unpacking; null for a missing component, a loop, or a climb above the archive.
function resolveInArchive(start, byName, directories) {
  const out = [];
  let pending = start.split("/");
  let hops = 0;
  while (pending.length) {
    const part = pending.shift();
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
      continue;
    }
    out.push(part);
    const here = out.join("/");
    const entry = byName.get(here);
    if (!entry && !directories.has(here)) return null;
    if (entry?.type === "2") {
      if (++hops > 40) return null;
      out.pop();
      pending = [...entry.target.split("/"), ...pending];
    } else if (pending.length && entry && entry.type !== "5") {
      // More path after it, even a bare trailing "/", needs a directory.
      return null;
    }
  }
  return out.join("/");
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function checkArchive(temp, path, arch, format) {
  const archive = archiveReader(path, format, temp);
  const top = `beezilla-${version}-linux-${arch}`;
  const root = format === "tar" ? top + "/" : "";
  const members = new Map((await archive.list()).map((name) => [name.replace(/^(\.\/|\/)+/, "").replace(/\/$/, ""), name]));
  assert.ok(members.size > 1, `No payload found in ${path}.`);
  for (const name of members.keys()) {
    assert.ok(!name.endsWith(".node"), `${path} contains native addon ${name}.`);
    if (format === "tar") assert.ok(name === top || name.startsWith(root), `${path} ships ${name} outside ${top}.`);
  }
  for (const name of required) assert.ok(members.has(root + name), `${path} is missing ${name}.`);
  const binary = openSync(join(temp, "node"), "w+");
  try {
    await archive.extract(members.get(root + required[0]), binary);
    const elf = Buffer.alloc(20);
    assert.equal(readSync(binary, elf, 0, elf.length, 0), elf.length, `${path} has an incomplete ELF header.`);
    assert.deepEqual([...elf.subarray(0, 6)], [0x7f, 0x45, 0x4c, 0x46, 2, 1], `${path} has no little-endian 64-bit ELF runtime.`);
    assert.equal(elf.readUInt16LE(18), files[arch].machine, `${path} bundles Node.js for the wrong architecture.`);
  } finally {
    closeSync(binary);
  }

  const extractText = async (name) => {
    const local = join(temp, "text");
    const fd = openSync(local, "w");
    try {
      await archive.extract(members.get(root + name), fd);
    } finally {
      closeSync(fd);
    }
    return readFileSync(local, "utf8");
  };
  assert.doesNotMatch(await extractText(unit), /^\s*MemoryDenyWriteExecute\s*=/m, `${path} sets MemoryDenyWriteExecute.`);
  if (format === "tar") {
    for (const name of ["install.sh", "README.md"]) assert.ok(members.has(root + name), `${path} is missing ${name}.`);
    assert.equal(await extractText("install.sh"), readFileSync(join(ROOT, "linux/install.sh"), "utf8"), `${path} has a stale installer.`);
    // install.sh refuses unsafe names, entry types other than files, directories and
    // links, and links that leave the archive, loop, or point at nothing.
    const { entries, keywords } = await tarSummary(path);
    const clean = (name) => name.split("/").filter((part) => part && part !== ".").join("/");
    const byName = new Map(entries.map((entry) => [clean(entry.name), entry]));
    const directories = new Set();
    for (const { name } of entries) {
      const parts = clean(name).split("/");
      for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join("/"));
    }
    for (const { name, type, target } of entries) {
      assert.ok(name && !name.startsWith("/") && !/[^\x20-\x7e]|\\/.test(name) && !/(^|\/)\.\.(\/|$)/.test(name),
        `${path} has an unsafe entry name ${JSON.stringify(name)}.`);
      assert.ok(["0", "5", "2"].includes(type), `${path} has ${name} of tar type ${JSON.stringify(type)}; install.sh accepts only files, directories and links.`);
      if (type !== "2") continue;
      assert.ok(installerAcceptsLink(name, target), `${path} links ${name} to ${target}; install.sh would refuse it.`);
      const resolved = resolveInArchive(name, byName, directories);
      assert.ok(resolved?.startsWith(root) && byName.get(resolved)?.type !== "2",
        `${path} links ${name} to ${target}, which does not resolve to a file inside the archive.`);
    }
    assert.ok(byName.get(root + "usr/bin/beezilla")?.type === "2", `${path} has no usr/bin/beezilla link.`);
    // GNU tar warns once per file about keywords it does not know, such as macOS xattrs.
    const foreign = [...keywords].filter((key) => /^(?:LIBARCHIVE\.|SCHILY\.(?:xattr|acl)\.)/.test(key));
    assert.deepEqual(foreign, [], `${path} carries file metadata GNU tar warns about on every file.`);
  }
}

function checkNativeAddonGate() {
  const app = mkdtempSync(join(tmpdir(), "beezilla-native-test-"));
  try {
    const allowed = [
      join(app, "node_modules/lightningcss-darwin-arm64"),
      join(app, "node_modules/@tailwindcss/node/node_modules/lightningcss-linux-x64-gnu"),
      join(app, "node_modules/@tailwindcss/oxide-darwin-arm64"),
    ];
    for (const dir of allowed) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "binding.node"), "fixture");
    }
    const unknown = join(app, "node_modules/other-dependency/unknown.node");
    mkdirSync(dirname(unknown), { recursive: true });
    writeFileSync(unknown, "fixture");
    assert.throws(() => prepareLinuxApp(app), (error) => error.message.includes(unknown));
    for (const dir of allowed) assert.ok(!existsSync(dir), `${dir} should have been removed.`);
    assert.ok(existsSync(unknown), "The unapproved native addon should be rejected and left in place.");
    rmSync(unknown);
    prepareLinuxApp(app);
    console.log("[test-linux-dist] Native addon gate removed the approved CSS packages and rejected the unknown addon.");
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--no-build"), "Use node scripts/test-linux-dist.mjs [--no-build].");
  const sources = [
    "linux/install.sh",
    ...["preinstall", "postinstall", "preremove", "postremove"].map((name) => `linux/packaging/scripts/${name}.sh`),
  ];
  for (const path of sources) run("sh", ["-n", path]);
  console.log("[test-linux-dist] Shell syntax passed for the installer and four package scripts.");
  if (has("shellcheck")) {
    run("shellcheck", sources, { stdio: "inherit" });
    console.log("[test-linux-dist] ShellCheck passed.");
  } else {
    console.log("[test-linux-dist] ShellCheck is unavailable on this host.");
  }
  assert.doesNotMatch(readFileSync(join(ROOT, "linux/packaging/beezilla.service"), "utf8"), /^\s*MemoryDenyWriteExecute\s*=/m);
  checkNativeAddonGate();
  if (args.length === 0) {
    run(process.execPath, [join(ROOT, "linux/dist.mjs"), "all", "--reuse-stage"], { stdio: "inherit" });
  }

  const manifest = JSON.parse(readFileSync(join(DIST, "linux.json"), "utf8"));
  const sums = readFileSync(join(DIST, "SHA256SUMS"), "utf8").trimEnd().split("\n");
  const feed = (process.env.BZ_LINUX_FEED_URL || DEFAULT_FEED).replace(/\/+$/, "");
  assert.equal(manifest.version, version);
  assert.ok(Number.isFinite(Date.parse(manifest.releasedAt)), "linux.json has no valid release date.");
  assert.ok(manifest.install.includes(`${feed}/install.sh`), "linux.json has no installer command for the expected feed.");
  assert.equal(manifest.files.length, 6, "linux.json must list six packages.");
  assert.equal(sums.length, 6, "SHA256SUMS must list six packages.");
  assert.equal(readFileSync(join(DIST, "install.sh"), "utf8"), readFileSync(join(ROOT, "linux/install.sh"), "utf8"));

  const temp = mkdtempSync(join(tmpdir(), "beezilla-dist-test-"));
  try {
    for (const [arch, target] of Object.entries(files)) {
      const names = { rpm: target.rpm, deb: target.deb, tar: `beezilla-${version}-linux-${arch}.tar.gz` };
      for (const [format, name] of Object.entries(names)) {
        const path = join(DIST, name);
        assert.ok(existsSync(path), `Missing package ${path}.`);
        const size = statSync(path).size;
        const sha = await sha256(path);
        assert.deepEqual(manifest.files.find((row) => row.name === name), {
          name, arch, format, size, sha256: sha, url: `${feed}/${name}`,
        }, `linux.json does not match ${name}.`);
        assert.ok(sums.includes(`${sha}  ${name}`), `SHA256SUMS does not match ${name}.`);
        await checkArchive(temp, path, arch, format);
        console.log(`[test-linux-dist] PASS ${name} (${size.toLocaleString("en-US")} bytes, ELF 0x${target.machine.toString(16).toUpperCase()}).`);
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  console.log("[test-linux-dist] All six archives, checksums, metadata, and shell checks passed.");
}

try {
  await main();
} catch (error) {
  console.error(`[test-linux-dist] FAIL ${error.message}`);
  process.exitCode = 1;
}
