#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, closeSync, constants, copyFileSync, cpSync, createReadStream, createWriteStream,
  existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const LINUX = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(LINUX, "..");
const DESKTOP = join(ROOT, "desktop");
const DESKTOP_APP = join(DESKTOP, "stage", "app");
const STAGE = join(LINUX, "stage");
const CACHE = join(LINUX, ".cache");
const DIST = join(ROOT, "dist-linux");
const PACKAGING = join(LINUX, "packaging");
const DEFAULT_FEED = "https://github.com/GumbyEnder/agent-relay/releases/download/linux-channel";
const TARGETS = new Map([
  ["x86_64", { node: "x64", deb: "amd64" }],
  ["aarch64", { node: "arm64", deb: "arm64" }],
]);
const systemFiles = [
  ["beezilla.service", "usr/lib/systemd/system/beezilla.service", 0o644],
  ["beezilla.conf", "etc/beezilla/beezilla.conf", 0o640],
  ["beezilla-firewalld.xml", "usr/lib/firewalld/services/beezilla.xml", 0o644],
  ["sysusers.conf", "usr/lib/sysusers.d/beezilla.conf", 0o644],
  ...["preinstall", "postinstall", "preremove", "postremove"].map((name) =>
    [`scripts/${name}.sh`, `usr/share/beezilla/packaging/${name}.sh`, 0o755]),
];
const pins = JSON.parse(readFileSync(join(LINUX, "runtime-pins.json"), "utf8"));
const version = JSON.parse(readFileSync(join(DESKTOP, "package.json"), "utf8")).version;

const log = (message) => console.log(`[linux-dist] ${message}`);
const remove = (path) => rmSync(path, { recursive: true, force: true });

function options(args) {
  let mode = "all";
  let arches = [...TARGETS.keys()];
  let reuseStage = false;
  let keepStage = false;
  if (["stage", "package", "all"].includes(args[0])) mode = args.shift();
  while (args.length > 0) {
    const arg = args.shift();
    if (arg === "--reuse-stage") reuseStage = true;
    else if (arg === "--keep-stage") keepStage = true;
    else if (arg === "--arch") {
      arches = (args.shift() ?? "").split(",");
      if (arches.some((arch) => !TARGETS.has(arch)) || new Set(arches).size !== arches.length) {
        throw new Error("Pass a comma-separated list of x86_64 and aarch64 to --arch.");
      }
    } else {
      throw new Error(`Unknown argument ${arg}. Use node linux/dist.mjs [stage|package|all] [--arch x86_64,aarch64] [--reuse-stage] [--keep-stage].`);
    }
  }
  return { mode, arches, reuseStage, keepStage };
}

function run(command, args, opts = {}) {
  try {
    return execFileSync(command, args, { cwd: ROOT, stdio: "inherit", ...opts });
  } catch (cause) {
    throw new Error(`Could not run ${command} ${args.join(" ")} (${cause.code ?? `exit ${cause.status}`}).`);
  }
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function verifiedArchive(url, file, expected) {
  if (!/^[a-f0-9]{64}$/.test(expected ?? "")) {
    throw new Error(`No valid pinned SHA-256 checksum exists for ${file}.`);
  }
  const verify = async (path) => {
    const actual = await sha256(path);
    if (actual !== expected) {
      throw new Error(`SHA-256 mismatch for ${file}. Expected ${expected}, got ${actual}. BeeZilla will not use this archive.`);
    }
  };
  mkdirSync(CACHE, { recursive: true });
  const cached = join(CACHE, file);
  if (existsSync(cached)) {
    await verify(cached);
    log(`Verified cached ${file}.`);
    return cached;
  }

  const temp = mkdtempSync(join(CACHE, ".download-"));
  try {
    const path = join(temp, file);
    log(`Downloading ${file}.`);
    const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error(`Download failed for ${url} (HTTP ${response.status}).`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(path, { flags: "wx" }));
    await verify(path);
    renameSync(path, cached);
    log(`Verified ${file}.`);
    return cached;
  } finally {
    remove(temp);
  }
}

function* tree(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    yield [child, entry];
    if (entry.isDirectory()) yield* tree(child);
  }
}

