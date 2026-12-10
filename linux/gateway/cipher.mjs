import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, fchmodSync, linkSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const TAG_OFFSET = 1 + IV_BYTES;
const DATA_OFFSET = TAG_OFFSET + TAG_BYTES;

export function loadCipher({ keyFile, log = () => {} }) {
  let key;
  try {
    const hex = readFileSync(keyFile, "utf8").trim();
    if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("Invalid key file.");
    key = Buffer.from(hex, "hex");
  } catch {
    log("BeeZilla will store new keys unencrypted. Restore a readable 32-byte key at " + keyFile + " and restart BeeZilla.");
    return { encrypted: false };
  }

  return {
    encrypted: true,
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

export function createKeyFile(path) {
  const tmp = path + "." + randomBytes(8).toString("hex") + ".tmp";
  const fd = openSync(tmp, "wx", 0o640);
  try {
    try {
      fchmodSync(fd, 0o640);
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
