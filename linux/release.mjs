#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "dist-linux");
const channel = "linux-channel";
const manifestName = "linux.json";
const shaPattern = /^[a-f0-9]{64}$/;
const log = (message) => console.log(`[linux-release] ${message}`);

function options(args) {
  let repo = "GumbyEnder/agent-relay";
  let dryRun = false;
  let moveTag = false;
  let notesFile;
  while (args.length) {
    const arg = args.shift();
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--move-tag") moveTag = true;
    else if (arg === "--notes" || arg === "--repo") {
      const value = args.shift();
      if (!value || value.startsWith("--")) throw new Error(`Pass a value to ${arg}.`);
      if (arg === "--repo") repo = value;
      else notesFile = resolve(value);
    } else {
      throw new Error(`Unknown argument ${arg}. Use --dry-run, --move-tag, --notes FILE or --repo OWNER/NAME.`);
    }
  }
  if (!/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo)) throw new Error("Pass OWNER/NAME to --repo.");
  return { repo, dryRun, moveTag, notesFile };
}

function run(command, args, { input, missing } = {}) {
  try {
    return execFileSync(command, args, { cwd: root, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], input }).trim();
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    if (error.status === 1 && missing?.test(detail)) return null;
    throw new Error(`${command} ${args.slice(0, 2).join(" ")} failed: ${detail}`);
  }
}

const git = (...args) => run("git", ["--no-optional-locks", ...args]);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

