#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const scripts = fileURLToPath(new URL(".", import.meta.url));
const version = "9.8.7";
const tag = `linux-v${version}`;
const channel = "linux-channel";
const head = "a".repeat(40);
const otherCommit = "b".repeat(40);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

function fakeGh() {
  const { appendFileSync, readFileSync, writeFileSync } = process.getBuiltinModule("node:fs");
  const { basename } = process.getBuiltinModule("node:path");
  const { createHash } = process.getBuiltinModule("node:crypto");
  const args = process.argv.slice(2);
  const statePath = process.env.FAKE_GH_STATE;
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  const [command, sub] = args;
  const notes = args.includes("--notes-file") ? readFileSync(0, "utf8") : undefined;
  const write = (command === "api" && args.includes("-X")) || (command === "release" && sub !== "view");
  appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args, notes, write }) + "\n");
  const send = (data) => console.log(JSON.stringify(data));
  const fail = (error) => { console.error(error); process.exit(1); };
  const fields = (name) => args.find((arg) => arg.startsWith(name + "="))?.slice(name.length + 1);
  const save = () => writeFileSync(statePath, JSON.stringify(state));
  const fileAsset = (path) => {
    const bytes = readFileSync(path);
    return { name: basename(path), size: bytes.length, digest: "sha256:" + createHash("sha256").update(bytes).digest("hex") };
  };

  if (command === "api") {
    const endpoint = args[3].replace(/^repos\/[^/]+\/[^/]+\//, "");
    if (endpoint === "git/ref/tags/" + process.env.FAKE_VERSION_TAG && !write) {
      if (!state.ref) fail("gh: Not Found (HTTP 404)");
      return send({ object: state.ref });
    }
    if (endpoint === "git/tags/" + state.ref?.sha && state.annotatedCommit && !write) {
      return send({ object: { type: "commit", sha: state.annotatedCommit } });
    }
    if (/^releases\/\d+\/assets\?/.test(endpoint) && !write) {
      const id = Number(endpoint.split("/")[1]);
      return send([Object.values(state.releases).find((release) => release.databaseId === id).assets]);
    }
    if ((endpoint === "git/refs" && args.includes("POST") && fields("ref") === "refs/tags/" + process.env.FAKE_VERSION_TAG) ||
        (endpoint === "git/refs/tags/" + process.env.FAKE_VERSION_TAG && args.includes("PATCH") && fields("force") === "true")) {
      state.ref = { type: "commit", sha: fields("sha") };
      save();
      return send({ object: state.ref });
    }
    fail("Unexpected API call " + args.join(" "));
  }

  const name = args[4];
  if (command !== "release" || args[2] !== "-R" || args[3] !== process.env.FAKE_GH_REPO ||
      (name !== process.env.FAKE_VERSION_TAG && name !== "linux-channel")) {
    fail("Unexpected release call " + args.join(" "));
  }
  const release = state.releases[name];
  if (sub === "view") {
    if (state.failView === name) fail("gh: authentication failed (HTTP 401)");
    if (!release) fail("release not found");
    const assets = state.omitViewDigests ? release.assets.map(({ digest, ...asset }) => asset) : release.assets;
    return send({ ...release, assets });
  }
  if (sub === "create" || sub === "edit") {
    if ((sub === "edit") !== Boolean(release)) fail("Unexpected " + sub + " for " + name);
    if (!args.includes("--prerelease") || !args.includes("--latest=false")) fail("Expected prerelease flags");
    if (sub === "create" && name === process.env.FAKE_VERSION_TAG &&
        (!args.includes("--verify-tag") || state.ref?.type !== "commit")) fail("Version tag was not verified");
    const attachments = args.slice(5, args.indexOf("--title")).map(fileAsset);
    state.releases[name] = {
      databaseId: release?.databaseId ?? Object.keys(state.releases).length + 1,
      assets: release?.assets ?? attachments, body: notes, isPrerelease: true, isDraft: false, isImmutable: false,
    };
  } else if (sub === "upload") {
    const incoming = args.slice(5, args.indexOf("--clobber")).map(fileAsset);
    if (state.failUpload === name && !incoming.some((file) => file.name === "linux.json")) {
      fail("simulated interruption during package upload");
    }
    for (const file of incoming) {
      release.assets = release.assets.filter((asset) => asset.name !== file.name);
      release.assets.push(file);
    }
  } else if (sub === "delete-asset") {
    const [asset, ...extra] = args.slice(args.indexOf("--") + 1);
    if (!asset || extra.length) fail("Expected exactly one asset name");
    release.assets = release.assets.filter((file) => file.name !== asset);
  } else {
    fail("Unexpected release subcommand " + sub);
  }
  save();
}

