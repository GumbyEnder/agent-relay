#!/usr/bin/env node
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBridge } from "../linux/gateway/bridge-routes.mjs";
import { createKeyFile, loadCipher } from "../linux/gateway/cipher.mjs";
import { accountCredentialDiagnostic, createConnect } from "../linux/gateway/connect.mjs";
import { createRelay } from "../linux/gateway/relay.mjs";
import { clearManagedAccount, createRuntimeEnv, storeManagedAccount } from "../linux/gateway/runtime-env.mjs";
import { createGatewayServer } from "../linux/gateway/server.mjs";
import { watchUpdates } from "../linux/gateway/updates.mjs";
import { cloudBaseUrl as desktopCloudBaseUrl } from "../desktop/connect.mjs";
import { loadInference, saveInference } from "./lib/inference.mjs";
import { loadManagedSearch, saveSearchKey } from "./lib/search-keys.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const work = join(root, "linux/.cache");
mkdirSync(work, { recursive: true });
const scratch = mkdtempSync(join(work, "test-connect-"));
const stateDir = join(scratch, "gateway");
const dataDir = join(scratch, "data");
const deviceFile = join(stateDir, "device.json");
const identityFile = join(dataDir, "identity.json");
const keyPath = join(scratch, "secret.key");
const servers = [];
const messages = [];
const audit = (event) => messages.push(event);
const log = (message) => messages.push(message);
const account = { name: "Ava Example", email: "ava@example.test" };
const device = "bzd_device_fixture_long_term";
const code = "device_fixture_private_code";
const userCode = "ABCD-1234";
const expired = { ok: false, code: "invalid_token", error: "this token is not valid for this endpoint" };
const token = (scope, n) => "bz1." + scope + ".signature" + n;
let now = Date.UTC(2026, 3, 1);
let failures = 0;
let minter, relay;
const timers = new Map();
let sequence = 0;
function schedule(fn, ms) {
  const id = ++sequence;
  timers.set(id, { fn, expires: now + ms });
  return () => timers.delete(id);
}
async function advance(ms) {
  const end = now + ms;
  for (;;) {
    const next = [...timers.entries()].sort((a, b) => a[1].expires - b[1].expires)[0];
    if (!next || next[1].expires > end) break;
    const [id, { fn, expires }] = next;
    timers.delete(id);
    now = expires;
    await fn();
  }
  now = end;
}
async function listen(handler) {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://" + server.address().address + ":" + server.address().port;
}
async function check(name, run) {
  try {
    await run();
    console.log("PASS  " + name);
  } catch (err) {
    failures++;
    console.error("FAIL  " + name + " — " + err.message);
  }
}

