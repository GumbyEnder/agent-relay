import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isExpired, loadInference } from "../../scripts/lib/inference.mjs";
import { loadMusicKey } from "../../scripts/lib/music-keys.mjs";
import { loadSearchKey, loadManagedSearch } from "../../scripts/lib/search-keys.mjs";

export function applyIdentityToEnv(dataDir, log = () => {}) {
  try {
    const identity = JSON.parse(readFileSync(join(dataDir, "identity.json"), "utf8"));
    if (identity?.name) process.env.BZ_LOCAL_OWNER_NAME = String(identity.name);
    if (identity?.email) process.env.BZ_LOCAL_OWNER_EMAIL = String(identity.email);
  } catch (err) {
    if (err.code !== "ENOENT") log("BeeZilla could not read the local identity file.");
  }
}

function loadProvider(name, loader, cipher, log) {
  // The shared desktop loaders recover by returning null. Record a failed
  // decrypt without changing their contract or suppressing other providers.
  let failed = false;
  const checked = { decrypt(value) {
    try {
      if (typeof cipher?.decrypt !== "function") throw new Error("Encryption key unavailable.");
      return cipher.decrypt(value);
    } catch (err) {
      failed = true;
      throw err;
    }
  } };
  let result;
  try { result = loader(checked); } catch { failed = true; }
  if (failed) log("BeeZilla could not load the stored " + name + " key.");
  return result;
}

export function applyStoredInferenceToEnv(dataDir, cipher, log = () => {}) {
  for (const name of ["BZ_CHAT_KEY", "BZ_CHAT_BASE_URL", "BZ_CHAT_MODEL", "BZ_MUSIC_VIA_GATEWAY", "BZ_MANAGED_EXPIRED"]) {
    delete process.env[name];
  }
  const inference = loadProvider("inference", (checked) => loadInference(dataDir, checked), cipher, log);
  if (inference?.provider === "beezilla" && isExpired(inference)) {
    process.env.BZ_MANAGED_EXPIRED = "1";
    log("The BeeZilla inference session expired. Connect the account again in Settings.");
    return;
  }
  if (!inference?.key) return;
  process.env.BZ_CHAT_KEY = inference.key;
  if (inference.baseUrl) process.env.BZ_CHAT_BASE_URL = inference.baseUrl;
  if (inference.model) process.env.BZ_CHAT_MODEL = inference.model;
  if (inference.provider === "beezilla" && inference.baseUrl) {
    process.env.BZ_MUSIC_VIA_GATEWAY = inference.baseUrl;
  }
}

export function applyStoredMusicToEnv(dataDir, cipher, configuredKey, log = () => {}) {
  // The previous launch's injected key must not look like an operator override
  // after a change or removal in Settings.
  const key = configuredKey || loadProvider("music", (checked) => loadMusicKey(dataDir, checked), cipher, log)?.key;
  if (key) process.env.BZ_ELEVEN_KEY = key;
  else delete process.env.BZ_ELEVEN_KEY;
}

export function createRuntimeEnv({ dataDir, cipher, log = () => {} }) {
  const configuredMusic = process.env.BZ_ELEVEN_KEY?.trim();
  const configuredSearch = process.env.BZ_BRAVE_KEY?.trim();

  return function applyRuntimeEnv() {
    applyIdentityToEnv(dataDir, log);
    applyStoredInferenceToEnv(dataDir, cipher, log);
    applyStoredMusicToEnv(dataDir, cipher, configuredMusic, log);

    // The launcher can read a plaintext search store but has no decryption
    // key. Pass decrypted search credentials through the same spawn environment.
    for (const name of ["BZ_BRAVE_KEY", "BZ_SEARCH_TOKEN", "BZ_SEARCH_GATEWAY_URL", "BZ_SEARCH_EXPIRED"]) {
      delete process.env[name];
    }
    const searchKey = configuredSearch || loadProvider("search", (checked) => loadSearchKey(dataDir, checked), cipher, log)?.key;
    if (searchKey) {
      process.env.BZ_BRAVE_KEY = searchKey;
      return;
    }
    const managed = loadProvider("managed search", (checked) => loadManagedSearch(dataDir, checked), cipher, log);
    if (managed?.expired) process.env.BZ_SEARCH_EXPIRED = "1";
    else if (managed) {
      process.env.BZ_SEARCH_TOKEN = managed.token;
      process.env.BZ_SEARCH_GATEWAY_URL = managed.gateway;
    }
  };
}