function assertApp(app) {
  const required = [".output/server/index.mjs", "scripts/beezilla-local.mjs", "bin/beezilla.mjs"];
  for (const file of required) {
    if (!existsSync(join(app, file))) throw new Error(`The staged BeeZilla application is missing ${file}.`);
  }
  const migrations = join(app, "migrations");
  if (!existsSync(migrations) || !readdirSync(migrations, { withFileTypes: true })
    .some((entry) => entry.isFile() && entry.name.endsWith(".sql"))) {
    throw new Error("The staged BeeZilla application has no SQL migrations.");
  }
  for (const file of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
    if (![".output/server/_libs", "node_modules/@electric-sql/pglite/dist"]
      .some((dir) => existsSync(join(app, dir, file)))) {
      throw new Error(`The staged BeeZilla application is missing the PGlite payload ${file}.`);
    }
  }
}

function assertNoNativeAddons(path) {
  for (const [file, entry] of tree(path)) {
    if (entry.name.endsWith(".node")) {
      throw new Error(`Found a native addon at ${file}. BeeZilla's shared Linux runtime must be architecture-independent.`);
    }
  }
}

export function prepareLinuxApp(app) {
  const platform = /^(?:android|darwin|freebsd|linux|netbsd|openbsd|sunos|win32|wasm32)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const packages = [];
  for (const [file, entry] of tree(app)) {
    if (!entry.isDirectory()) continue;
    const parent = dirname(file);
    if ((basename(parent) === "node_modules" && entry.name.startsWith("lightningcss-") &&
        platform.test(entry.name.slice("lightningcss-".length))) ||
        (basename(parent) === "@tailwindcss" && basename(dirname(parent)) === "node_modules" &&
        entry.name.startsWith("oxide-") && platform.test(entry.name.slice("oxide-".length)))) {
      packages.push(file);
    }
  }
  for (const path of packages.reverse()) {
    let bytes = 0;
    for (const [file, entry] of tree(path)) {
      if (entry.isFile()) bytes += lstatSync(file).size;
    }
    remove(path);
    log(`Removed build-only CSS package ${relative(app, path)} (${bytes.toLocaleString("en-US")} bytes).`);
  }
  assertNoNativeAddons(app);
}

