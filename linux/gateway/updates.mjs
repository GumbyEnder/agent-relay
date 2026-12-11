import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const RELEASES = "/GumbyEnder/agent-relay/releases/download/";
export const DEFAULT_FEED = "https://github.com" + RELEASES + "linux-channel";
const FORMAT = { rpm: ".rpm", deb: ".deb", tar: ".tar.gz" };
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i;

function loopback(url) {
  return ["http:", "https:"].includes(url.protocol) && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
}

function github(url) {
  return url.origin === "https://github.com" && url.pathname.startsWith(RELEASES);
}

function plainUrl(url) {
  return !url.username && !url.password && !url.hash && !url.search;
}

function assetUrl(value, name, feed, version) {
  if (typeof value !== "string") return false;
  const url = URL.parse(value);
  if (!url || !plainUrl(url)) return false;
  if (github(url)) {
    return ["linux-channel", "linux-v" + version].some((tag) => url.pathname === RELEASES + tag + "/" + name);
  }
  return loopback(feed) && url.origin === feed.origin && url.pathname === feed.pathname + name;
}

function filesFrom(rows, feed, version) {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 6) throw new Error("The Linux update manifest has an invalid package list.");
  const seen = new Set();
  return rows.map((row) => {
    const { format, arch, name, url, sha256, size } = row ?? {};
    const kind = format + "/" + arch;
    if (!Object.hasOwn(FORMAT, format) || !["x86_64", "aarch64"].includes(arch) || seen.has(kind)
      || typeof name !== "string" || !/^[a-z0-9][a-z0-9._-]{0,159}$/i.test(name) || !name.endsWith(FORMAT[format])
      || !assetUrl(url, name, feed, version) || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256)
      || (size !== undefined && (!Number.isSafeInteger(size) || size <= 0))) {
      throw new Error("The Linux update manifest contains an invalid package entry.");
    }
    seen.add(kind);
    return { format, arch, name, url, sha256: sha256.toLowerCase(), ...(size === undefined ? {} : { size }) };
  });
}

function newer(available, installed) {
  const candidate = typeof available === "string" && available.length <= 128 && SEMVER.exec(available);
  const current = SEMVER.exec(installed);
  if (!candidate || !current || candidate[4]) return false;
  for (let i = 1; i <= 3; i++) {
    if (candidate[i] !== current[i]) return BigInt(candidate[i]) > BigInt(current[i]);
  }
  return Boolean(current[4]);
}

function writeCache(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomBytes(8).toString("hex");
  try {
    writeFileSync(temp, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function createUpdates({ feedUrl = DEFAULT_FEED, installedVersion, cacheFile, now = Date.now, fetch: request = globalThis.fetch }) {
  const feed = new URL(feedUrl.replace(/\/+$/, "") + "/");
  if (!plainUrl(feed) || !(github(feed) || loopback(feed))) throw new Error("Use a GitHub release URL for the BeeZilla Linux update feed.");
  const empty = (checkedAt = null) => ({ checkedAt, installed: installedVersion, available: null, notes: null, files: [] });
  let pending;

  function status() {
    if (!cacheFile) return empty();
    try {
      const cached = JSON.parse(readFileSync(cacheFile, "utf8"));
      if (!Number.isFinite(Date.parse(cached.checkedAt))) return empty();
      if (!newer(cached.available, installedVersion)) return empty(cached.checkedAt);
      return {
        ...empty(cached.checkedAt), available: cached.available, notes: typeof cached.notes === "string" ? cached.notes : null,
        files: filesFrom(cached.files, feed, cached.available),
      };
    } catch {
      return empty();
    }
  }

  async function refresh() {
    const at = now();
    const url = new URL("linux.json", feed);
    url.searchParams.set("t", String(at));
    // The official manifest is itself a GitHub release asset served by the CDN.
    const response = await request(url, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
    if (!response.ok) throw new Error("The Linux update feed returned HTTP " + response.status + ".");
    const manifest = await response.json();
    if (typeof manifest?.version !== "string" || manifest.version.length > 128 || !SEMVER.test(manifest.version)) {
      throw new Error("The Linux update manifest has an invalid version.");
    }
    const result = empty(new Date(at).toISOString());
    if (manifest.prerelease !== true && !SEMVER.exec(manifest.version)[4]) {
      const files = filesFrom(manifest.files, feed, manifest.version);
      if (newer(manifest.version, installedVersion)) {
        result.available = manifest.version;
        result.notes = typeof manifest.notes === "string" ? manifest.notes.slice(0, 8192) : null;
        result.files = files;
      }
    }
    if (cacheFile) writeCache(cacheFile, result);
    return result;
  }

  return {
    status,
    check() {
      pending ??= refresh().finally(() => { pending = undefined; });
      return pending;
    },
  };
}

export function watchUpdates(updates, { log = () => {}, random = Math.random, timer = setTimeout } = {}) {
  let stopped = false;
  let scheduled;
  function queue(ms) {
    scheduled = timer(async () => {
      if (stopped) return;
      try { await updates.check(); } catch { log("BeeZilla could not check the Linux update feed. It will try again tomorrow."); }
      if (!stopped) queue((23 + random() * 2) * 3_600_000);
    }, ms);
    scheduled.unref();
  }
  queue(300_000);
  return () => { stopped = true; clearTimeout(scheduled); };
}
