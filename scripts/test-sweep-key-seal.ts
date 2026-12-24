// npx tsx scripts/test-sweep-key-seal.ts
// A key is saved only when there is a real secret to lock it with: never one that is printed in
// this repo. The app on a computer makes its own. And every key saved before keeps opening.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Sql } from "../src/lib/db";
import { checkLink, startLink } from "../src/lib/buzzy/cloudSyncLocal";
import { NoSealSecret, canSeal, openSecret, saveKey, sealSecret } from "../src/lib/buzzy/userKeys";

// One of the processes the "two at once" test starts: lock a word at the given moment, say it.
if (process.argv[2] === "seal-at") {
  while (Date.now() < Number(process.argv[3])) { /* all of them at the same moment */ }
  process.stdout.write(sealSecret("from-a-process"));
  process.exit(0);
}

const VARS = ["BZ_KEY_SEAL_SECRET", "BETTER_AUTH_SECRET", "AUTH_SECRET", "BZ_SEAL_KEY", "BZ_RUNTIME", "BZ_DATA_DIR"] as const;
/** Run with exactly these settings and none of the machine's own. */
async function having<T>(env: Partial<Record<(typeof VARS)[number], string>>, fn: () => T | Promise<T>): Promise<T> {
  const before = VARS.map((v) => process.env[v]);
  for (const v of VARS) { if (env[v] === undefined) delete process.env[v]; else process.env[v] = env[v]; }
  try { return await fn(); }
  finally { VARS.forEach((v, i) => { if (before[i] === undefined) delete process.env[v]; else process.env[v] = before[i]; }); }
}
const folder = () => mkdtempSync(join(tmpdir(), "bz-key-seal-"));
const inApp = (dir: string) => ({ BZ_RUNTIME: "local", BZ_DATA_DIR: dir });

/** The seal exactly as it was made before there was a file or a list of printed values. */
function sealedBefore(secret: string, raw = "beezilla-dev-key-seal-not-for-prod"): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update("bz-user-ai-key:" + raw, "utf8").digest(), iv);
  const ct = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

/** Saving a key against a stand-in database: what was answered, and what was stored. */
async function save() {
  process.env.BZ_ALLOW_LOCAL_AI_KEY_URL = "1"; // no name lookup for the address
  const stored: string[] = [];
  const sql = (async (parts: TemplateStringsArray, ...values: unknown[]) => {
    if (parts.join("?").includes("INSERT INTO buzzy_user_ai_keys")) stored.push(String(values[3]));
    return [];
  }) as unknown as Sql;
  const r = await saveKey(sql, "u1", { provider: "openrouter", apiKey: "sk-their-own-key-1234" });
  return { r, stored };
}
async function refused() {
  const { r, stored } = await save();
  assert.deepEqual([r.ok, !r.ok && r.code, stored.length], [false, "no_seal_secret", 0]);
  assert.equal(canSeal(), false);
  assert.throws(() => sealSecret("x"), NoSealSecret);
  return r.ok ? "" : r.error;
}

test("with no secret, a key is refused before anything is stored, and the answer names the setting", async () => {
  await having({}, async () => { assert.match(await refused(), /BZ_KEY_SEAL_SECRET/); });
  await having({ BZ_KEY_SEAL_SECRET: "  ", BETTER_AUTH_SECRET: "" }, refused);
});

test("a secret printed in this repo is no secret", async () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL("../" + p, import.meta.url)), "utf8");
  const printed = [
    "beezilla-dev-key-seal-not-for-prod",
    /^\s*BETTER_AUTH_SECRET: (\S+)$/m.exec(read("docker-compose.yml"))![1]!,
    ...[...read(".env.example").matchAll(/^# (?:BETTER_)?AUTH_SECRET=(\S+)$/gm)].map((m) => m[1]!),
    // startup.sh's own, on a machine without openssl.
    /BETTER_AUTH_SECRET="(\S+)\$\(openssl/.exec(read("startup.sh"))![1]! + /\|\| echo (\w+)\)/.exec(read("startup.sh"))![1]!,
  ];
  assert.equal(printed.length, 5);
  for (const value of printed) {
    for (const name of ["BZ_KEY_SEAL_SECRET", "BETTER_AUTH_SECRET", "AUTH_SECRET"]) await having({ [name]: value }, refused);
    // The next setting still counts when the first is a printed one.
    await having({ BETTER_AUTH_SECRET: value, AUTH_SECRET: "a-real-secret" }, async () => assert.equal((await save()).r.ok, true));
    // And what was locked with it before still opens, with or without a new secret.
    const old = sealedBefore("sk-old", value);
    for (const env of [{}, { BETTER_AUTH_SECRET: value }, { BZ_KEY_SEAL_SECRET: "a-real-secret" }, inApp(folder())]) {
      await having(env, () => assert.equal(openSecret(old), "sk-old"));
    }
  }
});

