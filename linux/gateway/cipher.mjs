import { join } from "node:path";
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, linkSync, lstatSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const TAG_OFFSET = 1 + IV_BYTES;
const DATA_OFFSET = TAG_OFFSET + TAG_BYTES;

export function loadCipher({ keyFile }) {
  let key;
  try {
    const fd = openSync(keyFile, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return { encrypted: false, reason: "the key path is not a regular file" };
      const hex = stat.size > 4096 ? "" : readFileSync(fd, "utf8").trim();
      if (!/^[0-9a-f]{64}$/i.test(hex)) return { encrypted: false, reason: "the key file must contain 64 hexadecimal characters" };
      key = Buffer.from(hex, "hex");
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    let missing = false;
    if (err.code === "ENOENT") {
      // An existing dangling link is an unreadable configuration, not a
      // missing key that a container may replace with a new identity.
      try { lstatSync(keyFile); } catch (lookup) { missing = lookup.code === "ENOENT"; }
    }
    return { encrypted: false, missing, reason: missing ? "the key file is missing" : "the key file could not be read" };
  }

  return {
    encrypted: true,
    // A secret of its own for one use, made from the key and not the key itself.
    secretFor(use) { return createHmac("sha256", key).update("beezilla:" + use).digest("base64url"); },
    encrypt(value) {
      // Reusing a GCM nonce with the same key can expose both saved credentials.
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), data]);
    },
    decrypt(value) {
      // The desktop stores hand us a Buffer after decoding their JSON field.
      const blob = typeof value === "string" ? Buffer.from(value, "base64") : value;
      if (!Buffer.isBuffer(blob) || blob.length < DATA_OFFSET || blob[0] !== VERSION) {
        throw new Error("BeeZilla could not read the encrypted key format. Restore the saved key data or enter the key again.");
      }
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(1, TAG_OFFSET));
        decipher.setAuthTag(blob.subarray(TAG_OFFSET, DATA_OFFSET));
        // GCM authenticates at final(). Do not expose any output before that succeeds.
        return Buffer.concat([decipher.update(blob.subarray(DATA_OFFSET)), decipher.final()]).toString("utf8");
      } catch {
        throw new Error("BeeZilla could not decrypt the saved key. Restore the original secret key file or enter the key again.");
      }
    },
  };
}

export function loadGatewayCipher({ keyFile, gatewayDir, container, log = () => {} }) {
  const configured = loadCipher({ keyFile });
  if (!container || !configured.missing) return configured;
  const local = join(gatewayDir, "secret.key");
  const existing = loadCipher({ keyFile: local });
  if (!existing.missing) return existing;
  try { createKeyFile(local, 0o600); }
  catch (err) {
    if (err.code !== "EEXIST") {
      log("BeeZilla could not prepare its container encryption key.");
      return { encrypted: false, reason: "the container key file could not be created" };
    }
  }
  return loadCipher({ keyFile: local });
}

export function createKeyFile(path, mode = 0o640) {
  const tmp = path + "." + randomBytes(8).toString("hex") + ".tmp";
  const fd = openSync(tmp, "wx", mode);
  try {
    try {
      fchmodSync(fd, mode);
      writeFileSync(fd, randomBytes(32).toString("hex") + "\n");
    } finally {
      closeSync(fd);
    }
    // link publishes all bytes in one step and cannot replace a key created by
    // another installer between a check and a rename.
    linkSync(tmp, path);
  } catch (err) {
    if (err.code === "EEXIST") {
      throw Object.assign(new Error("A BeeZilla secret key file already exists. Keep it to decrypt the saved keys."), { code: "EEXIST" });
    }
    throw err;
  } finally {
    rmSync(tmp, { force: true });
  }
}