async function fileInfo(name) {
  const path = join(dist, name);
  if (!existsSync(path) || !lstatSync(path).isFile()) throw new Error(`dist-linux/${name} is missing or is not a regular file.`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { name, size: lstatSync(path).size, sha256: hash.digest("hex") };
}

function archiveJson(name, member) {
  return JSON.parse(run("tar", ["-xOf", join(dist, name), member]));
}

async function validateBuild(version, head, feed) {
  if (!existsSync(join(dist, manifestName))) throw new Error("dist-linux/linux.json is missing. Run node linux/dist.mjs all first.");
  const manifest = readJson(join(dist, manifestName));
  if (manifest.version !== version) throw new Error(`Manifest version ${manifest.version} differs from desktop/package.json (${version}).`);
  if (!Array.isArray(manifest.files) || manifest.files.length !== 6) {
    throw new Error("linux.json must list RPM, DEB and tar packages for x86_64 and aarch64.");
  }

  const files = [];
  const publisherIds = new Set();
  for (const [arch, debArch] of [["x86_64", "amd64"], ["aarch64", "arm64"]]) {
    const top = `beezilla-${version}-linux-${arch}`;
    for (const [format, name] of [
      ["rpm", `beezilla-${version}-1.${arch}.rpm`],
      ["deb", `beezilla_${version}-1_${debArch}.deb`],
      ["tar", `${top}.tar.gz`],
    ]) {
      const entries = manifest.files.filter((file) => file?.arch === arch && file.format === format);
      const [entry] = entries;
      if (entries.length !== 1 || entry.name !== name || !Number.isSafeInteger(entry.size) ||
          entry.size <= 0 || !shaPattern.test(entry.sha256) || entry.url !== `${feed}/${name}`) {
        throw new Error(`Invalid linux.json entry for ${name}. Check the manifest and build feed URL (${feed}).`);
      }
      const file = await fileInfo(name);
      if (file.size !== entry.size) throw new Error(`Size mismatch for ${name}: ${file.size} != ${entry.size}.`);
      if (file.sha256 !== entry.sha256) throw new Error(`SHA-256 mismatch for ${name}.`);
      files.push(file);
      if (format !== "tar") continue;

      const opt = `${top}/opt/beezilla`;
      const build = archiveJson(name, `${opt}/BUILD.json`);
      if (build.gitSha !== head) throw new Error(`${name} BUILD.json names commit ${build.gitSha}, but HEAD is ${head}.`);
      if (build.version !== version || build.arch !== arch) throw new Error(`${name} BUILD.json has the wrong version or architecture.`);
      const pinFile = archiveJson(name, `${opt}/app/publishers.json`);
      const pins = Array.isArray(pinFile.publishers) &&
        pinFile.publishers.filter((pin) => typeof pin?.publicKey === "string" && pin.publicKey.trim());
      if (!pins?.length) throw new Error(`${name} has no usable publisher pins.`);
      if (pins.some((pin) => /dev|test/i.test(`${pin.keyId ?? ""} ${pin.label ?? ""}`) || /devtest/i.test(JSON.stringify(pin)))) {
        throw new Error(`${name} carries a DEV publisher pin. The Linux installer follows prereleases on the public channel.`);
      }
      for (const pin of pins) publisherIds.add(pin.keyId ?? pin.label ?? "unnamed publisher");
    }
  }
  const support = await Promise.all(["install.sh", "SHA256SUMS", manifestName].map(fileInfo));
  const assets = [...files, ...support];
  const unexpected = readdirSync(dist).filter((name) => !assets.some((file) => file.name === name));
  if (unexpected.length) throw new Error(`Unexpected entries in dist-linux/: ${unexpected.join(", ")}. Remove stale build output first.`);
  const expectedSums = new Set(files.map((file) => `${file.sha256}  ${file.name}`));
  const sums = readFileSync(join(dist, "SHA256SUMS"), "utf8").trim().split(/\r?\n/);
  if (sums.length !== expectedSums.size || !sums.every((line) => expectedSums.delete(line))) {
    throw new Error("SHA256SUMS differs from the verified package checksums.");
  }
  return { assets, files, publisherIds };
}

const assetMatches = (asset, file) => asset?.size === file.size && asset.digest === `sha256:${file.sha256}`;

function isNewer(candidate, version) {
  const left = candidate.split(".").map(BigInt);
  const right = version.split(".").map(BigInt);
  const differing = left.findIndex((part, index) => part !== right[index]);
  return differing !== -1 && left[differing] > right[differing];
}

async function verifyFeed(feed, version, files, assets, timeout) {
  const deadline = performance.now() + timeout;
  let attempts = 0;
  let last;
  do {
    try {
      const url = `${feed}/linux.json?noCache=${Date.now()}`;
      attempts++;
      const response = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(Math.max(1, Math.min(15_000, Math.ceil(deadline - performance.now())))),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`linux.json returned HTTP ${response.status}`);
      }
      const served = await response.json();
      if (served.version !== version) throw new Error(`linux.json announces ${served.version ?? "no version"}, expected ${version}`);
      const rows = served.files;
      if (!Array.isArray(rows) || rows.length !== files.length || !files.every((file) =>
        rows.some((row) => row?.name === file.name && row.size === file.size &&
          row.sha256 === file.sha256 && row.url === `${feed}/${file.name}`))) {
        throw new Error("linux.json package names, URLs, sizes or SHA-256 values differ from the local manifest");
      }
      const checks = await Promise.all(assets.filter(({ name }) => name !== manifestName).map(async (file) => {
        try {
          const response = await fetch(`${feed}/${file.name}`, {
            method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(15_000),
          });
          const length = response.headers.get("content-length");
          if (!response.ok || length !== String(file.size)) {
            return `${file.name}: HTTP ${response.status}, length ${length ?? "missing"}, expected ${file.size}`;
          }
        } catch (error) {
          return `${file.name}: ${error.message}`;
        }
        return null;
      }));
      const failures = checks.filter(Boolean);
      const checked = `linux.json announced ${version} with matching package checksums after ${attempts} GET(s); HEAD lengths matched for ${checks.length - failures.length}/${checks.length} files`;
      return failures.length ? { checked: `${checked}; ${failures.join("; ")}` } : { ok: true, checked };
    } catch (error) {
      // A check cut off by the deadline says nothing new; keep what the feed last said.
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      last = timedOut && last ? `${last.replace(/ \(the last check timed out\)$/, "")} (the last check timed out)` : error.message;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    log(`Feed check: ${last}. Retrying.`);
    await delay(Math.min(5_000, timeout / 4, remaining));
  } while (performance.now() < deadline);
  return { checked: `linux.json GET attempted ${attempts} time(s); ${last}; file HEAD checks were not reached` };
}