function fakeGit() {
  if (process.argv[2] !== "--no-optional-locks") throw new Error("Expected git --no-optional-locks");
  const args = process.argv.slice(3).join(" ");
  switch (args) {
    case "status --porcelain": console.log(process.env.FAKE_DIRTY); break;
    case "rev-parse HEAD": console.log(process.env.FAKE_HEAD); break;
    case "tag --list " + process.env.FAKE_VERSION_TAG:
      if (process.env.FAKE_LOCAL_TAG) console.log(process.env.FAKE_VERSION_TAG);
      break;
    case "rev-parse refs/tags/" + process.env.FAKE_VERSION_TAG + "^{commit}":
      console.log(process.env.FAKE_LOCAL_TAG);
      break;
    default: throw new Error("Unexpected git command " + args);
  }
}

function serveFeed(method, url, controls, readAsset) {
  const path = url.pathname;
  const name = path.split("/").pop();
  if (method === "GET" && path === "/linux-channel/linux.json") {
    const current = readAsset(name).toString("utf8");
    const body = controls.staleReads-- > 0 ? JSON.stringify({ ...JSON.parse(current), version: "9.8.6" }) : current;
    return [200, { "content-type": "application/json" }, body];
  }
  if (method === "HEAD" && path.startsWith("/linux-channel/")) return [302, { location: "/cdn/" + name }];
  if (method === "HEAD" && path.startsWith("/cdn/")) {
    const size = readAsset(name).length + (name === controls.wrongLength ? 1 : 0);
    return [200, { "content-length": String(size) }];
  }
  return [404, {}];
}

// Used only when the host denies loopback sockets. Keep the real HTTP server
// path as the default and reuse its responses in the socket-free transport.
function fakeFetch(serve) {
  // Runs as text in a CommonJS preload, where require is the only import there is.
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { appendFileSync, readFileSync } = require("node:fs");
  const { join } = require("node:path");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const feed = new URL(process.env.BZ_LINUX_FEED_URL);
  const controls = JSON.parse(process.env.FAKE_FEED_CONTROLS);
  globalThis.fetch = async (input, { method = "GET", redirect, signal } = {}) => {
    let url = new URL(input);
    for (let hop = 0; hop <= 1; hop++) {
      signal?.throwIfAborted();
      if (url.origin !== feed.origin) throw new Error("Unexpected fetch to " + url.origin);
      appendFileSync(process.env.FAKE_FEED_LOG, JSON.stringify({
        method, path: url.pathname, noCache: url.searchParams.get("noCache"),
      }) + "\n");
      const [status, headers, body] = serve(method, url, controls,
        (name) => readFileSync(join(process.cwd(), "dist-linux", name)));
      if (status !== 302 || redirect !== "follow") return new Response(body, { status, headers });
      url = new URL(headers.location, url);
    }
    throw new Error("Too many redirects");
  };
}