const requests = [];
const upstreamCalls = [];
const json = (res, status, value) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
};
const cloudCalls = (path) => requests.filter((request) => request.path === "/api/device/" + path);
let tokenPoll = "authorization_pending";
let deniedMints = false;
let mintLifetime;
let heldToken;
let issuedAccount = account;
let mintNumber = 0;
let streamEnd;
let cloudUrl;
try {
  const upstream = await listen(async (req, res) => {
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    upstreamCalls.push({ path: req.url, authorization: req.headers.authorization, body: Buffer.concat(buffers).toString() });
    if (req.url.startsWith("/api/inference/")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n");
      streamEnd = () => res.end("data: second\n\n");
    } else json(res, 200, { web: { results: [] } });
  });
  cloudUrl = await listen(async (req, res) => {
    let content = "";
    for await (const chunk of req) content += chunk;
    const body = JSON.parse(content);
    requests.push({ path: req.url, authorization: req.headers.authorization, body, at: now });
    switch (req.url) {
      case "/api/device/code": return json(res, 200, {
        device_code: code, user_code: userCode, verification_uri: cloudUrl + "/device",
        verification_uri_complete: cloudUrl + "/device?code=" + userCode, expires_in: 600, interval: 5,
      });
      case "/api/device/token": {
        if (heldToken) await heldToken();
        if (tokenPoll !== "approved") return json(res, 400, { error: tokenPoll });
        tokenPoll = "expired_token";
        return json(res, 200, { credential: device, account: issuedAccount, grant_id: "grant-1" });
      }
      case "/api/device/mint": {
        if (req.headers.authorization !== "Bearer " + device || deniedMints === "revoked") {
          return json(res, 401, { ok: false, code: "device_revoked" });
        }
        if (deniedMints === "invalid_token") return json(res, 401, { ok: false, code: "invalid_token" });
        if (deniedMints === "forbidden") return json(res, 403, { error: "not allowed" });
        if (deniedMints === "plain") return res.writeHead(401, { "content-type": "text/plain" }).end("unauthorized");
        if (deniedMints === "bad_request") return json(res, 400, { error: "bad request" });
        if (deniedMints) return json(res, 503, { ok: false });
        mintNumber++;
        const capability = (scope, duration, urls) => ({
          ok: true, token: token(scope, mintNumber), expiresAt: new Date(now + duration * 1000).toISOString(),
          expiresInSeconds: mintLifetime ?? duration, model: "fixture/managed", ...urls,
        });
        return json(res, 200, {
          ok: true, account,
          inference: capability("inference", 3600, { baseUrl: upstream + "/api/inference" }),
          search: capability("search", 900, { endpoint: upstream + "/api/search" }),
          music: capability("music", 300, { endpoint: upstream + "/api/inference/music" }),
        });
      }
      case "/api/device/disconnect": return json(res, req.headers.authorization === "Bearer " + device ? 200 : 401, { ok: true });
      default: return json(res, 404, {});
    }
  });

  mkdirSync(stateDir, { mode: 0o700 });
  mkdirSync(dataDir, { mode: 0o700 });
  createKeyFile(keyPath);
  const cipher = loadCipher({ keyFile: keyPath });
  let restarts = 0;
  const changes = [];
  const supervisor = { isHealthy: () => true, stop: async () => {}, start: async () => { restarts++; } };
  const options = { dataDir, cipher, stateDir, cloudUrl, version: "0.3.7", hostname: "fixture-machine✿", publicHost: "buzzy.example.test",
    now: () => now, schedule, audit, log };
  let applyRuntimeEnv;
  minter = createConnect({ ...options, onChange: async (change) => {
    changes.push(change);
    const cleared = change === "disconnected" ? clearManagedAccount(dataDir) : undefined;
    if (!cleared) storeManagedAccount({ dataDir, cipher, connect: minter, relay });
    applyRuntimeEnv();
    await supervisor.start();
    return { cleared, restarted: true };
  } });
  relay = await createRelay({ getToken: minter.getToken, allowHttp: minter.allowHttp });
  for (const name of ["BZ_BRAVE_KEY", "BZ_LOCAL_OWNER_NAME", "BZ_LOCAL_OWNER_EMAIL", "BZ_CHAT_KEY",
    "BZ_CHAT_BASE_URL", "BZ_CHAT_MODEL"]) delete process.env[name];
  applyRuntimeEnv = createRuntimeEnv({ dataDir, cipher, connect: minter, relay, log });
  const updateState = { installed: "0.3.7", available: "0.4.0", checkedAt: "fixture" };
  let updateChecks = 0;
  const updates = { status: () => updateState, check: async () => { updateChecks++; return updateState; } };
  const bridge = createBridge({ dataDir, cipher, supervisor, connect: minter, relay, applyRuntimeEnv, updates, log });
  const gateway = createGatewayServer({
    root, bridge, connect: minter, owner: { verifySession: async (id) => id === "owner-fixture" ? {} : null },
    proxy: { handle: (req, res) => json(res, 200, { reachedRuntime: true }) },
    managedExpired: () => process.env.BZ_MANAGED_EXPIRED === "1",
  });
  servers.push(gateway);
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const origin = "http://127.0.0.1:" + gateway.address().port;
  const browser = (path, { auth = true, method = "GET", body, accept } = {}) => fetch(origin + path, {
    method, body, redirect: "manual",
    headers: { ...(auth ? { cookie: "bz_session=owner-fixture" } : {}), ...(method === "POST" ?
      { origin, "content-type": "application/json" } : {}), ...(accept ? { accept } : {}) },
    signal: AbortSignal.timeout(4000),
  });
  const bridgeRequest = async (path) => (await browser("/_bz/bridge/" + path, { method: "POST", body: "null" })).json();
  const local = (path, options) => fetch(relay.origin + path, {
    ...options, headers: { ...options?.headers, authorization: "Bearer " + relay.key }, signal: AbortSignal.timeout(4000),
  });
  function rawRelay(path, method = "GET", target = relay) {
    return new Promise((resolve, reject) => {
      const req = request(target.origin, { path, method, headers: { authorization: "Bearer " + target.key } }, (res) => {
        res.resume();
        res.once("end", () => resolve(res.statusCode));
        res.once("error", reject);
      });
      req.setTimeout(4000, () => req.destroy(new Error("Relay did not answer.")));
      req.once("error", reject);
      req.end();
    });
  }

  function accountCase(name, overrides = {}, saved) {
    const dir = join(scratch, name);
    mkdirSync(dir);
    const file = join(dir, "device.json");
    if (saved) writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
    const config = { ...options, stateDir: dir, dataDir: join(dir, "data"), ...overrides };
    return { file, config, manager: createConnect(config) };
  }
  const encryptedCredential = { encrypted: true, credential: cipher.encrypt(device).toString("base64"), account };
  async function stream(expectedToken) {
    const res = await local("/inference/chat/completions?stream=1", { method: "POST", body: "fixture input" });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    try {
      const first = await reader.read();
      assert.equal(first.done, false);
      assert.equal(Buffer.from(first.value).toString(), "data: first\n\n");
      assert.deepEqual(upstreamCalls.at(-1), {
        path: "/api/inference/chat/completions?stream=1", authorization: "Bearer " + expectedToken, body: "fixture input",
      });
      streamEnd();
      assert.equal(Buffer.from((await reader.read()).value).toString(), "data: second\n\n");
      assert.equal((await reader.read()).done, true);
    } finally {
      streamEnd?.();
      await reader.cancel();
    }
  }

  await check("owner-only connect page starts one flow and polls without exposing the device code", async () => {
    assert.equal((await browser("/_bz/connect/status", { auth: false })).status, 401);
    const [started, same] = await Promise.all([bridgeRequest("account/signin"), bridgeRequest("settings/connect")]);
    assert.deepEqual(started, same);
    assert.equal(started.ok, true);
    assert.equal(started.data.pending, true);
    assert.equal(started.data.userCode, userCode);
    assert.equal(cloudCalls("code").length, 1);
    assert.deepEqual(cloudCalls("code")[0].body, { client_name: "fixture-machine", client_host: "buzzy.example.test", client_version: "0.3.7" });
    const page = await (await browser("/_bz/connect")).text();
    assert.match(page, /ABCD-1234/);
    assert.match(page, /Open beezilla\.net to approve/);
    assert.match(page, /Approve only if you started this on your own server/);
    assert.match(page, /\/_bz\/static\/connect\.js/);
    const pending = await (await browser("/_bz/connect/status")).json();
    assert.equal(pending.state, "pending");
    assert.doesNotMatch(JSON.stringify(pending) + page, new RegExp(code));
    await advance(4999);
    assert.equal(cloudCalls("token").length, 0);
    await advance(1);
    assert.equal(minter.status().state, "pending");
  });

  await check("approval encrypts the credential, adopts identity, mints all scopes, and configures the runtime once", async () => {
    tokenPoll = "approved";
    await advance(5000);
    assert.deepEqual(minter.status().account, account);
    assert.equal(minter.status().state, "connected");
    const raw = readFileSync(deviceFile, "utf8");
    assert.doesNotMatch(raw, /bzd_|bz1\./);
    const saved = JSON.parse(raw);
    assert.equal(saved.encrypted, true);
    assert.equal(cipher.decrypt(saved.credential), device);
    assert.equal(statSync(deviceFile).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(identityFile, "utf8")).email, account.email);
    assert.deepEqual(cloudCalls("mint").at(-1).body, { scopes: ["inference", "search", "music"] });
    assert.equal(cloudCalls("mint").at(-1).authorization, "Bearer " + device);
    assert.equal(process.env.BZ_LOCAL_OWNER_NAME, account.name);
    assert.equal(process.env.BZ_CHAT_KEY, relay.key);
    assert.equal(process.env.BZ_CHAT_BASE_URL, relay.origin + "/inference");
    assert.equal(process.env.BZ_MUSIC_VIA_GATEWAY, relay.origin + "/inference");
    assert.equal(process.env.BZ_CHAT_MODEL, "fixture/managed");
    assert.equal(process.env.BZ_SEARCH_TOKEN, relay.key);
    assert.equal(process.env.BZ_SEARCH_GATEWAY_URL, relay.origin + "/search");
    assert.equal(process.env.BZ_MANAGED_EXPIRED, undefined);
    assert.equal(restarts, 1);
    assert.equal(loadInference(dataDir, cipher).provider, "beezilla");
    assert.equal(loadInference(dataDir, cipher).expiresAt, null);
    assert.equal(loadManagedSearch(dataDir, cipher).token, relay.key);
    const settings = (await bridgeRequest("settings/get")).data;
    assert.equal(settings.inference.provider, "beezilla");
    assert.equal(settings.inference.key, null);
    assert.equal(settings.search.provider, "beezilla");
    for (const name of ["inference.json", "search.json"]) assert.doesNotMatch(readFileSync(join(dataDir, name), "utf8"), /bz1\.|bzd_/);
  });

  await check("loopback relay rejects missing keys and forwards streamed inference and the search query", async () => {
    assert.equal(new URL(relay.origin).hostname, "127.0.0.1");
    const unauthorized = await fetch(relay.origin + "/inference/chat/completions");
    assert.equal(unauthorized.status, 401);
    await unauthorized.body.cancel();
    assert.equal(upstreamCalls.length, 0);
    assert.equal((await local("/wrong")).status, 404);
    await stream(token("inference", 1));
    const result = await local("/search?q=purple%20bees&count=5");
    await result.json();
    assert.deepEqual(upstreamCalls.at(-1), {
      path: "/api/search?q=purple%20bees&count=5", authorization: "Bearer " + token("search", 1), body: "",
    });
  });

  await check("the shortest lifetime replaces live tokens at 80 percent without restarting the runtime", async () => {
    await advance(239_999);
    assert.equal(cloudCalls("mint").length, 1);
    await advance(1);
    assert.equal(cloudCalls("mint").length, 2);
    assert.equal(restarts, 1);
    await stream(token("inference", 2));
    assert.equal((await bridgeRequest("account/refresh")).data.expiresAt, minter.status().tokensExpireAt);
    assert.equal(cloudCalls("mint").length, 2);
  });

  await check("relay confines methods and raw encoded paths to a non-root minted endpoint", async () => {
    const before = upstreamCalls.length;
    assert.equal(await rawRelay("/search", "PUT"), 405);
    assert.equal(await rawRelay("/search", "DELETE"), 405);
    for (const segment of [".", "..", "%2e.", "%252e%252e", "%25%32%65", "..;", "..%3b", "chat%3B",
      "chat%253b", "%2fsecret", "%5csecret", "part\\secret"]) {
      assert.equal(await rawRelay("/inference/" + segment + "/escape"), 404, segment);
    }
    for (const url of [upstream, upstream + "/", upstream + "/%2e%2e/x", upstream + "/api;%3b"]) {
      const confined = await createRelay({ allowHttp: true, getToken: () => ({ url, token: token("inference", 1) }) });
      try { assert.equal(await rawRelay("/inference/chat/completions", "POST", confined), 401); }
      finally { await confined.close(); }
    }
    assert.equal(upstreamCalls.length, before);
    assert.equal(await rawRelay("/search?q=query%3Bvalue", "HEAD"), 200);
  });

  await check("network failure backs off and retains an unexpired token, then a revocation fails closed", async () => {
    deniedMints = true;
    await advance(240_000);
    assert.equal(cloudCalls("mint").length, 3);
    assert.equal(minter.getToken("inference").token, token("inference", 2));
    await advance(29_999);
    assert.equal(cloudCalls("mint").length, 3);
    deniedMints = "revoked";
    await advance(1);
    assert.equal(cloudCalls("mint").length, 4);
    assert.equal(restarts, 2);
    assert.deepEqual(changes, ["ready", "revoked"]);
    assert.equal(process.env.BZ_CHAT_KEY, undefined);
    assert.equal(process.env.BZ_CHAT_BASE_URL, undefined);
    assert.equal(process.env.BZ_SEARCH_TOKEN, undefined);
    assert.equal(process.env.BZ_MANAGED_EXPIRED, "1");
    assert.equal(existsSync(join(dataDir, "inference.json")), false);
    assert.equal(existsSync(join(dataDir, "search.json")), false);
    const settings = (await bridgeRequest("settings/get")).data;
    assert.equal(settings.inference.expired, true);
    assert.equal(settings.searchNeedsReconnect, true);
    assert.equal(minter.status().state, "revoked");
    assert.equal(existsSync(deviceFile), false);
    const refused = await local("/inference/chat/completions");
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), expired);
    const turn = await browser("/api/buzzy/chat", { method: "POST", body: "{}" });
    assert.match(await turn.text(), /^event: done\ndata: .*"code":"managed_expired"/);
    assert.equal((await bridgeRequest("account/refresh")).needsSignIn, true);
  });

  await check("slow_down moves the next poll by five seconds and expired_token ends the flow", async () => {
    const before = cloudCalls("token").length;
    const at = now;
    await minter.start();
    tokenPoll = "slow_down";
    await advance(5000);
    assert.equal(cloudCalls("token").length, before + 1);
    tokenPoll = "expired_token";
    await advance(9999);
    assert.equal(minter.status().state, "pending");
    await advance(1);
    assert.equal(cloudCalls("token").at(-1).at - at, 15_000);
    assert.notEqual(minter.status().state, "pending");
    assert.match(minter.status().lastError, /expired/);
  });

  await check("device polling stops at the advertised deadline even if the cloud stays pending", async () => {
    tokenPoll = "authorization_pending";
    const flow = await minter.start();
    await advance(Date.parse(flow.expiresAt) - now);
    assert.notEqual(minter.status().state, "pending");
    assert.match(minter.status().lastError, /expired/);
    const before = cloudCalls("token").length;
    await advance(30_000);
    assert.equal(cloudCalls("token").length, before);
  });

  await check("reconnect respects BYOK and a new manager mints saved credentials before startup", async () => {
    saveInference(dataDir, { provider: "byok", key: "fixture-own-key" }, cipher);
    saveSearchKey(dataDir, { key: "fixture-own-search" }, cipher);
    await minter.start();
    deniedMints = false;
    tokenPoll = "approved";
    await advance(5000);
    assert.equal(minter.status().state, "connected");
    assert.equal(restarts, 3);
    assert.equal(loadInference(dataDir, cipher).provider, "byok");
    assert.equal(process.env.BZ_CHAT_KEY, "fixture-own-key");
    assert.equal(process.env.BZ_BRAVE_KEY, "fixture-own-search");
    assert.equal(process.env.BZ_SEARCH_TOKEN, undefined);
    assert.deepEqual(await (await browser("/api/buzzy/chat", { method: "POST", body: "{}" })).json(), { reachedRuntime: true });
    const reopened = createConnect(options);
    try {
      assert.equal(reopened.hasCredential(), true);
      assert.equal(reopened.getToken("inference"), null);
      assert.equal((await reopened.mint()).ok, true);
      assert.equal(reopened.getToken("inference").token, token("inference", mintNumber));
    } finally { reopened.close(); }
  });

  await check("disconnect revokes the cloud grant, clears identity and stores, and logs no secrets", async () => {
    const answer = await bridgeRequest("account/signout");
    assert.equal(answer.ok, true);
    assert.equal(answer.data.cloudDisconnected, true);
    assert.deepEqual(answer.data.cleared, ["inference", "search"]);
    assert.equal(cloudCalls("disconnect")[0].authorization, "Bearer " + device);
    assert.equal(minter.status().state, "none");
    assert.equal(restarts, 4);
    for (const file of [deviceFile, identityFile, join(dataDir, "inference.json"), join(dataDir, "search.json")]) {
      assert.equal(existsSync(file), false);
    }
    assert.equal(process.env.BZ_LOCAL_OWNER_NAME, undefined);
    assert.equal(process.env.BZ_CHAT_KEY, undefined);
    for (const secret of [device, code, userCode, relay.key, token("inference", 1), token("search", 1)]) {
      assert.ok(!messages.join("\n").includes(secret), "A credential reached the logs.");
    }
    assert.ok(messages.includes("account-connected") && messages.includes("account-revoked") && messages.includes("account-disconnected"));
  });

  await check("invalid_token, forbidden, and non-JSON mint refusals revoke the credential and stop retrying", async () => {
    for (const refusal of ["invalid_token", "forbidden", "plain"]) {
      const changes = [];
      const { manager, file } = accountCase(refusal, { onChange: (change) => changes.push(change) }, encryptedCredential);
      try {
        deniedMints = refusal;
        assert.equal((await manager.mint()).needsSignIn, true);
        assert.equal(manager.status().state, "revoked");
        assert.equal(existsSync(file), false);
        assert.deepEqual(changes, ["revoked"]);
        const count = cloudCalls("mint").length;
        await advance(21 * 60_000);
        assert.equal(cloudCalls("mint").length, count);
      } finally { await manager.close(); }
    }
    const { manager, file } = accountCase("bad-request", {}, encryptedCredential);
    try {
      deniedMints = "bad_request";
      assert.equal((await manager.mint()).ok, false);
      assert.equal(existsSync(file), true);
      const count = cloudCalls("mint").length;
      await advance(31_000);
      assert.equal(cloudCalls("mint").length, count);
    } finally {
      deniedMints = false;
      await manager.close();
    }
  });

  await check("short tokens refresh before expiry and unavailable access notifies Nitro again on recovery", async () => {
    const changes = [];
    const { manager } = accountCase("short-tokens", { onChange: (change) => changes.push(change) }, encryptedCredential);
    try {
      mintLifetime = 10;
      assert.equal((await manager.mint()).ok, true);
      const before = cloudCalls("mint").length;
      await advance(7999);
      assert.equal(cloudCalls("mint").length, before);
      deniedMints = true;
      await advance(1);
      assert.equal(cloudCalls("mint").length, before + 1);
      assert.equal(manager.getToken("inference")?.token, token("inference", mintNumber));
      await advance(2000);
      assert.deepEqual(changes, ["ready", "sign-in-needed"]);
      assert.equal(manager.status().state, "error");
      assert.equal(manager.needsSignIn(), true);
      deniedMints = false;
      await advance(28_000);
      assert.deepEqual(changes, ["ready", "sign-in-needed", "ready"]);
      assert.equal(manager.status().state, "connected");
      assert.equal(manager.needsSignIn(), false);
    } finally {
      mintLifetime = undefined;
      deniedMints = false;
      await manager.close();
    }
  });

  await check("Linux device requests default to beezilla.net and preserve explicit cloud overrides", async () => {
    const saved = process.env.BZ_CLOUD_URL;
    delete process.env.BZ_CLOUD_URL;
    try {
      assert.equal(desktopCloudBaseUrl(), "https://app.devboards.ai");
      for (const cloud of [undefined, "https://account.example.test/"]) {
        const base = cloud?.replace(/\/$/, "") ?? "https://beezilla.net";
        const requests = [];
        const { manager } = accountCase("cloud-default-" + Boolean(cloud), {
          cloudUrl: cloud,
          fetch: async (url) => {
            requests.push(String(url));
            return Response.json({
              device_code: code, user_code: userCode, verification_uri: base + "/buzzy/device",
              verification_uri_complete: base + "/buzzy/device?code=" + userCode, expires_in: 600, interval: 5,
            });
          },
        });
        try {
          assert.equal((await manager.start()).verificationUri, base + "/buzzy/device");
          assert.deepEqual(requests, [base + "/api/device/code"]);
        } finally { await manager.close(); }
      }
    } finally {
      if (saved !== undefined) process.env.BZ_CLOUD_URL = saved;
    }
  });

  await check("HTTPS cloud configuration refuses HTTP endpoints and unsafe cloud URLs", async () => {
    const transport = (url, init) => {
      assert.equal(new URL(url).protocol, "https:");
      return fetch(cloudUrl + new URL(url).pathname, init);
    };
    const wired = accountCase("https", { cloudUrl: "https://beezilla.example.test", fetch: transport }, encryptedCredential);
    try {
      await assert.rejects(wired.manager.start(), /Use an HTTPS URL/);
      const result = await wired.manager.mint();
      assert.equal(result.ok, false);
      assert.match(result.error, /usable inference endpoint.*HTTPS/);
      assert.equal(wired.manager.getToken("inference"), null);
    } finally { await wired.manager.close(); }
    const invalid = accountCase("invalid-cloud", { cloudUrl: "https://user@beezilla.example.test" });
    try { await assert.rejects(invalid.manager.start(), /Use an HTTPS URL/); }
    finally { await invalid.manager.close(); }
  });

  await check("account encryption fails closed and doctor can report ignored plaintext stores", async () => {
    const plaintext = { encrypted: false, credential: device, account };
    const { manager, config } = accountCase("plaintext", { allowPlaintextKeys: false }, plaintext);
    try {
      assert.equal(manager.hasCredential(), false);
      assert.equal(manager.status().state, "error");
      assert.match(manager.status().lastError, /ignored an unencrypted account credential/);
      assert.deepEqual(accountCredentialDiagnostic(config), { ok: false, detail: manager.status().lastError });
      const allowed = createConnect({ ...config, allowPlaintextKeys: true });
      assert.equal(allowed.hasCredential(), true);
      assert.equal(accountCredentialDiagnostic({ ...config, allowPlaintextKeys: true }).ok, true);
      await allowed.close();
    } finally { await manager.close(); }
    const missing = accountCase("unusable", { cipher: {}, allowPlaintextKeys: false });
    try { await assert.rejects(missing.manager.start(), /BeeZilla cannot encrypt the account credential/); }
    finally { await missing.manager.close(); }
    const broken = accountCase("cannot-encrypt", {
      cipher: { ...cipher, encrypt() { throw new Error("fixture encryption error"); } }, allowPlaintextKeys: false,
    });
    try {
      const before = cloudCalls("disconnect").length;
      tokenPoll = "approved";
      await broken.manager.start();
      await advance(5000);
      assert.match(broken.manager.status().lastError, /BeeZilla cannot encrypt the account credential/);
      assert.equal(existsSync(broken.file), false);
      assert.equal(cloudCalls("disconnect").length, before + 1);
    } finally { await broken.manager.close(); }
  });

  await check("an approval received after disconnect or close revokes the late credential", async () => {
    for (const action of ["disconnect", "close"]) {
      const { manager, file } = accountCase("late-" + action);
      let arrived;
      let release;
      const received = new Promise((resolve) => { arrived = resolve; });
      const held = new Promise((resolve) => { release = resolve; });
      heldToken = () => { arrived(); return held; };
      try {
        tokenPoll = "approved";
        const before = cloudCalls("disconnect").length;
        await manager.start();
        const poll = advance(5000);
        await received;
        const stopped = manager[action]();
        release();
        await Promise.all([poll, stopped]);
        assert.equal(existsSync(file), false);
        assert.equal(cloudCalls("disconnect").length, before + 1);
        assert.equal(cloudCalls("disconnect").at(-1).authorization, "Bearer " + device);
      } finally {
        release();
        heldToken = undefined;
        await manager.close();
      }
    }
  });

  await check("the adopted identity neutralises markup and attribute metacharacters", async () => {
    const { manager, config } = accountCase("identity");
    try {
      issuedAccount = { name: "A <B> \"C\" & 'D'", email: "a&b@example.test" };
      tokenPoll = "approved";
      await manager.start();
      await advance(5000);
      const saved = JSON.parse(readFileSync(join(config.dataDir, "identity.json"), "utf8"));
      assert.doesNotMatch(saved.name + saved.email, /[<>"'&]/);
      assert.equal(saved.name, "A ‹B› ″C″ ＆ ’D’");
      assert.equal(saved.email, "a＆b@example.test");
    } finally {
      issuedAccount = account;
      await manager.close();
    }
  });

  await check("updates bridge reports the available version and directs installation to the CLI", async () => {
    assert.equal((await bridgeRequest("updates/status")).data.version, "0.3.7");
    assert.equal((await bridgeRequest("updates/check")).data.available, "0.4.0");
    assert.equal((await bridgeRequest("app/version")).data.update.available, "0.4.0");
    assert.equal(updateChecks, 1);
    for (const action of ["download", "install"]) {
      const answer = await bridgeRequest("updates/" + action);
      assert.equal(answer.ok, false);
      assert.equal(answer.command, "sudo beezilla update --apply");
      assert.match(answer.error, /Run sudo beezilla update --apply on the server/);
    }
    const scheduled = [];
    const stopUpdates = watchUpdates(updates, { random: () => 0.25, timer: (fn, ms) => {
      scheduled.push({ fn, ms });
      return { unref() {} };
    } });
    assert.equal(scheduled[0].ms, 300_000);
    await scheduled[0].fn();
    assert.equal(updateChecks, 2);
    assert.equal(scheduled[1].ms, 23.5 * 3_600_000);
    stopUpdates();
    await scheduled[1].fn();
    assert.equal(updateChecks, 2);
  });
} finally {
  minter?.close();
  await relay?.close();
  await Promise.all(servers.map((server) => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    return closed;
  }));
  rmSync(scratch, { recursive: true, force: true });
}
if (failures) process.exitCode = 1;
