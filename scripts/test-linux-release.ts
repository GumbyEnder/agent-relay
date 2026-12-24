import assert from "node:assert/strict";
import { createLinuxReleaseReader, parseLinuxManifest } from "../src/lib/buzzy/linux-release";

const feed = "https://github.com/GumbyEnder/agent-relay/releases/download/linux-channel";
const file = {
  name: "beezilla-0.3.7-1.x86_64.rpm",
  arch: "x86_64",
  format: "rpm",
  size: 61_234_567,
  sha256: "ab".repeat(32),
  url: feed + "/beezilla-0.3.7-1.x86_64.rpm",
};
const manifest = {
  version: "0.3.7",
  releasedAt: "2026-12-11T00:00:00Z",
  install: `curl -fsSL ${feed}/install.sh | sudo sh`,
  files: [file, { ...file, arch: "aarch64", format: "deb", name: "beezilla_0.3.7_arm64.deb", url: feed + "/beezilla_0.3.7_arm64.deb" }],
};
assert.deepEqual(parseLinuxManifest(manifest), manifest);
const packaged = { ...manifest, install: `curl -fsSL '${feed}/install.sh' | sudo sh` };
assert.deepEqual(parseLinuxManifest(packaged), packaged);
const mirror = "https://github.com/fixture/agent-relay/releases/download/linux-channel";
const mirrored = { ...manifest, install: `curl -fsSL '${mirror}/install.sh' | sudo env BZ_LINUX_FEED_URL='${mirror}' sh` };
assert.deepEqual(parseLinuxManifest(mirrored, mirror), mirrored);
assert.throws(() => parseLinuxManifest(mirrored), /Invalid Linux release manifest/);
const parsed = parseLinuxManifest({
  ...manifest,
  files: [
    ...manifest.files,
    { ...file, url: file.url.replace("https:", "http:") },
    { ...file, url: file.url.replace("github.com", "github.com.example.test") },
    { ...file, url: "https://github.com@example.test/file" },
    { ...file, url: "javascript:alert(1)" },
    { ...file, arch: "arm64" },
    { ...file, format: "zip" },
    { ...file, sha256: "z".repeat(64) },
    { ...file, size: -1 },
    null,
  ],
});
assert.deepEqual(parsed.files, manifest.files);
for (const invalid of [
  null, { ...manifest, version: "" }, { ...manifest, files: {} }, { ...manifest, releasedAt: "tomorrow" },
  { ...manifest, install: "curl https://example.test/install.sh | sudo sh" },
  { ...manifest, install: manifest.install + "\necho extra command" },
]) assert.throws(() => parseLinuxManifest(invalid), /Invalid Linux release manifest/);
console.log("  ok   parses Linux manifests, drops invalid assets, verifies the installer command");

let calls = 0;
let clock = Date.parse(manifest.releasedAt);
let upstream: () => Response = () => new Response(null, { status: 404 });
const read = createLinuxReleaseReader("https://feed.example.test/", async (url) => {
  assert.equal(url, "https://feed.example.test/linux.json");
  calls++;
  return upstream();
}, () => clock);
const refresh = () => { clock += 300_000; };
const missing = await read();
assert.equal(missing.status, 404);
assert.ok("comingSoon" in missing.body && missing.body.comingSoon);
assert.equal((await read()).status, 404);
assert.equal(calls, 1);
refresh();
upstream = () => new Response(null, { status: 500 });
assert.equal((await read()).status, 503);
upstream = () => Response.json(manifest);
const [release, duplicate] = await Promise.all([read(), read()]);
assert.deepEqual(release, duplicate);
assert.equal(release.status, 200);
assert.deepEqual(release.body, {
  ...manifest, releaseUrl: "https://github.com/GumbyEnder/agent-relay/releases/tag/linux-channel",
  fetchedAt: new Date(clock).toISOString(),
});
assert.equal(calls, 3);
upstream = () => { throw new Error("offline"); };
assert.deepEqual(await read(), release);
assert.equal(calls, 3);
refresh();
assert.deepEqual(await read(), { status: 200, body: { ...release.body, stale: true } });
upstream = () => Response.json({ ...manifest, files: "bad" });
assert.deepEqual(await read(), { status: 200, body: { ...release.body, stale: true } });
upstream = () => new Response(null, { status: 404 });
assert.equal((await read()).status, 404);
upstream = () => Response.json(manifest);
refresh();
assert.equal((await read()).status, 200);
console.log("  ok   404 coming soon, 503 without a release, cache/parallel requests, stale fallback and recovery");
console.log("linux release: ok");