async function fixture(t) {
  // Keep the checkout and /tmp free of test artifacts after each case.
  const cache = join(scripts, "../linux/.cache");
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(join(cache, "test-publish-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const dist = join(root, "dist-linux");
  for (const dir of ["bin", "dist-linux", "desktop", "linux"]) mkdirSync(join(root, dir));
  const runner = join(root, "linux/release.mjs");
  copyFileSync(join(scripts, "../linux/release.mjs"), runner);
  for (const [name, fn] of [["git", fakeGit], ["gh", fakeGh]]) {
    // A Node path containing spaces cannot be the interpreter in a shebang.
    writeFileSync(join(bin, name + ".cjs"), "(" + fn.toString() + ")();\n");
    writeFileSync(join(bin, name), '#!/bin/sh\nexec "$FIXTURE_NODE" "$FIXTURE_BIN/' + name + '.cjs" "$@"\n', { mode: 0o755 });
  }
  json(join(root, "desktop/package.json"), { version });
  const log = join(root, "gh.jsonl");
  const statePath = join(root, "gh-state.json");
  const feedLog = join(root, "feed.jsonl");
  const state = { ref: null, releases: {} };
  const requests = [];
  const controls = { staleReads: 0, feedReads: 0, hangAfter: Infinity };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    requests.push({ method: req.method, path: url.pathname, noCache: url.searchParams.get("noCache") });
    // A feed that stops answering: the publisher's own deadline has to cut the request off.
    if (req.method === "GET" && url.pathname === "/linux-channel/linux.json" && ++controls.feedReads > controls.hangAfter) return;
    const [status, headers, body] = serveFeed(req.method, url, controls, (name) => readFileSync(join(dist, name)));
    // Node 26's fetch takes about 0.9 s to reuse an idle keep-alive socket, which
    // these short verify budgets would read as a slow feed. Close each connection.
    res.writeHead(status, { ...headers, connection: "close" }).end(body);
  });
  let preload = [];
  let feed;
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
    feed = `http://127.0.0.1:${server.address().port}/linux-channel`;
  } catch (error) {
    if (!["EPERM", "EACCES"].includes(error.code)) throw error;
    t.diagnostic("Loopback listen denied. Using socket-free feed fixtures.");
    const shim = join(root, "fake-fetch.cjs");
    writeFileSync(shim, `(${fakeFetch.toString()})(${serveFeed.toString()});\n`);
    preload = ["--require", shim];
    feed = "http://127.0.0.1/linux-channel";
  }

  function build({ buildCommit = head, publishers = [{ keyId: "release-publisher", publicKey: "fixture public key" }] } = {}) {
    const files = [];
    for (const [arch, debArch] of [["x86_64", "amd64"], ["aarch64", "arm64"]]) {
      const top = `beezilla-${version}-linux-${arch}`;
      const opt = join(root, top, "opt/beezilla");
      mkdirSync(join(opt, "app"), { recursive: true });
      json(join(opt, "BUILD.json"), { gitSha: buildCommit, version, arch });
      json(join(opt, "app/publishers.json"), { publishers });
      for (const [format, name] of [
        ["rpm", `beezilla-${version}-1.${arch}.rpm`],
        ["deb", `beezilla_${version}-1_${debArch}.deb`],
        ["tar", `${top}.tar.gz`],
      ]) {
        const path = join(dist, name);
        if (format === "tar") execFileSync("tar", ["-czf", path, "-C", root, top]);
        else writeFileSync(path, name + "\n");
        const bytes = readFileSync(path);
        files.push({ name, arch, format, size: bytes.length, sha256: sha(bytes), url: `${feed}/${name}` });
      }
    }
    writeFileSync(join(dist, "install.sh"), "#!/bin/sh\n");
    writeFileSync(join(dist, "SHA256SUMS"), files.map((file) => `${file.sha256}  ${file.name}\n`).join(""));
    json(join(dist, "linux.json"), { version, files });
    return files;
  }
  const files = build();

  async function publish(args = [], { dirty = "", timeout = 2_000, localTag = "" } = {}) {
    json(statePath, state);
    writeFileSync(log, "");
    writeFileSync(feedLog, "");
    let result;
    try {
      result = { ...await exec(process.execPath, [...preload, runner, ...args], {
        cwd: root,
        timeout: 15_000,
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          FIXTURE_NODE: process.execPath, FIXTURE_BIN: bin,
          BZ_LINUX_FEED_URL: feed,
          BZ_LINUX_VERIFY_TIMEOUT_MS: String(timeout),
          FAKE_DIRTY: dirty,
          FAKE_HEAD: head,
          FAKE_LOCAL_TAG: localTag,
          FAKE_VERSION_TAG: tag,
          FAKE_GH_REPO: `github.com/${args.includes("--repo") ? args[args.indexOf("--repo") + 1] : "GumbyEnder/agent-relay"}`,
          FAKE_GH_LOG: log,
          FAKE_GH_STATE: statePath,
          FAKE_FEED_LOG: feedLog,
          FAKE_FEED_CONTROLS: JSON.stringify(controls),
        },
      }), code: 0 };
    } catch (error) {
      assert.equal(typeof error.code, "number", error.stack);
      result = { stdout: error.stdout, stderr: error.stderr, code: error.code };
    }
    const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    for (const line of readFileSync(feedLog, "utf8").trim().split("\n").filter(Boolean)) requests.push(JSON.parse(line));
    return { ...result, calls, writes: calls.filter((call) => call.write), actual: JSON.parse(readFileSync(statePath, "utf8")) };
  }
  const oldAssets = ["old.rpm", "old.deb"].map((name) => ({ name, size: 1, digest: "sha256:" + "c".repeat(64) }));
  const asset = (name) => {
    const bytes = readFileSync(join(dist, name));
    return { name, size: bytes.length, digest: "sha256:" + sha(bytes) };
  };
  return { root, dist, build, publish, state, oldAssets, asset, requests, files, feed,
    setStale: (count) => { controls.staleReads = count; },
    setWrongLength: (name) => { controls.wrongLength = name; },
    setHangAfter: (count) => { controls.hangAfter = count; },
  };
}