test("with a real secret a key is saved, opens again, and is not locked with the printed one", async () => {
  for (const name of ["BZ_KEY_SEAL_SECRET", "BETTER_AUTH_SECRET", "AUTH_SECRET"]) {
    const stored = await having({ [name]: "a-real-secret" }, async () => {
      const got = await save();
      assert.equal(got.r.ok, true);
      assert.equal(openSecret(got.stored[0]), "sk-their-own-key-1234");
      return got.stored[0]!;
    });
    await having({}, () => assert.equal(openSecret(stored), null));
    await having({ [name]: "another-secret" }, () => assert.equal(openSecret(stored), null));
  }
});

test("a key locked with the website's secret, as it always was, opens, also once a separate one is set", async () => {
  const old = sealedBefore("sk-old", "the-website-secret");
  await having({ BETTER_AUTH_SECRET: "the-website-secret" }, () => assert.equal(openSecret(old), "sk-old"));
  await having({ BETTER_AUTH_SECRET: "the-website-secret", BZ_KEY_SEAL_SECRET: "a-new-one" }, () => assert.equal(openSecret(old), "sk-old"));
});

test("the app on a computer makes its own secret, once, readable by its owner only", async () => {
  const dir = folder();
  const old = sealedBefore("sk-old");
  await having(inApp(dir), async () => {
    assert.equal(openSecret(old), "sk-old");
    assert.deepEqual(readdirSync(dir), [], "opening makes nothing");
    const first = (await save()).stored[0]!;
    const made = readFileSync(join(dir, "key-seal"), "utf8");
    const second = sealSecret("again");
    assert.deepEqual(readdirSync(dir), ["key-seal"]);
    assert.equal(readFileSync(join(dir, "key-seal"), "utf8"), made, "the same secret from then on");
    if (process.platform !== "win32") assert.equal(statSync(join(dir, "key-seal")).mode & 0o777, 0o600);
    assert.deepEqual([openSecret(first), openSecret(second), openSecret(old)], ["sk-their-own-key-1234", "again", "sk-old"]);
    // A copied database opens nowhere else.
    await having(inApp(folder()), () => assert.equal(openSecret(first), null));
    await having({}, () => assert.equal(openSecret(first), null));
    // A shell that happens to carry a web secret does not lock the person out of their own key.
    await having({ ...inApp(dir), BETTER_AUTH_SECRET: "from-the-shell" }, () => assert.equal(openSecret(first), "sk-their-own-key-1234"));
  });
});

test("in the app on a computer a key is locked with the app's own file, not with a secret the shell passed on", async () => {
  for (const name of ["BZ_KEY_SEAL_SECRET", "BETTER_AUTH_SECRET", "AUTH_SECRET"]) {
    const dir = folder();
    // Locked before this rule, while the shell happened to carry a secret.
    const old = sealedBefore("sk-old", "from-the-shell");
    const stored = await having({ ...inApp(dir), [name]: "from-the-shell" }, async () => {
      assert.equal(openSecret(old), "sk-old");
      assert.deepEqual(readdirSync(dir), [], "opening makes nothing");
      const got = await save();
      assert.equal(got.r.ok, true);
      assert.deepEqual(readdirSync(dir), ["key-seal"], name);
      assert.equal(openSecret(old), "sk-old", "still opens while that secret is set");
      return got.stored[0]!;
    });
    // The next start comes from somewhere else: no secret, or another one.
    await having(inApp(dir), () => assert.equal(openSecret(stored), "sk-their-own-key-1234", name));
    await having({ ...inApp(dir), [name]: "another-one" }, () => assert.equal(openSecret(stored), "sk-their-own-key-1234", name));
  }
});

test("in the app, a secret that is set still counts when its own file can't be used", async () => {
  const dir = folder();
  writeFileSync(join(dir, "key-seal"), "short");
  await having({ ...inApp(dir), BZ_KEY_SEAL_SECRET: "a-real-secret" }, async () => {
    const { r, stored } = await save();
    assert.equal(r.ok, true);
    assert.equal(openSecret(stored[0]), "sk-their-own-key-1234");
  });
  assert.equal(readFileSync(join(dir, "key-seal"), "utf8"), "short");
});

test("on a Linux server the secret comes from the server's key, so the data folder alone opens nothing", async () => {
  const { createKeyFile, loadCipher } = await import("../linux/gateway/cipher.mjs");
  const etc = folder(), dir = folder(), keyFile = join(etc, "secret.key");
  createKeyFile(keyFile, 0o600);
  const cipher = loadCipher({ keyFile }) as unknown as { secretFor(use: string): string };
  const made = cipher.secretFor("runtime-seal");
  assert.ok(made.length >= 43 && made !== cipher.secretFor("another-use") && !readFileSync(keyFile, "utf8").includes(made));
  // Locked with the folder's own file before the server had this.
  const before = await having(inApp(dir), () => sealSecret("from-before"));
  const server = { ...inApp(dir), BZ_SEAL_KEY: made };
  const stored = await having(server, async () => (await save()).stored[0]!);
  await having(server, () => assert.deepEqual([openSecret(stored), openSecret(before)], ["sk-their-own-key-1234", "from-before"]));
  await having(inApp(dir), () => assert.equal(openSecret(stored), null, "a copy of the data without the server's key"));
  await having({ BZ_SEAL_KEY: made }, () => assert.equal(canSeal(), false, "the website never uses it"));
});

