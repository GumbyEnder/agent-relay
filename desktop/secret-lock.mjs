/**
 * The lock on the keys saved in the app's Settings.
 *
 * Windows and a Mac have one of their own (Electron's safeStorage). A Linux desktop has it only with
 * a keyring running; without one Electron refuses, and nothing could be saved. There the key is
 * locked with a random secret of this install, in a file only this account can read: like the
 * runtime's own key-seal, it protects a copied settings file, not a computer somebody has taken over.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MARK = Buffer.from("bz-lock-1:");

function installSecret(dir) {
  const file = join(dir, "settings-seal");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString("base64") + "\n", { mode: 0o600, flag: "wx" });
  } catch (err) {
    if (err.code !== "EEXIST") throw err; // made by an earlier save: that one counts
  }
  const secret = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
  if (secret.length !== 32) throw new Error("the lock for saved keys is damaged");
  return secret;
}

export function secretLock({ safeStorage, dataDir, platform = process.platform }) {
  return {
    encrypt(text) {
      if (platform !== "linux" || safeStorage.isEncryptionAvailable()) return safeStorage.encryptString(text);
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", installSecret(dataDir()), iv);
      const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
      return Buffer.concat([MARK, iv, c.getAuthTag(), body]);
    },
    decrypt(sealed) {
      const b = Buffer.from(sealed);
      if (!b.subarray(0, MARK.length).equals(MARK)) return safeStorage.decryptString(b);
      const at = MARK.length;
      const d = createDecipheriv("aes-256-gcm", installSecret(dataDir()), b.subarray(at, at + 12));
      d.setAuthTag(b.subarray(at + 12, at + 28));
      return Buffer.concat([d.update(b.subarray(at + 28)), d.final()]).toString("utf8");
    },
  };
}
