const RELEASES_URL = "https://github.com/GumbyEnder/agent-relay/releases";
const LINUX_FEED_URL = `${RELEASES_URL}/download/linux-channel`;
const LINUX_RELEASE_URL = `${RELEASES_URL}/tag/linux-channel`;
const INSTALLER = `${LINUX_FEED_URL}/install.sh`;
const INSTALL = `curl -fsSL ${INSTALLER} | sudo sh`;
const QUOTED_INSTALL = `curl -fsSL '${INSTALLER}' | sudo sh`;
const CACHE_MS = 5 * 60 * 1000;

type LinuxFile = {
  name: string;
  arch: "x86_64" | "aarch64";
  format: "rpm" | "deb" | "tar";
  size: number;
  sha256: string;
  url: string;
};
type LinuxManifest = { version: string; releasedAt: string; install: string; files: LinuxFile[] };
type LinuxRelease = LinuxManifest & { releaseUrl: string; fetchedAt: string; stale?: true };
type FeedError = { error: string; releasesUrl: string; feedUrl: string };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isGithubDownload(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.origin === "https://github.com" && !url.username && !url.password
      && /^\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/[^/]+$/.test(url.pathname);
  } catch {
    return false;
  }
}

function parseFile(value: unknown): LinuxFile | null {
  const file = record(value);
  if (!file) return null;
  const { name, arch, format, size, sha256, url } = file;
  if (typeof name !== "string" || !/^[\w.+-]+$/.test(name)
      || (arch !== "x86_64" && arch !== "aarch64")
      || (format !== "rpm" && format !== "deb" && format !== "tar")
      || typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0
      || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256)
      || !isGithubDownload(url)) return null;
  return { name, arch, format, size, sha256: sha256.toLowerCase(), url };
}

function isInstallCommand(value: unknown, feedBase: string): value is string {
  if (value === INSTALL || value === QUOTED_INSTALL) return true;
  // dist.mjs quotes the URL and sets BZ_LINUX_FEED_URL only for an alternate feed.
  // Only accept that exact command for a configured GitHub release mirror.
  const mirror = feedBase.match(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[\w.+-]+$/)?.[0];
  return Boolean(mirror) && value === `curl -fsSL '${mirror}/install.sh' | sudo env BZ_LINUX_FEED_URL='${mirror}' sh`;
}

export function parseLinuxManifest(value: unknown, feedBase = LINUX_FEED_URL): LinuxManifest {
  const data = record(value);
  if (!data) throw new Error("Invalid Linux release manifest");
  const { version, releasedAt, install, files } = data;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version)
      || typeof releasedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(releasedAt) || !Number.isFinite(Date.parse(releasedAt))
      || !isInstallCommand(install, feedBase) || !Array.isArray(files)) {
    throw new Error("Invalid Linux release manifest");
  }
  return { version, releasedAt, install, files: files.map(parseFile).filter((file) => file !== null) };
}

type FeedResult =
  | { status: 200; body: LinuxRelease }
  | { status: 404; body: FeedError & { comingSoon: true } }
  | { status: 503; body: FeedError };

export function createLinuxReleaseReader(
  feedBase = process.env.BZ_LINUX_FEED_URL || LINUX_FEED_URL,
  fetchFeed = fetch,
  now = Date.now,
): () => Promise<FeedResult> {
  const base = feedBase.replace(/\/+$/, "");
  const feedUrl = `${base}/linux.json`;
  let cached: { at: number; result: FeedResult } | undefined;
  let reading: Promise<FeedResult> | undefined;

  async function load(at: number): Promise<FeedResult> {
    const links = { feedUrl, releasesUrl: RELEASES_URL };
    try {
      const response = await fetchFeed(feedUrl, {
        redirect: "follow",
        headers: { "user-agent": "beezilla-site" },
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 404) {
        const result: FeedResult = { status: 404, body: { comingSoon: true, error: "Linux build coming soon", ...links } };
        cached = { at, result };
        return result;
      }
      if (!response.ok) throw new Error(`feed answered ${response.status}`);
      const manifest = parseLinuxManifest(await response.json(), base);
      const result: FeedResult = {
        status: 200, body: { ...manifest, releaseUrl: LINUX_RELEASE_URL, fetchedAt: new Date(now()).toISOString() },
      };
      cached = { at, result };
      return result;
    } catch {
      if (cached?.result.status === 200) return { status: 200, body: { ...cached.result.body, stale: true } };
      return { status: 503, body: { error: "Could not read the release feed just now.", ...links } };
    }
  }

  return async () => {
    const at = now();
    if (cached && at - cached.at < CACHE_MS) return cached.result;
    reading ??= load(at).finally(() => { reading = undefined; });
    return reading;
  };
}