test("on the website and a self-hosted server the secret that is set is the one used, and no file is made", async () => {
  for (const runtime of [{}, { BZ_RUNTIME: "cloud" }]) {
    const dir = folder();
    const env = { ...runtime, BZ_DATA_DIR: dir, BETTER_AUTH_SECRET: "the-website-secret" };
    const stored = await having(env, async () => (await save()).stored[0]!);
    assert.deepEqual(readdirSync(dir), []);
    await having({ BETTER_AUTH_SECRET: "the-website-secret" }, () => assert.equal(openSecret(stored), "sk-their-own-key-1234"));
  }
});

test("processes that save at the same moment agree on one secret", async () => {
  const dir = folder();
  const at = Date.now() + 2500;
  const env: NodeJS.ProcessEnv = { ...process.env, ...inApp(dir) };
  for (const v of ["BZ_KEY_SEAL_SECRET", "BETTER_AUTH_SECRET", "AUTH_SECRET"]) delete env[v];
  const sealed = await Promise.all([1, 2, 3, 4].map(() => new Promise<string>((done, failed) => {
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "seal-at", String(at)], { env, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (b) => { out += String(b); });
    child.on("exit", (code) => (code === 0 ? done(out) : failed(new Error(`exit ${code}`))));
  })));
  await having(inApp(dir), () => assert.deepEqual(sealed.map((s) => openSecret(s)), Array(4).fill("from-a-process")));
  assert.deepEqual(readdirSync(dir), ["key-seal"]);
});

test("a folder that can't be used means no key is saved, and a damaged file is never replaced", async () => {
  const file = join(folder(), "not-a-folder");
  writeFileSync(file, "x");
  await having(inApp(file), async () => { assert.match(await refused(), /key-seal/); });
  await having({ BZ_RUNTIME: "local" }, refused);
  const dir = folder();
  writeFileSync(join(dir, "key-seal"), "short");
  await having(inApp(dir), refused);
  assert.equal(readFileSync(join(dir, "key-seal"), "utf8"), "short");
});

test("the website never makes the file, whatever folder is set", async () => {
  const dir = folder();
  await having({ BZ_DATA_DIR: dir }, refused);
  await having({ BZ_DATA_DIR: dir, BZ_RUNTIME: "cloud" }, refused);
  assert.equal(existsSync(join(dir, "key-seal")), false);
});

test("linking a computer asks the cloud for nothing when the key it would get can't be locked", async () => {
  const link = { user_id: "u1", cloud_url: "https://cloud.test", token_sealed: null, pending_code_sealed: sealedBefore("bzc1.code") };
  let asked = 0;
  const deps = { cloud: "https://cloud.test", fetch: (async () => { asked++; return Response.json({ ok: false }, { status: 500 }); }) as unknown as typeof fetch };
  const sql = (async (parts: TemplateStringsArray) => (parts.join("?").includes("SELECT * FROM buzzy_sync_link") ? [link] : [])) as unknown as Sql;
  await having({}, async () => {
    const started = await startLink(sql, "u1", deps);
    assert.deepEqual([started.ok, !started.ok && started.code], [false, "no_seal_secret"]);
    const checked = await checkLink(sql, "u1", deps) as { linked: boolean; waiting: boolean; note: string };
    assert.deepEqual([checked.linked, checked.waiting], [false, false]);
    assert.match(checked.note, /BZ_KEY_SEAL_SECRET/);
  });
  assert.equal(asked, 0);
  await having({ BZ_KEY_SEAL_SECRET: "a-real-secret" }, async () => { await startLink(sql, "u1", deps); await checkLink(sql, "u1", deps); });
  assert.equal(asked, 2, "with a secret both ask");
});

test("everything that starts the app on a computer tells it that, and which folder is its own", () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL("../" + p, import.meta.url)), "utf8");
  // The window and the command line both go through the launcher, which starts the server.
  assert.match(read("desktop/supervisor.mjs"), /"beezilla-local\.mjs"[\s\S]*BZ_DATA_DIR: this\.dataDir,\s*BZ_RUNTIME: "local",/);
  assert.equal(read("bin/beezilla.mjs").match(/env: \{ \.\.\.process\.env, BZ_DATA_DIR: DATA(?:, BZ_STAYS: "1")? \}/g)?.length, 2);
  assert.match(read("scripts/beezilla-local.mjs"), /mkdirSync\(dir, \{ recursive: true \}\);[\s\S]*spawn\(process\.execPath, \[entry\][\s\S]*\.\.\.process\.env,\s*BZ_RUNTIME: "local",\s*BZ_DATA_DIR: dir,/);
});