function escapes(path) {
  return isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`);
}

function relocateDesktopLinks(app) {
  for (const [file, entry] of tree(app)) {
    if (!entry.isSymbolicLink()) continue;
    const target = readlinkSync(file);
    if (!isAbsolute(target)) continue;
    // Desktop staging may make npm's relative bin links absolute. Point them
    // to their already-staged targets without copying anything from the host.
    const staged = relative(DESKTOP_APP, target);
    const original = relative(ROOT, target);
    const installed = resolve(app, escapes(staged) ? original : staged);
    if (escapes(relative(app, installed)) || !existsSync(installed)) {
      throw new Error(`The staged application link ${file} has no target in the staged application.`);
    }
    unlinkSync(file);
    symlinkSync(relative(dirname(file), installed), file);
  }
}

function assertPortable(path) {
  assertNoNativeAddons(path);
  for (const [file, entry] of tree(path)) {
    if (entry.isSymbolicLink()) {
      const link = readlinkSync(file);
      if (isAbsolute(link) || escapes(relative(path, resolve(dirname(file), link)))) {
        throw new Error(`The staged application link ${file} points outside the installed application.`);
      }
    } else if (!entry.isDirectory() && !entry.isFile()) {
      throw new Error(`The staged application contains an unsupported filesystem entry at ${file}.`);
    }
  }
}

function installFile(src, dst, mode) {
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst, constants.COPYFILE_FICLONE);
  chmodSync(dst, mode);
}

function serverFile(path) {
  const name = basename(path);
  return !/^(?:\.|__tests__$|test(?:s$|[-_.])|fixtures$|packaging$|stage$|dist\.mjs$)/i.test(name) &&
    !/\.(?:test|spec)\.[^.]+$/i.test(name) && (!/\.md$/i.test(name) || name === "README.md");
}

function gitSha() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

function stageSystemFiles(root, opt) {
  for (const [source, destination, mode] of systemFiles) {
    installFile(join(PACKAGING, source), join(root, destination), mode);
  }
  chmodSync(join(root, "etc/beezilla"), 0o750);
  installFile(join(LINUX, "README.md"), join(root, "usr/share/doc/beezilla/README.md"), 0o644);
  installFile(join(ROOT, "LICENSE"), join(root, "usr/share/doc/beezilla/LICENSE"), 0o644);
  installFile(join(opt, "node/LICENSE"), join(root, "usr/share/licenses/beezilla/NODE-LICENSE"), 0o644);
  mkdirSync(join(root, "usr/bin"), { recursive: true });
  // Relative, so the tarball stays self-contained: install.sh refuses any link that
  // leaves its input, and a tree unpacked at / still reaches the launcher.
  symlinkSync("../../opt/beezilla/bin/beezilla", join(root, "usr/bin/beezilla"));
}

async function stage(arches, reuseStage) {
  if (!reuseStage || !existsSync(DESKTOP_APP)) {
    run(process.execPath, [join(DESKTOP, "dist.mjs"), "stage"]);
  } else {
    log("Reusing the staged desktop application.");
  }
  assertApp(DESKTOP_APP);
  if (!existsSync(join(LINUX, "gateway.mjs"))) {
    throw new Error("The Linux gateway entry point linux/gateway.mjs is missing. Add it before staging a server package.");
  }
  const build = { version, gitSha: gitSha(), nodeVersion: pins.node.version, builtAt: new Date().toISOString() };
  mkdirSync(STAGE, { recursive: true });
  for (const arch of arches) {
    const top = `node-v${pins.node.version}-linux-${TARGETS.get(arch).node}`;
    const archive = await verifiedArchive(
      `https://nodejs.org/dist/v${pins.node.version}/${top}.tar.xz`, `${top}.tar.xz`, pins.node.files[`${top}.tar.xz`],
    );
    const temp = mkdtempSync(join(STAGE, `.${arch}-`));
    try {
      const root = join(temp, "root");
      const opt = join(root, "opt/beezilla");
      const app = join(opt, "app");
      const nodeDir = join(opt, "node");
      mkdirSync(nodeDir, { recursive: true });
      run("tar", ["-xf", archive, "-C", nodeDir, "--strip-components", "1",
        ...["bin/node", "LICENSE", "README.md"].map((file) => `${top}/${file}`)]);
      cpSync(DESKTOP_APP, app, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
      prepareLinuxApp(app);
      relocateDesktopLinks(app);
      for (const file of ["supervisor.mjs", "settings.mjs", "paths.mjs", "connect.mjs"]) {
        installFile(join(DESKTOP, file), join(app, "desktop", file), 0o644);
      }

      mkdirSync(join(app, "linux"));
      for (const entry of ["gateway.mjs", "gateway", "cli.mjs", "cli", "install.sh"]) {
        const source = join(LINUX, entry);
        cpSync(source, join(app, "linux", entry), {
          recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE, filter: serverFile,
        });
      }
      assertPortable(opt);
      mkdirSync(join(opt, "bin"));
      for (const [name, entry] of [
        ["beezilla", "linux/cli.mjs"],
        ["beezilla-gateway", "linux/gateway.mjs"],
      ]) {
        writeFileSync(join(opt, "bin", name), `#!/bin/sh\nexec /opt/beezilla/node/bin/node /opt/beezilla/app/${entry} "$@"\n`, { mode: 0o755 });
      }
      writeFileSync(join(opt, "VERSION"), `${version}\n`);
      writeFileSync(join(opt, "BUILD.json"), JSON.stringify({ ...build, arch }, null, 2) + "\n");
      for (const [file, entry] of tree(opt)) {
        if (entry.isSymbolicLink()) continue;
        const executable = entry.isDirectory() || (lstatSync(file).mode & 0o111) !== 0;
        chmodSync(file, executable ? 0o755 : 0o644);
      }
      chmodSync(opt, 0o755);
      stageSystemFiles(root, opt);
      const destination = join(STAGE, arch);
      remove(destination);
      renameSync(temp, destination);
      log(`Staged BeeZilla ${version} for ${arch}.`);
    } finally {
      remove(temp);
    }
  }
}

async function nfpm(temp) {
  const platform = { darwin: "Darwin", linux: "Linux" }[process.platform];
  const machine = { x64: "x86_64", arm64: "arm64" }[process.arch];
  if (!platform || !machine) throw new Error("Build Linux packages on macOS or Linux on x86_64 or arm64.");
  const file = `nfpm_${pins.nfpm.version}_${platform}_${machine}.tar.gz`;
  const archive = await verifiedArchive(
    `https://github.com/goreleaser/nfpm/releases/download/v${pins.nfpm.version}/${file}`, file, pins.nfpm.files[file],
  );
  const binary = join(temp, "nfpm");
  const fd = openSync(binary, "wx", 0o755);
  try {
    run("tar", ["-xOf", archive, "nfpm"], { stdio: ["ignore", fd, "inherit"] });
  } finally {
    closeSync(fd);
  }
  return binary;
}

