#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { createHash, scryptSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createOwnerStore } from "../linux/gateway/owner.mjs";
import { createKeyFile, loadCipher } from "../linux/gateway/cipher.mjs";
import { loginPage, messagePage, safeNext, setupPage } from "../linux/gateway/pages.mjs";
import { loadInference, saveInference } from "./lib/inference.mjs";

const cache = fileURLToPath(new URL("../linux/.cache/", import.meta.url));
mkdirSync(cache, { recursive: true });
const root = mkdtempSync(join(cache, "test-owner-"));
const stateDir = join(root, "gateway");
const path = (name) => join(stateDir, name);
const read = (name) => readFileSync(path(name), "utf8");
const mode = (file) => statSync(file).mode & 0o777;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const minute = 60_000;
const day = 24 * 60 * minute;
const start = Date.UTC(2026, 0, 1);
const ip = "192.0.2.12";
const password = "purple bees build tall hives";
const nextPassword = "morning fog lifts over the river";
const resetPassword = "the orchard smells of rain in spring";
const logs = [];
let at = start;
const makeStore = () => createOwnerStore({ stateDir, now: () => at, log: (line) => logs.push(line) });
const store = makeStore();

let failures = 0;
async function check(name, run) {
  try {
    await run();
    console.log("PASS  " + name);
  } catch (err) {
    failures++;
    console.log("FAIL  " + name + " — " + err.message);
  }
}