function refused(result, reason) {
  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, reason);
  assert.deepEqual(result.writes, []);
}

function uploaded(result, release) {
  return result.writes.filter(({ args }) => args[1] === "upload" && args[4] === release)
    .map(({ args }) => args.slice(5, args.indexOf("--clobber")).map((path) => path.split("/").pop()));
}
const existing = (id, assets) => ({ databaseId: id, isPrerelease: true, isDraft: false, assets });

test("dry run reports a dirty tree and previews tags, uploads, pruning and verification without writes", async (t) => {
  const f = await fixture(t);
  f.state.releases[channel] = existing(1, f.oldAssets);
  const result = await f.publish(["--dry-run"], { dirty: " M changed.txt" });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /working tree is dirty.*real publish would refuse/i);
  assert.match(result.stdout, /Would create remote tag linux-v9\.8\.7/);
  assert.match(result.stdout, /Would upload to linux-channel: linux\.json/);
  assert.match(result.stdout, /Would delete old\.rpm from linux-channel/);
  assert.match(result.stdout, /Would fetch .*noCache/);
  assert.deepEqual(result.writes, []);
  assert.deepEqual(f.requests, []);
});

test("dirty tree is refused before any gh call", async (t) => {
  const result = await (await fixture(t)).publish([], { dirty: "?? untracked.txt" });
  refused(result, /Working tree is dirty/);
  assert.deepEqual(result.calls, []);
});

test("missing manifest and version mismatch are refused", async (t) => {
  const f = await fixture(t);
  const manifest = join(f.dist, "linux.json");
  json(manifest, { version: "1.2.3", files: f.files });
  refused(await f.publish(), /differs from desktop\/package\.json/);
  rmSync(manifest);
  refused(await f.publish(), /dist-linux\/linux\.json is missing/);
});

test("missing, truncated and same-size tampered packages are refused", async (t) => {
  const f = await fixture(t);
  const path = join(f.dist, f.files[0].name);
  writeFileSync(path, Buffer.alloc(f.files[0].size));
  refused(await f.publish(), /SHA-256 mismatch/);
  writeFileSync(path, "short");
  refused(await f.publish(), /Size mismatch/);
  rmSync(path);
  refused(await f.publish(), /is missing/);
});

test("tarball commit and publisher-pin guards check the packaged files", async (t) => {
  const f = await fixture(t);
  f.build({ buildCommit: otherCommit });
  refused(await f.publish(), /BUILD\.json names commit .*but HEAD/);
  f.build({ publishers: [] });
  refused(await f.publish(), /no usable publisher pins/);
  f.build({ publishers: [{ keyId: "test-publisher", publicKey: "fixture" }] });
  refused(await f.publish(), /DEV publisher pin/);
});

