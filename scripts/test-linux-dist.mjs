#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
  if (process.platform === "linux" && format === "rpm" && has("rpm")) {
    reader.list = () => run("rpm", ["-qpl", path]).trimEnd().split("\n").filter((line) => line.startsWith("/"));
    if (has("rpm2cpio") && has("cpio")) {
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

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function checkArchive(temp, path, arch, format) {
  const archive = archiveReader(path, format, temp);
  const top = `beezilla-${version}-linux-${arch}`;
  const root = format === "tar" ? top + "/" : "";
  const members = new Map(archive.list().map((name) => [name.replace(/^(\.\/|\/)+/, "").replace(/\/$/, ""), name]));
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
