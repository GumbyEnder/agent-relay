// node --test scripts/test-desktop-runtime-credentials.mjs
// Actual Settings handlers, supervisor and launcher environment assembly.
// No Electron, real accounts, sockets, child processes or providers.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createSettingsHandlers } from "../desktop/settings.mjs";
import { RuntimeSupervisor } from "../desktop/supervisor.mjs";
import { isExpired, resolveInference } from "./lib/inference.mjs";
import { loadManagedSearch, resolveSearch } from "./lib/search-keys.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const launcher = readFileSync(new URL("./beezilla-local.mjs", import.meta.url), "utf8");
const handoff = launcher.slice(launcher.indexOf("const inference = resolveInference(dir)"), launcher.indexOf("const launcherParent ="));
assert.ok(handoff.includes("const child = spawn("));
const fields = [
  "BZ_CHAT_KEY", "BZ_CHAT_BASE_URL", "BZ_CHAT_MODEL", "BZ_MANAGED_EXPIRED", "BZ_MUSIC_VIA_GATEWAY",
  "BZ_ELEVEN_KEY", "BZ_BRAVE_KEY", "BZ_SEARCH_TOKEN", "BZ_SEARCH_GATEWAY_URL", "BZ_SEARCH_EXPIRED",
];
const pick = env => Object.fromEntries(fields.filter(k => env[k] !== undefined).map(k => [k, env[k]]));
function replace(env) {
  for (const k of fields) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
}

function fixture(t, supplied = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bz-runtime-fixture-"));
  const previous = pick(process.env);
  const originalSpawn = childProcess.spawn;
  t.after(() => {
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
    replace(previous);
    rmSync(dir, { recursive: true, force: true });
  });
  replace(supplied);
  let handlers, child;
  const supervisor = new RuntimeSupervisor({ root, dataDir: dir, runtimeEnv: () => handlers.runtimeEnv() });
  supervisor.isHealthy = async () => true;
  supervisor.stop = async () => { supervisor.runtime = null; };
  supervisor.readRuntimeFile = () => ({ host: "127.0.0.1", port: 1 });
  supervisor.probe = async () => ({ ok: true });
  const cipher = { encrypt: text => Buffer.from("fake:" + text), decrypt: buf => buf.toString().slice(5) };
  handlers = createSettingsHandlers({ dataDir: () => dir, supervisor, cipher });
  childProcess.spawn = (_exe, _args, opts) => {
    // Give the launcher only the fixture values it would inherit. Its resolvers
    // read process.env, so restore the parent immediately after this sync call.
    const parent = pick(process.env), inherited = pick(opts.env);
    replace(inherited);
    try {
      child = runInNewContext(handoff + "\nchild", {
        process: { env: inherited, execPath: "unused", pid: 1 }, dir, HOST: "127.0.0.1", port: 1,
        ROOT: root, entry: "unused", join, resolveInference, isExpired, resolveSearch, loadManagedSearch,
        randomBytes: () => Buffer.alloc(32), console: { log() {}, warn() {} },
        spawn: (_cmd, _args, { env }) => pick(env),
      });
    } finally { replace(parent); }
    return { on() {} };
  };
  syncBuiltinESMExports();
  return {
    handlers, latest: () => {
      assert.ok(child, "the bridge must hand settings through to the runtime");
      assert.ok(JSON.stringify(pick(process.env)) === JSON.stringify(pick(supplied)), "the parent environment changed");
      return child;
    },
  };
}

const base = "http://127.0.0.1:1/v1";
const gateway = "http://127.0.0.1:1/search";
const own = { provider: "byok", key: "inference-fixture-one", baseUrl: base, model: "fixture-model" };

test("replacing a key can clear both optional fields without quitting", async t => {
  const { handlers, latest } = fixture(t);
  await handlers.saveInference(own);
  assert.ok(latest().BZ_CHAT_BASE_URL === base && latest().BZ_CHAT_MODEL === own.model);
  const result = await handlers.saveInference({ provider: "byok", key: "inference-fixture-two", model: "", baseUrl: "" });
  const env = latest();
  assert.ok(env.BZ_CHAT_KEY === "inference-fixture-two" && !env.BZ_CHAT_MODEL && !env.BZ_CHAT_BASE_URL);
  assert.ok(!result.status.inference.model && !result.status.inference.baseUrl);
  assert.ok(!JSON.stringify(result).includes("inference-fixture-two"));
});

test("Music replacement and removal take effect without clearing other credentials", async t => {
  const { handlers, latest } = fixture(t);
  await handlers.saveInference(own);
  await handlers.saveSearch({ key: "search-fixture" });
  await handlers.saveMusic({ key: "sk_music_fixture_one" });
  assert.ok(latest().BZ_ELEVEN_KEY === "sk_music_fixture_one");
  await handlers.saveMusic({ key: "sk_music_fixture_two" });
  assert.ok(latest().BZ_ELEVEN_KEY === "sk_music_fixture_two");
  const removed = await handlers.clear("music");
  assert.ok(!latest().BZ_ELEVEN_KEY && !removed.status.music);
  assert.ok(latest().BZ_CHAT_KEY === own.key && latest().BZ_BRAVE_KEY === "search-fixture");
});

