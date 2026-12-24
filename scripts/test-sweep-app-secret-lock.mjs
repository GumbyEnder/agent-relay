// The lock on keys saved in the app's Settings (desktop/secret-lock.mjs), without Electron.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { secretLock } from "../desktop/secret-lock.mjs";

const dir = mkdtempSync(join(tmpdir(), "bz-lock-"));
const refuses = { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("Encryption is not available."); }, decryptString: () => { throw new Error("not one of mine"); } };
const system = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from("os:" + s), decryptString: (b) => b.toString().slice(3) };
try {
  const lock = secretLock({ safeStorage: refuses, dataDir: () => dir, platform: "linux" });
  const sealed = lock.encrypt("sk-practice-key");
  assert.equal(sealed.includes("sk-practice-key"), false, "the key can't be read in what is saved");
  assert.notDeepEqual(sealed, lock.encrypt("sk-practice-key"));
  assert.equal(secretLock({ safeStorage: refuses, dataDir: () => dir, platform: "linux" }).decrypt(sealed), "sk-practice-key", "the next start opens it");
  assert.equal(statSync(join(dir, "settings-seal")).mode & 0o077, 0, "nobody else on the computer can read the secret");
  const spoiled = Buffer.from(sealed); spoiled[spoiled.length - 1] ^= 1;
  assert.throws(() => lock.decrypt(spoiled));

  // With a lock of the system's own, that one is used, and what was saved without it still opens.
  const withKeyring = secretLock({ safeStorage: system, dataDir: () => dir, platform: "linux" });
  assert.equal(withKeyring.encrypt("a").toString(), "os:a");
  assert.equal(withKeyring.decrypt(Buffer.from("os:a")), "a");
  assert.equal(withKeyring.decrypt(sealed), "sk-practice-key");
  // Windows and a Mac always have one: a refusal there stays a refusal.
  assert.throws(() => secretLock({ safeStorage: refuses, dataDir: () => dir, platform: "win32" }).encrypt("a"), /not available/);
  writeFileSync(join(dir, "settings-seal"), "short\n");
  assert.throws(() => lock.encrypt("a"), /damaged/);
  assert.match(readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8"), /cipher: secretLock\(\{ safeStorage, dataDir/);
  console.log("ok   the lock on saved keys");
} finally { rmSync(dir, { recursive: true, force: true }); }