try {
  let setup;
  let firstSession;
  await check("setup code format, normalization, and hashed storage", () => {
    assert.equal(store.hasOwner(), false);
    setup = store.ensureSetupCode();
    assert.match(setup.code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/);
    assert.equal(setup.expiresAt, start + day);
    assert.deepEqual(makeStore().ensureSetupCode(), setup);
    assert.equal(read("setup-code.txt"), setup.code + "\n");
    const normalized = setup.code.replace("-", "");
    assert.deepEqual(JSON.parse(read("setup-code")), { expiresAt: setup.expiresAt, hash: sha256(normalized) });
    assert.equal(store.checkSetupCode("  " + setup.code.toLowerCase().replace("-", " \t- ")).ok, true);
    const wrong = (setup.code.startsWith("A") ? "B" : "A") + setup.code.slice(1);
    assert.equal(store.checkSetupCode(wrong).ok, false);
    assert.equal(mode(path("setup-code")), 0o600);
    assert.equal(mode(path("setup-code.txt")), 0o600);
  });

  await check("setup code explains excluded characters", () => {
    for (const character of "O0I1L") {
      const result = store.checkSetupCode(character + setup.code.slice(1));
      assert.equal(result.ok, false);
      assert.match(result.reason, new RegExp(character + " is never in a setup code"));
    }
  });

  await check("setup code expires at 24 hours and is replaced", () => {
    at = setup.expiresAt - 1;
    assert.equal(store.checkSetupCode(setup.code).ok, true);
    at++;
    assert.equal(store.checkSetupCode(setup.code).code, "code_expired");
    const oldCode = setup.code;
    setup = store.ensureSetupCode();
    assert.equal(setup.expiresAt, at + day);
    assert.equal(store.checkSetupCode(oldCode).ok, false);
    assert.equal(store.checkSetupCode(setup.code).ok, true);
  });

  await check("missing or corrupt setup files can be reissued", () => {
    rmSync(path("setup-code.txt"));
    setup = store.ensureSetupCode();
    assert.equal(read("setup-code.txt").trim(), setup.code);
    writeFileSync(path("setup-code"), "{");
    setup = store.ensureSetupCode();
    assert.equal(store.checkSetupCode(setup.code).ok, true);
    assert.ok(logs.some((line) => line.includes("could not read setup-code.")));
  });

  await check("password rules reject short, common, repeated, and overlong passwords", async () => {
    for (const [candidate, reason] of [
      ["too short", /at least 15/],
      ["Correct Horse Battery Staple", /commonly used/],
      ["QWERTYUIOP ASDFGH", /commonly used/],
      ["aaaaaaaaaaaaaaa", /repeat/],
      ["abcABC abcabcabc", /repeat/],
      [" ".repeat(15), /repeat/],
      ["🌻".repeat(257), /at most 256/],
    ]) {
      await assert.rejects(store.completeSetup({ code: setup.code, password: candidate }), { code: "invalid_password", message: reason });
    }
    assert.equal(store.hasOwner(), false);
    assert.equal(store.checkSetupCode(setup.code).ok, true);
  });

  await check("one setup wins, creates the owner and a session, and consumes the code", async () => {
    const results = await Promise.allSettled([
      store.completeSetup({ code: setup.code, password, ip, userAgent: "BeeZilla test" }),
      makeStore().completeSetup({ code: setup.code, password, ip, userAgent: "BeeZilla test" }),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    firstSession = results.find((result) => result.status === "fulfilled").value;
    assert.equal(results.find((result) => result.status === "rejected").reason.code, "owner_exists");
    assert.equal(makeStore().hasOwner(), true);
    assert.ok(store.verifySession(firstSession.id));
    assert.equal(existsSync(path("setup-code")), false);
    assert.equal(existsSync(path("setup-code.txt")), false);
    assert.throws(() => store.ensureSetupCode(), { code: "owner_exists" });
    assert.throws(() => store.checkSetupCode(setup.code), { code: "owner_exists" });
    await assert.rejects(store.completeSetup({ code: setup.code, password }), { code: "owner_exists" });
  });

  await check("scrypt profile is stored and only the correct password verifies", async () => {
    const ownerJson = read("owner.json");
    const { passwordHash } = JSON.parse(ownerJson);
    const [algorithm, logN, r, p, salt, hash] = passwordHash.split("$");
    assert.deepEqual([algorithm, logN, r, p], ["scrypt", "15", "8", "3"]);
    assert.equal(Buffer.from(salt, "base64").length, 32);
    assert.equal(Buffer.from(hash, "base64").length, 64);
    assert.ok(!ownerJson.includes(password));
    assert.equal(await store.verifyPassword(password), true);
    assert.equal(await store.verifyPassword(password.toUpperCase()), false);
    assert.equal(await store.signIn({ password: "the wrong password", ip }), null);
    const login = await store.signIn({ password, ip });
    assert.ok(store.verifySession(login.id));
    store.endSession(login.id);
  });

  await check("verification reads the scrypt parameters from the stored hash", async () => {
    const otherDir = join(root, "different-profile");
    const other = createOwnerStore({ stateDir: otherDir });
    const salt = Buffer.alloc(32, 12);
    const hash = scryptSync(password, salt, 64, { N: 2 ** 14, r: 8, p: 2 });
    const passwordHash = ["scrypt", 14, 8, 2, salt.toString("base64"), hash.toString("base64")].join("$");
    writeFileSync(join(otherDir, "owner.json"), JSON.stringify({ passwordHash }), { mode: 0o600 });
    assert.equal(await other.verifyPassword(password), true);
  });

  await check("native scrypt requests peak at two across owner store instances", async () => {
    const running = new Set();
    let peak = 0;
    let started = 0;
    // Observe actual native work rather than the number of caller promises.
    const hook = createHook({
      init(id, type) {
        if (type !== "SCRYPTREQUEST") return;
        started++;
        running.add(id);
        peak = Math.max(peak, running.size);
      },
      before(id) { running.delete(id); },
    }).enable();
    try {
      const another = makeStore();
      const calls = Array.from({ length: 5 }, (_, index) => (index % 2 ? another : store).verifyPassword(password));
      assert.deepEqual(await Promise.all(calls), Array(5).fill(true));
      assert.equal(started, 5);
      assert.equal(peak, 2);
    } finally {
      hook.disable();
    }
  });

  await check("sessions persist only hashed ids and touch at most once per minute", () => {
    const createdAt = at;
    const session = store.createSession({ ip, userAgent: "Test browser" });
    assert.match(session.id, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(session.id, "base64url").length, 32);
    assert.equal(session.expiresAt, createdAt + 30 * day);
    const onDisk = read("sessions.json");
    assert.ok(!onDisk.includes(session.id) && !onDisk.includes(firstSession.id));
    assert.ok(onDisk.includes(sha256(session.id)));
    assert.deepEqual(makeStore().verifySession(session.id), {
      createdAt, lastSeenAt: createdAt, expiresAt: session.expiresAt, ip, ua: "Test browser",
    });
    assert.equal(store.verifySession("unknown"), null);
    assert.ok(store.listSessions().every((item) => !("id" in item) && !("hash" in item)));
    at += minute - 1;
    assert.equal(store.verifySession(session.id).lastSeenAt, createdAt);
    assert.equal(read("sessions.json"), onDisk);
    at++;
    assert.equal(store.verifySession(session.id).lastSeenAt, at);
    assert.notEqual(read("sessions.json"), onDisk);
  });

  await check("sessions expire at fourteen idle days and thirty absolute days", () => {
    const idle = store.createSession({ ip });
    at += 14 * day;
    assert.equal(store.verifySession(idle.id), null);
    const active = store.createSession({ ip });
    for (const elapsed of [10, 20, 29]) {
      at = active.expiresAt - (30 - elapsed) * day;
      assert.equal(store.verifySession(active.id).lastSeenAt, at);
    }
    at = active.expiresAt;
    assert.equal(store.verifySession(active.id), null);
    assert.deepEqual(store.listSessions(), []);
  });

  await check("one session or all sessions can be ended", () => {
    const one = store.createSession({ ip });
    const two = store.createSession({ ip });
    store.endSession(one.id);
    assert.equal(store.verifySession(one.id), null);
    assert.ok(store.verifySession(two.id));
    store.endAllSessions();
    assert.equal(store.verifySession(two.id), null);
    assert.deepEqual(store.listSessions(), []);
  });

  await check("password change requires the current password and revokes every session", async () => {
    const { id } = store.createSession({ ip });
    await assert.rejects(store.changePassword({ current: nextPassword, next: resetPassword }), { code: "invalid_password" });
    assert.ok(store.verifySession(id));
    await store.changePassword({ current: password, next: nextPassword });
    assert.equal(store.verifySession(id), null);
    assert.equal(await store.verifyPassword(password), false);
    assert.equal(await store.verifyPassword(nextPassword), true);
  });

  await check("password reset from a separate process invalidates existing sessions", async () => {
    const { id } = store.createSession({ ip });
    const moduleUrl = new URL("../linux/gateway/owner.mjs", import.meta.url).href;
    // The package CLI will use the same store in a different process. Pass the
    // test password over stdin so this fixture models that path without argv.
    execFileSync(process.execPath, ["--input-type=module", "--eval", `
      import { readFileSync } from "node:fs";
      import { createOwnerStore } from ${JSON.stringify(moduleUrl)};
      const [stateDir, time] = process.argv.slice(1);
      const store = createOwnerStore({ stateDir, now: () => Number(time) });
      await store.resetPassword(readFileSync(0, "utf8"));
    `, "--", stateDir, String(at)], { input: resetPassword, timeout: 15_000 });
    assert.equal(store.verifySession(id), null);
    assert.deepEqual(store.listSessions(), []);
    assert.equal(await store.verifyPassword(resetPassword), true);
  });

  await check("per-IP throttle doubles, clears on success, and ages out", () => {
    const { throttle } = makeStore();
    const allowed = { allowed: true, retryAfterMs: 0 };
    throttle.record(ip, false);
    throttle.record(ip, false);
    assert.deepEqual(throttle.check(ip), allowed);
    for (const delay of [1000, 2000, 4000, 8000]) {
      throttle.record(ip, false);
      assert.deepEqual(throttle.check(ip), { allowed: false, retryAfterMs: delay });
      at += delay - 1;
      assert.equal(throttle.check(ip).retryAfterMs, 1);
      at++;
      assert.deepEqual(throttle.check(ip), allowed);
    }
    throttle.record(ip, false);
    assert.equal(throttle.check(ip).retryAfterMs, 16_000);
    throttle.record(ip, true);
    assert.deepEqual(throttle.check(ip), allowed);
    for (let count = 0; count < 3; count++) throttle.record(ip, false);
    at += 15 * minute;
    assert.deepEqual(throttle.check(ip), allowed);
  });

  await check("throttle caps backoff and blocks all IPs for thirty recent failures", () => {
    const { throttle } = makeStore();
    for (let count = 0; count < 13; count++) throttle.record(ip, false);
    assert.equal(throttle.check(ip).retryAfterMs, 15 * minute);

    const global = makeStore().throttle;
    for (let count = 1; count < 30; count++) global.record("192.0.2." + count, false);
    assert.equal(global.check("192.0.2.250").allowed, true);
    global.record("192.0.2.30", false);
    global.record(ip, true);
    assert.deepEqual(global.check("192.0.2.250"), { allowed: false, retryAfterMs: minute });
    assert.equal(makeStore().throttle.check(ip).allowed, true);
    at += minute;
    assert.deepEqual(global.check("192.0.2.250"), { allowed: true, retryAfterMs: 0 });
  });

  await check("audit lines include the fail2ban summary and exclude secrets", () => {
    const apiKey = "sk-fictional-interface-test";
    store.audit("sign-in-failed", {
      ip, ok: false, password, code: setup.code, sessionId: firstSession.id, key: apiKey,
      message: apiKey, userAgent: password,
    });
    const file = read("audit.log");
    const entries = file.trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(entries.at(-1), { ts: new Date(at).toISOString(), event: "sign-in-failed", ip, ok: false });
    assert.ok(entries.some((entry) => entry.event === "password-reset"));
    assert.ok(logs.includes("beezilla-gateway: sign-in failed for " + ip));
    for (const secret of [password, nextPassword, resetPassword, setup.code, firstSession.id, apiKey]) {
      assert.ok(!file.includes(secret) && !logs.join("\n").includes(secret));
    }
  });

  await check("state directory is 0700 and all remaining state files are 0600", () => {
    assert.equal(mode(stateDir), 0o700);
    assert.deepEqual(readdirSync(stateDir).sort(), ["audit.log", "owner.json", "sessions.json"]);
    for (const file of readdirSync(stateDir)) assert.equal(mode(path(file)), 0o600, file);
  });

  await check("audit rejects a symbolic link without modifying its target", () => {
    const elsewhere = join(root, "unrelated");
    writeFileSync(elsewhere, "keep these bytes", { mode: 0o644 });
    const originalMode = mode(elsewhere);
    const anotherDir = join(root, "linked-audit");
    const another = createOwnerStore({ stateDir: anotherDir, log: (line) => logs.push(line) });
    symlinkSync(elsewhere, join(anotherDir, "audit.log"));
    another.audit("sign-in-failed", { ip });
    assert.equal(readFileSync(elsewhere, "utf8"), "keep these bytes");
    assert.equal(mode(elsewhere), originalMode);
    assert.ok(logs.at(-1).includes("could not append to audit.log"));
  });

  await check("corrupt session JSON is treated as missing and logged", () => {
    const { id } = store.createSession({ ip });
    for (const contents of ["{", "null", '{"ownerVersion":"bad","sessions":[]}']) {
      writeFileSync(path("sessions.json"), contents);
      assert.equal(store.verifySession(id), null);
      assert.deepEqual(store.listSessions(), []);
    }
    assert.ok(logs.some((line) => line.includes("could not read sessions.json.")));
    assert.ok(store.verifySession(store.createSession({ ip }).id));
  });

  await check("corrupt owner gives the admin command and CLI reset recovers it", async () => {
    const { id } = store.createSession({ ip });
    writeFileSync(path("owner.json"), '{"passwordHash":"');
    assert.throws(() => store.hasOwner(), { code: "owner_unreadable", message: /Run sudo beezilla password/ });
    assert.throws(() => store.ensureSetupCode(), { code: "owner_unreadable" });
    await makeStore().resetPassword(password);
    assert.equal(store.hasOwner(), true);
    assert.equal(store.verifySession(id), null);
    assert.equal(await store.verifyPassword(password), true);
  });

  const keyFile = join(root, "secret.key");
  await check("key file has 32 random bytes in hex, mode 0640, and cannot be overwritten", () => {
    const previous = process.umask(0o077);
    try {
      createKeyFile(keyFile);
    } finally {
      process.umask(previous);
    }
    const bytes = readFileSync(keyFile, "utf8");
    assert.match(bytes, /^[0-9a-f]{64}\n$/);
    assert.equal(mode(keyFile), 0o640);
    assert.throws(() => createKeyFile(keyFile), { code: "EEXIST" });
    assert.equal(readFileSync(keyFile, "utf8"), bytes);
    assert.ok(readdirSync(root).every((name) => !name.endsWith(".tmp")));
  });

  await check("cipher round-trips through the inference store with random IVs and rejects wrong keys", () => {
    const cipher = loadCipher({ keyFile });
    assert.equal(cipher.encrypted, true);
    const value = "inference-key-🐝";
    const encrypted = cipher.encrypt(value);
    assert.ok(Buffer.isBuffer(encrypted));
    assert.notDeepEqual(encrypted.subarray(1, 13), cipher.encrypt(value).subarray(1, 13));
    assert.equal(cipher.decrypt(encrypted), value);
    assert.equal(cipher.decrypt(encrypted.toString("base64")), value);
    assert.equal(cipher.decrypt(cipher.encrypt("")), "");
    const wrongKey = join(root, "wrong.key");
    createKeyFile(wrongKey);
    assert.throws(() => loadCipher({ keyFile: wrongKey }).decrypt(encrypted), /Restore the original secret key file/);
    encrypted[encrypted.length - 1] ^= 1;
    assert.throws(() => cipher.decrypt(encrypted), /could not decrypt/);
    assert.equal(saveInference(root, { provider: "byok", key: value }, cipher).encrypted, true);
    assert.ok(!readFileSync(join(root, "inference.json"), "utf8").includes(value));
    assert.equal(loadInference(root, cipher).key, value);
  });

  await check("missing and invalid key files fall back to 0600 plaintext without cipher methods", () => {
    const badKey = join(root, "bad.key");
    writeFileSync(badKey, "not hex", { mode: 0o600 });
    // A directory is an unreadable key file even when this script runs as root.
    const directoryKey = join(root, "directory.key");
    mkdirSync(directoryKey);
    for (const file of [join(root, "missing.key"), badKey, directoryKey]) {
      const warnings = [];
      const cipher = loadCipher({ keyFile: file, log: (line) => warnings.push(line) });
      assert.deepEqual(cipher, { encrypted: false });
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /store new keys unencrypted.*Restore a readable/);
      saveInference(root, { provider: "byok", key: "plain-key" }, cipher);
      assert.equal(mode(join(root, "inference.json")), 0o600);
      assert.equal(loadInference(root, cipher).key, "plain-key");
    }
  });

  await check("redirects only accept same-site paths", () => {
    for (const invalid of ["//evil.com", "https://evil.com", "/\\evil", "javascript:", "/\t/evil", "/a/..//evil"]) {
      assert.equal(safeNext(invalid), "/buzzy/talk", invalid);
    }
    assert.equal(safeNext("/buzzy/talk?x=1"), "/buzzy/talk?x=1");
  });

  await check("public pages escape supplied text and render accessible form controls", () => {
    const payload = '<script>alert("x")</script>';
    const setupHtml = setupPage({ error: payload, codeHint: payload, fingerprint: payload });
    const loginHtml = loginPage({ error: payload, next: '/buzzy/talk?x="&y=<', retryAfterSec: 3 });
    const messageHtml = messagePage({ title: payload, body: payload, status: 404 });
    for (const markup of [setupHtml, loginHtml, messageHtml]) {
      assert.ok(!markup.includes("<script>"));
      assert.ok(markup.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
      assert.ok(markup.includes('src="/_bz/static/bee.png"'));
      assert.equal(markup.match(/<style>/g).length, 1);
    }
    for (const [markup, action, autocomplete] of [
      [setupHtml, "setup", "new-password"],
      [loginHtml, "login", "current-password"],
    ]) {
      assert.ok(markup.includes('method="post" action="/_bz/' + action + '"'));
      assert.ok(markup.includes('autocomplete="' + autocomplete + '"'));
      assert.ok(markup.includes('name="username" value="owner" autocomplete="username"'));
      assert.ok(markup.includes('for="password"'));
      assert.ok(markup.includes('aria-live="assertive"'));
    }
    assert.ok(setupHtml.includes("<code>sudo beezilla setup</code>"));
    assert.ok(loginHtml.includes('value="/buzzy/talk?x=&quot;&amp;y=&lt;"'));
    assert.ok(loginHtml.includes("Try again in 3 seconds."));
    assert.ok(loginPage({ next: "//evil.com" }).includes('value="/buzzy/talk"'));
    assert.ok(messagePage({ status: 404 }).includes("Page not found"));
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}
if (failures) process.exitCode = 1;