async function main() {
  const { repo, dryRun, moveTag, notesFile } = options(process.argv.slice(2));
  const dirty = git("status", "--porcelain");
  if (dirty && !dryRun) throw new Error(`Working tree is dirty. Release builds must be reproducible from the tag.\n${dirty}`);
  if (dirty) log(`Dry run: working tree is dirty. A real publish would refuse.\n${dirty}`);
  const version = readJson(join(root, "desktop", "package.json")).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("desktop/package.json must have a three-part numeric version.");
  const tag = `linux-v${version}`;
  const head = git("rev-parse", "HEAD");
  const feed = (process.env.BZ_LINUX_FEED_URL || `https://github.com/${repo}/releases/download/${channel}`).replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s?#]+$/.test(feed)) throw new Error("BZ_LINUX_FEED_URL must be an HTTP or HTTPS base URL.");
  const timeout = Number(process.env.BZ_LINUX_VERIFY_TIMEOUT_MS ?? 180_000);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 180_000) {
    throw new Error("BZ_LINUX_VERIFY_TIMEOUT_MS must be between 1 and 180000.");
  }
  const { assets, files, publisherIds } = await validateBuild(version, head, feed);
  const gh = ([release, subcommand, ...args], opts) =>
    run("gh", [release, subcommand, "-R", `github.com/${repo}`, ...args], opts);
  const api = (endpoint, args = [], opts) => run("gh", ["api", "--hostname", "github.com", `repos/${repo}/${endpoint}`, ...args], opts);
  function remoteTagCommit() {
    const rawRef = api(`git/ref/tags/${tag}`, [], { missing: /HTTP 404\b/ });
    if (rawRef === null) return null;
    let object = JSON.parse(rawRef).object;
    // Peel annotated tags as well as the lightweight tags this tool creates.
    while (object?.type === "tag") object = JSON.parse(api(`git/tags/${object.sha}`)).object;
    if (object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(object.sha)) {
      throw new Error(`${tag} does not reference a commit.`);
    }
    return object.sha;
  }
  const remoteCommit = remoteTagCommit();
  const localTag = git("tag", "--list", tag);
  const previous = remoteCommit ?? (localTag ? git("rev-parse", `refs/tags/${tag}^{commit}`) : null);
  if (previous && previous !== head && !moveTag) {
    throw new Error(`${tag} points at ${previous}, but the packages were built from ${head}. Pass --move-tag to authorize the change.`);
  }

  function releaseView(name) {
    const result = gh(["release", "view", name, "--json", "assets,body,databaseId,isDraft,isImmutable,isPrerelease"], {
      missing: /^(?:release not found|.*HTTP 404\b)/i,
    });
    if (result === null) return null;
    const release = JSON.parse(result);
    if (release.assets.some((asset) => !asset.digest)) {
      release.assets = JSON.parse(api(`releases/${release.databaseId}/assets?per_page=100`, ["--paginate", "--slurp"])).flat();
    }
    return release;
  }

  const versionRelease = releaseView(tag);
  const feedRelease = releaseView(channel);
  if (versionRelease?.isImmutable || feedRelease?.isImmutable) {
    throw new Error("An existing Linux release is immutable. Its assets cannot be synchronized.");
  }
  for (const asset of feedRelease?.assets ?? []) {
    const match = /^beezilla[-_](\d+\.\d+\.\d+)(?:-1\.[^.]+\.rpm|-1_[^.]+\.deb|-linux-[^.]+\.tar\.gz)$/.exec(asset.name);
    if (match && isNewer(match[1], version)) {
      throw new Error(`${channel} already carries packages for newer version ${match[1]}.`);
    }
  }
  const movePrefix = `Tag \`${tag}\` moved from `;
  const moves = new Set(versionRelease?.body?.split("\n").filter((line) => line.startsWith(movePrefix)));
  if (previous && previous !== head) moves.add(`${movePrefix}\`${previous}\` to \`${head}\` (--move-tag).`);
  const notes = [
    `## BeeZilla Linux ${version}`,
    `Built from \`${head}\` for x86_64 and aarch64.`,
    ...moves,
    `Publisher pins: ${[...publisherIds].join(", ")}.`,
    ...files.map((file) => `- \`${file.name}\` — ${file.size} bytes, SHA-256 \`${file.sha256}\``),
    ...(notesFile ? ["", readFileSync(notesFile, "utf8").trim()] : []),
  ].join("\n");
  const channelNotes = "Installer feed for BeeZilla Linux. This prerelease carries the current packages, install.sh, SHA256SUMS and linux.json.";

  function action(message, execute) {
    log(`${dryRun ? "Would " : ""}${message}`);
    if (!dryRun) execute();
  }
  if (!dryRun && (git("rev-parse", "HEAD") !== head || git("status", "--porcelain"))) {
    throw new Error("HEAD or the working tree changed during preflight. Rebuild from a clean checkout.");
  }
  if (!remoteCommit) {
    action(`create remote tag ${tag} at ${head}`, () =>
      api("git/refs", ["-X", "POST", "-f", `ref=refs/tags/${tag}`, "-f", `sha=${head}`]));
  } else if (remoteCommit !== head) {
    action(`move remote tag ${tag} from ${remoteCommit} to ${head}`, () =>
      api(`git/refs/tags/${tag}`, ["-X", "PATCH", "-f", `sha=${head}`, "-F", "force=true"]));
  }

  function syncRelease(name, existing, title, body) {
    const existingAssets = new Map(existing?.assets.map((file) => [file.name, file]));
    const installer = assets.find((file) => file.name === "install.sh");
    const titleAndNotes = ["--title", title, "--notes-file", "-", "--prerelease", "--latest=false"];
    if (!existing) {
      // With an attachment, gh uploads to a draft before making the feed public.
      const attachments = name === channel ? [join(dist, installer.name)] : [];
      action(`create prerelease ${name}${attachments.length ? " with install.sh" : ""}`, () => gh([
        "release", "create", name, ...attachments, ...titleAndNotes,
        ...(name === tag ? ["--verify-tag"] : ["--target", head]),
      ], { input: body }));
      if (attachments.length) {
        existingAssets.set(installer.name, { size: installer.size, digest: `sha256:${installer.sha256}` });
      }
    } else if (name === tag || existing.isDraft || !existing.isPrerelease) {
      action(`update notes and prerelease settings on ${name}`, () =>
        gh(["release", "edit", name, ...titleAndNotes, "--draft=false"], { input: body }));
    }

    const remove = (asset) => action(`delete ${asset} from ${name}`, () =>
      gh(["release", "delete-asset", name, "--yes", "--", asset]));
    // Replacing a same-version package requires deleting its old asset first.
    // Withdraw that release's manifest before any referenced package disappears.
    if (existingAssets.has(manifestName) && files.some((file) =>
      existingAssets.has(file.name) && !assetMatches(existingAssets.get(file.name), file))) {
      remove(manifestName);
      existingAssets.delete(manifestName);
    }
    const pending = assets.filter((file) => !assetMatches(existingAssets.get(file.name), file));
    const replaceInstaller = name === channel && existingAssets.has(installer.name) && pending.includes(installer);
    const payload = pending.filter((file) => file.name !== manifestName && !(replaceInstaller && file === installer));
    const upload = (batch) => action(`upload to ${name}: ${batch.map((file) => file.name).join(", ")}`, () =>
      gh(["release", "upload", name, ...batch.map((file) => join(dist, file.name)), "--clobber"]));
    if (payload.length) upload(payload);
    if (replaceInstaller) upload([installer]);
    if (pending.some((file) => file.name === manifestName)) upload([assets.at(-1)]);

    const wanted = new Set(assets.map((file) => file.name));
    for (const asset of existingAssets.keys()) {
      if (!wanted.has(asset)) remove(asset);
    }
    action(`verify ${name} is a public prerelease with the expected assets`, () => {
      const actual = releaseView(name);
      if (!actual?.isPrerelease || actual.isDraft || actual.assets.length !== assets.length ||
          !assets.every((file) => actual.assets.some((asset) =>
            asset.name === file.name && asset.size === file.size && (!asset.digest || assetMatches(asset, file))))) {
        throw new Error(`${name} has unexpected release settings, asset names, sizes or digests.`);
      }
    });
  }

  log(`${repo} · BeeZilla Linux ${version} · commit ${head}`);
  syncRelease(tag, versionRelease, `BeeZilla Linux ${version}`, notes);
  action(`verify remote tag ${tag} still points at ${head}`, () => {
    if (remoteTagCommit() !== head) throw new Error(`${tag} no longer points at ${head}.`);
  });
  syncRelease(channel, feedRelease, "BeeZilla Linux installer feed", channelNotes);
  if (dryRun) {
    log(`Would fetch ${feed}/linux.json?noCache=<ts> for up to ${timeout / 1000}s, then HEAD its package URLs, install.sh and SHA256SUMS.`);
    log("Dry run complete. No tags or releases changed.");
    return;
  }

  const result = await verifyFeed(feed, version, files, assets, timeout);
  log(`${result.ok ? "published" : "published, feed not yet confirmed"} ${tag}. ${result.checked}.`);
  if (!result.ok) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(`[linux-release] Refusing or stopped: ${error.message}`);
  process.exitCode = 1;
}