test("encrypted managed Search reaches the gateway; the user's Brave key wins when both are present", async t => {
  const { handlers, latest } = fixture(t);
  const managed = { gateway, token: "managed-search-fixture" };
  await handlers.saveManagedSearch(managed);
  const first = latest();
  assert.ok(first.BZ_SEARCH_TOKEN === managed.token && first.BZ_SEARCH_GATEWAY_URL === gateway && !first.BZ_BRAVE_KEY);
  assert.ok(!JSON.stringify(handlers.status()).includes(managed.token));
  await handlers.saveSearch({ key: "search-fixture" });
  await handlers.saveManagedSearch(managed);
  const ownKey = latest();
  assert.ok(ownKey.BZ_BRAVE_KEY === "search-fixture" && !ownKey.BZ_SEARCH_TOKEN && !ownKey.BZ_SEARCH_GATEWAY_URL);
  await handlers.clear("search");
  assert.ok(!latest().BZ_BRAVE_KEY && !latest().BZ_SEARCH_TOKEN && !latest().BZ_SEARCH_EXPIRED);
});

test("expired account credentials are never handed off; renewal and sign-out leave Music intact", async t => {
  const { handlers, latest } = fixture(t);
  const expiresAt = "2000-01-01T00:00:00Z";
  const account = { provider: "beezilla", key: "managed-fixture", baseUrl: base };
  const search = { gateway, token: "managed-search-fixture" };
  await handlers.saveMusic({ key: "sk_music_fixture" });
  await handlers.saveInference({ ...account, expiresAt });
  await handlers.saveManagedSearch({ ...search, expiresAt });
  const expired = latest();
  assert.ok(expired.BZ_MANAGED_EXPIRED === "1" && expired.BZ_SEARCH_EXPIRED === "1");
  assert.ok(!expired.BZ_CHAT_KEY && !expired.BZ_SEARCH_TOKEN && !expired.BZ_MUSIC_VIA_GATEWAY);
  await handlers.saveInference(account);
  await handlers.saveManagedSearch(search);
  const active = latest();
  assert.ok(active.BZ_CHAT_KEY === account.key && active.BZ_MUSIC_VIA_GATEWAY === base && active.BZ_SEARCH_TOKEN === search.token);
  assert.ok(!active.BZ_MANAGED_EXPIRED && !active.BZ_SEARCH_EXPIRED);
  await handlers.signOut();
  const out = latest();
  assert.ok(!out.BZ_CHAT_KEY && !out.BZ_SEARCH_TOKEN && !out.BZ_MUSIC_VIA_GATEWAY && out.BZ_ELEVEN_KEY === "sk_music_fixture");
});

test("explicit external credentials survive replacements and removals without adopting a stored endpoint", async t => {
  const supplied = { BZ_CHAT_KEY: "external-chat", BZ_ELEVEN_KEY: "external-music", BZ_BRAVE_KEY: "external-search" };
  const { handlers, latest } = fixture(t, supplied);
  await handlers.saveInference(own);
  await handlers.saveSearch({ key: "stored-search" });
  await handlers.saveMusic({ key: "sk_stored_music" });
  assert.ok(!latest().BZ_CHAT_BASE_URL && !latest().BZ_CHAT_MODEL);
  assert.ok(fields.every(k => latest()[k] === supplied[k]));
  await handlers.signOut();
  await handlers.clear("music");
  assert.ok(fields.every(k => latest()[k] === supplied[k]));
});

test("an explicit gateway pair and inference configuration are not replaced by stored alternatives", async t => {
  const supplied = { BZ_CHAT_KEY: "external-chat", BZ_CHAT_BASE_URL: base + "/custom", BZ_CHAT_MODEL: "custom",
    BZ_SEARCH_GATEWAY_URL: gateway + "/custom", BZ_SEARCH_TOKEN: "external-search" };
  const { handlers, latest } = fixture(t, supplied);
  await handlers.saveInference(own);
  await handlers.saveManagedSearch({ gateway, token: "stored-token" });
  assert.ok(fields.every(k => latest()[k] === supplied[k]));
});

test("a stored account token uses its own gateway, not an unrelated override", async t => {
  const { handlers, latest } = fixture(t, { BZ_CHAT_BASE_URL: base + "/other", BZ_MUSIC_VIA_GATEWAY: base + "/other" });
  await handlers.saveInference({ provider: "beezilla", key: "managed-fixture", baseUrl: base });
  assert.ok(latest().BZ_CHAT_BASE_URL === base && latest().BZ_MUSIC_VIA_GATEWAY === base);
  await handlers.saveInference(own);
  assert.ok(!latest().BZ_MUSIC_VIA_GATEWAY);
});