function tarball(root, output, top, temp) {
  const dir = join(temp, top);
  cpSync(root, dir, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  installFile(join(LINUX, "install.sh"), join(dir, "install.sh"), 0o755);
  installFile(join(LINUX, "README.md"), join(dir, "README.md"), 0o644);
  const versionInfo = run("tar", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  const owner = versionInfo.includes("GNU tar")
    ? ["--owner=0", "--group=0"]
    : ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root"];
  // macOS tags staged files with com.apple.provenance. Without --no-xattrs, GNU tar
  // prints "Ignoring unknown extended header keyword" for every file it unpacks.
  run("tar", [...owner, "--no-xattrs", "-czf", output, "-C", temp, top], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  remove(dir);
}

function quoteShell(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

async function pack(arches) {
  const feed = (process.env.BZ_LINUX_FEED_URL || DEFAULT_FEED).replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s?#]+$/.test(feed)) throw new Error("BZ_LINUX_FEED_URL must be an HTTP or HTTPS base URL.");
  for (const arch of arches) {
    const opt = join(STAGE, arch, "root/opt/beezilla");
    if (!existsSync(join(opt, "VERSION")) || readFileSync(join(opt, "VERSION"), "utf8").trim() !== version) {
      throw new Error(`No stage for BeeZilla ${version} on ${arch}. Run node linux/dist.mjs stage first.`);
    }
    assertApp(join(opt, "app"));
    assertPortable(opt);
    if (!existsSync(join(opt, "app/linux/gateway.mjs"))) {
      throw new Error(`The ${arch} stage is missing the Linux gateway. Rebuild the stage before packaging.`);
    }
  }
  mkdirSync(DIST, { recursive: true });
  const temp = mkdtempSync(join(DIST, ".build-"));
  try {
    const binary = await nfpm(temp);
    const files = [];
    for (const arch of arches) {
      const cwd = join(STAGE, arch);
      const config = join(cwd, "nfpm.yaml");
      copyFileSync(join(PACKAGING, "nfpm.yaml"), config);
      const top = `beezilla-${version}-linux-${arch}`;
      const names = {
        rpm: `beezilla-${version}-1.${arch}.rpm`,
        deb: `beezilla_${version}-1_${TARGETS.get(arch).deb}.deb`,
        tar: `${top}.tar.gz`,
      };
      for (const [format, name] of Object.entries(names)) {
        const output = join(temp, name);
        if (format === "tar") {
          tarball(join(cwd, "root"), output, top, temp);
        } else {
          run(binary, ["package", "--config", config, "--packager", format, "--target", output],
            { cwd, env: { ...process.env, VERSION: version, ARCH: TARGETS.get(arch).deb } });
        }
        files.push({ name, arch, format, size: statSync(output).size, sha256: await sha256(output), url: `${feed}/${name}` });
      }
    }

    installFile(join(LINUX, "install.sh"), join(temp, "install.sh"), 0o755);
    writeFileSync(join(temp, "SHA256SUMS"), files.map((file) => `${file.sha256}  ${file.name}\n`).join(""));
    const command = feed === DEFAULT_FEED ? "sudo sh" : `sudo env BZ_LINUX_FEED_URL=${quoteShell(feed)} sh`;
    const install = `curl -fsSL ${quoteShell(`${feed}/install.sh`)} | ${command}`;
    writeFileSync(join(temp, "linux.json"), JSON.stringify({ version, releasedAt: new Date().toISOString(), files, install }, null, 2) + "\n");
    for (const name of [...files.map((file) => file.name), "install.sh", "SHA256SUMS", "linux.json"]) {
      renameSync(join(temp, name), join(DIST, name));
    }
    for (const file of files) log(`${file.name}  ${file.size.toLocaleString("en-US")} bytes`);
  } finally {
    remove(temp);
  }
}

if (import.meta.main) {
  try {
    const { mode, arches, reuseStage, keepStage } = options(process.argv.slice(2));
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("The desktop package version must be a three-part numeric release.");
    if (mode !== "package") await stage(arches, reuseStage);
    if (mode !== "stage") {
      await pack(arches);
      if (!keepStage) remove(STAGE);
    }
  } catch (error) {
    console.error(`[linux-dist] ${error.message}`);
    process.exitCode = 1;
  }
}