test("a mismatched local tag or annotated remote tag requires --move-tag", async (t) => {
  const f = await fixture(t);
  refused(await f.publish([], { localTag: otherCommit }), /points at .*Pass --move-tag/);
  f.state.ref = { type: "tag", sha: "c".repeat(40) };
  f.state.annotatedCommit = otherCommit;
  refused(await f.publish(), /points at .*Pass --move-tag/);
  const notes = join(f.root, "notes.md");
  writeFileSync(notes, "Custom maintainer notes.\n");
  const result = await f.publish(["--move-tag", "--notes", notes, "--repo", "Example/fork"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.actual.ref.sha, head);
  assert.match(result.actual.releases[tag].body, /moved from .*--move-tag/);
  assert.match(result.actual.releases[tag].body, /Custom maintainer notes/);
  assert.ok(result.actual.releases[channel].isPrerelease);
  const create = result.writes.find(({ args }) => args[1] === "create" && args[4] === channel);
  assert.match(create.args[5], /\/install\.sh$/);
  assert.ok(uploaded(result, channel).flat().every((name) => name !== "install.sh"));
});

test("uploads manifest last, retains identical installer, and prunes one stale file per call", async (t) => {
  const f = await fixture(t);
  f.state.releases[channel] = existing(1, [...f.oldAssets, f.asset("install.sh")]);
  f.state.omitViewDigests = true;
  f.setStale(2);
  const result = await f.publish();
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.deepEqual(uploaded(result, tag), [[...f.files.map((file) => file.name), "install.sh", "SHA256SUMS"], ["linux.json"]]);
  assert.deepEqual(uploaded(result, channel), [[...f.files.map((file) => file.name), "SHA256SUMS"], ["linux.json"]]);
  const deletes = result.writes.filter(({ args }) => args[1] === "delete-asset");
  assert.deepEqual(deletes.map(({ args }) => args.slice(args.indexOf("--") + 1)), [["old.rpm"], ["old.deb"]]);
  assert.ok(deletes.every((call) => result.writes.indexOf(call) > result.writes.findIndex(({ args }) =>
    args[1] === "upload" && args[4] === channel && args[5].endsWith("/linux.json"))));
  assert.deepEqual(result.actual.releases[channel].assets.map((asset) => asset.name).sort(),
    [...f.files.map((file) => file.name), "install.sh", "SHA256SUMS", "linux.json"].sort());
  assert.match(result.stdout, /published linux-v9\.8\.7.*after 3 GET\(s\).*8\/8 files/);
  const gets = f.requests.filter(({ method }) => method === "GET");
  assert.equal(gets.length, 3);
  assert.ok(gets.every(({ noCache }) => /^\d+$/.test(noCache)));
  assert.equal(new Set(gets.map(({ noCache }) => noCache)).size, gets.length);
  assert.equal(f.requests.filter(({ method, path }) => method === "HEAD" && path.startsWith("/cdn/")).length, 8);
});

test("interrupted upload cannot advertise the new release, including a same-version replacement", async (t) => {
  const f = await fixture(t);
  const previous = f.asset("linux.json");
  const installer = f.asset("install.sh");
  f.state.releases[channel] = existing(1, [previous, installer, ...f.oldAssets]);
  f.state.failUpload = channel;
  const upgrade = await f.publish();
  assert.equal(upgrade.code, 1);
  assert.match(upgrade.stderr, /simulated interruption/);
  assert.deepEqual(upgrade.actual.releases[channel].assets, f.state.releases[channel].assets);
  const replaced = { ...f.asset(f.files[0].name), digest: "sha256:" + "d".repeat(64) };
  f.state.releases[channel].assets.push(replaced);
  const retry = await f.publish();
  assert.equal(retry.code, 1);
  assert.ok(!retry.actual.releases[channel].assets.some(({ name }) => name === "linux.json"));
  assert.ok(retry.actual.releases[channel].assets.some(({ name }) => name === "install.sh"));
  assert.deepEqual(f.requests, []);
});

test("stale feed and incorrect redirected content-length report unconfirmed publication", async (t) => {
  const f = await fixture(t);
  f.setStale(Number.MAX_SAFE_INTEGER);
  const stale = await f.publish([], { timeout: 500 });
  assert.equal(stale.code, 1);
  assert.match(stale.stdout, /published, feed not yet confirmed .*announces 9\.8\.6.*HEAD checks were not reached/);
  assert.ok(f.requests.filter(({ method }) => method === "GET").length > 1);
  assert.ok(f.requests.every(({ method }) => method === "GET"));
  f.setStale(0);
  f.setWrongLength(f.files[0].name);
  const wrong = await f.publish();
  assert.equal(wrong.code, 1);
  assert.match(wrong.stdout, /published, feed not yet confirmed .*7\/8 files.*HTTP 200, length/);
});

test("a feed check cut off by the deadline keeps what the feed last announced", async (t) => {
  const f = await fixture(t);
  f.setStale(Number.MAX_SAFE_INTEGER);
  f.setHangAfter(1);
  const result = await f.publish([], { timeout: 1500 });
  assert.equal(result.code, 1);
  assert.match(result.stdout,
    /published, feed not yet confirmed .*GET attempted 2 time\(s\); linux\.json announces 9\.8\.6, expected .* \(the last check timed out\); file HEAD checks were not reached/);
});

test("authentication error while inspecting a release is not taken as absence", async (t) => {
  const f = await fixture(t);
  f.state.failView = channel;
  refused(await f.publish(), /HTTP 401/);
});

test("the rolling channel cannot be rolled back by publishing an older checkout", async (t) => {
  const f = await fixture(t);
  f.state.releases[channel] = existing(1, [{ ...f.oldAssets[0], name: "beezilla_9.10.0-1_amd64.deb" }]);
  refused(await f.publish(), /linux-channel already carries packages for newer version 9\.10\.0/);
});

test("the installer downloads a pinned package from the archived release", async (t) => {
  const f = await fixture(t);
  const source = readFileSync(join(scripts, "../linux/install.sh"), "utf8");
  // Exercise the download and checksum logic without invoking systemd or a package manager.
  const start = source.indexOf("check_download_url() {");
  const end = source.indexOf("\naction=install", start);
  assert.ok(start >= 0 && end > start);
  const script = join(f.root, "pinned-install.sh");
  writeFileSync(script, [
    "set -eu",
    "fail() { printf '%s\\n' \"$*\" >&2; exit 1; }",
    "curl() {",
    "    while [ \"$1\" != \"-o\" ]; do shift; done",
    "    output=$2",
    "    url=$4",
    "    printf '%s\\n' \"$url\"",
    "    [ \"${url%/*}\" = \"$ARCHIVE\" ] || return 1",
    "    cp \"$DIST/${url##*/}\" \"$output\"",
    "}",
    "temp=$PWD", "version=$PIN", "arch=x86_64", "format=rpm",
    "feed=$FEED", "offline=", "version_feed=",
    source.slice(start, end),
  ].join("\n"));
  const archive = f.feed.replace(/linux-channel$/, tag);
  const result = await exec("sh", [script], {
    cwd: f.root,
    env: { ...process.env, FEED: f.feed, ARCHIVE: archive, PIN: version, DIST: f.dist, BZ_ALLOW_HTTP_FEED: "1" },
  });
  const name = f.files[0].name;
  assert.deepEqual(result.stdout.trim().split("\n"), [
    archive + "/linux.json", archive + "/" + name, "Verified SHA-256 for " + name + ".",
  ]);
});

function installerFunctions(from, to) {
  const source = readFileSync(join(scripts, "../linux/install.sh"), "utf8");
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}

async function installerProbe(body, args = [], env = {}) {
  try {
    const result = await exec("sh", ["-eu", "-c", 'fail() { printf "%s\\n" "$*" >&2; exit 1; }; ' + body, "fixture", ...args],
      { env: { ...process.env, BZ_ALLOW_HTTP_FEED: "0", ...env } });
    return { ...result, code: 0 };
  } catch (err) {
    if (typeof err.code !== "number") throw err;
    return { stdout: err.stdout, stderr: err.stderr, code: err.code };
  }
}

function installerScratch(t) {
  const cache = join(scripts, "../linux/.cache");
  mkdirSync(cache, { recursive: true });
  const path = mkdtempSync(join(cache, "test-installer-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test("offline installer snapshots readable inputs privately and rejects outside links", async (t) => {
  const work = installerScratch(t);
  const source = join(work, "source");
  const snapshot = join(work, "snapshot");
  mkdirSync(source);
  writeFileSync(join(source, "manifest"), "original");
  symlinkSync("manifest", join(source, "internal-link"));
  const stage = installerFunctions("validate_tree_links() {", "\nif [ -n \"$offline\" ]; then") + '\nstage_offline "$1" "$2"';
  const staged = await installerProbe(stage, [source, snapshot]);
  assert.equal(staged.code, 0, staged.stderr);
  assert.equal(statSync(snapshot).mode & 0o777, 0o700);
  writeFileSync(join(source, "manifest"), "changed");
  assert.equal(readFileSync(join(snapshot, "internal-link"), "utf8"), "original");
  writeFileSync(join(work, "outside"), "outside");
  symlinkSync("../outside", join(source, "escaping-link"));
  const rejected = await installerProbe(stage, [source, join(work, "unsafe")]);
  assert.equal(rejected.code, 1);
  assert.match(rejected.stderr, /symbolic link.*input directory/);
});

test("installer rejects unsafe names and escaping symlinks in tar listings", async (t) => {
  const work = installerScratch(t);
  const validate = installerFunctions("validate_tarball() {", "\nread_manifest() {");
  const check = (list, detail) => installerProbe(
    // Model GNU tar's escaped output. macOS ships BSD tar.
    'tar() { case "$*" in *-tvzf*) printf "%s\\n" "$DETAIL";; *) printf "%s\\n" "$LIST";; esac; }; ' +
    'temp=$1; ' + validate + '\nvalidate_tarball fixture.tar.gz',
    [work], { LIST: list, DETAIL: detail });
  const file = "-rw-r--r-- 0/0 4 2026-01-01 00:00 release/share/value";
  const link = (target) => "lrwxrwxrwx 0/0 0 2026-01-01 00:00 release/bin/value -> " + target;
  const safe = await check("release/share/value\nrelease/bin/value", file + "\n" + link("../share/value"));
  assert.equal(safe.code, 0, safe.stderr);
  for (const [list, detail] of [
    ["/release/value", file],
    ["release/../value", file],
    ["release/bin/value", link("../../outside")],
    ["release/bin/value", link("/outside")],
  ]) {
    const result = await check(list, detail);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /unsafe path, symbolic link, or archive entry/);
  }
});

test("installer requires HTTPS and configures bounded downloads and redirects", async () => {
  const download = installerFunctions("check_download_url() {", "\nvalidate_tarball() {");
  const fixture = 'curl() { printf "%s\\n" "$@"; }; ' + download + '\ndownload "$1" fixture';
  const refused = await installerProbe(fixture, ["http://example.invalid/file"]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /requires HTTPS/);
  const secure = await installerProbe(fixture, ["https://example.invalid/file"]);
  assert.equal(secure.code, 0, secure.stderr);
  assert.match(secure.stdout, /--proto\n=https\n--proto-redir\n=https\n--max-time\n600\n--max-filesize\n1073741824/);
  const allowed = await installerProbe(fixture, ["http://example.invalid/file"], { BZ_ALLOW_HTTP_FEED: "1" });
  assert.equal(allowed.code, 0, allowed.stderr);
  assert.match(allowed.stdout, /--proto-redir\n=http,https/);
});

test("the service seals its state and removal reports how to erase retained data and keys", async () => {
  const packageDir = join(scripts, "../linux/packaging");
  const unit = readFileSync(join(packageDir, "beezilla.service"), "utf8");
  assert.match(unit, /^ExecStart=\/usr\/bin\/env BZ_STATE_DIR=\/var\/lib\/beezilla NODE_ENV=production /m);
  assert.match(unit, /^TasksMax=1024$/m);
  assert.doesNotMatch(unit, /^MemoryMax=/m);
  for (const action of ["0", "remove"]) {
    const { stdout } = await exec("sh", [join(packageDir, "scripts/postremove.sh"), action]);
    assert.match(stdout, /\/var\/lib\/beezilla \(data\).*\/etc\/beezilla\/secret\.key \(unlocks saved keys\)/);
    assert.match(stdout, /sudo rm -rf -- \/var\/lib\/beezilla/);
    assert.match(stdout, /sudo rm -f -- \/etc\/beezilla\/secret\.key/);
    assert.match(stdout, /sudo userdel beezilla/);
  }
});
