import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { clearInference, isExpired, loadInference, saveInference } from "../../scripts/lib/inference.mjs";
import { loadMusicKey } from "../../scripts/lib/music-keys.mjs";
import { clearSearchKey, loadSearchKey, loadManagedSearch, saveManagedSearch, searchStorePath } from "../../scripts/lib/search-keys.mjs";
import { readRegular, writeAtomic } from "../cli/system.mjs";

const INFERENCE_ENV = ["BZ_CHAT_KEY", "BZ_CHAT_BASE_URL", "BZ_CHAT_MODEL"];

export function storeManagedAccount({ dataDir, cipher, connect, relay, writeKeys = true }) {
  const inference = connect.getToken("inference");
  const search = connect.getToken("search");
  const stored = loadInference(dataDir, cipher);
  const inferenceUrl = relay.origin + "/inference";
  const searchUrl = relay.origin + "/search";
  const model = inference?.model || stored?.model || "";
  if (!inference && stored?.provider === "beezilla" && isRelayUrl(stored.baseUrl)) {
    clearInference(dataDir);
  } else if (writeKeys && inference && stored?.provider !== "byok" &&
    (stored?.key !== relay.key || stored?.model !== model || stored?.baseUrl !== inferenceUrl)) {
    saveInference(dataDir, {
      provider: "beezilla", key: relay.key, baseUrl: inferenceUrl, model, expiresAt: null,
    }, cipher);
  }
  if (!search) {
    const path = searchStorePath(dataDir);
    let raw;
    try { raw = JSON.parse(readRegular(path)); } catch { /* no search settings yet, or unreadable: nothing to clear */ }
    if (isRelayUrl(raw?.gateway, "/search")) {
      // Remove the dead relay credentials without decrypting or rewriting the
      // owner's separate Brave key.
      if (raw.keyCipher) {
        for (const field of ["managedTokenCipher", "managedEncrypted", "gateway", "expiresAt"]) delete raw[field];
        writeAtomic(path, JSON.stringify(raw) + "\n", { mode: 0o600 });
      } else rmSync(path, { force: true });
    }
  } else if (writeKeys) {
    const managed = loadManagedSearch(dataDir, cipher);
    if (managed?.token !== relay.key || managed?.gateway !== searchUrl) {
      saveManagedSearch(dataDir, { token: relay.key, gateway: searchUrl, expiresAt: null }, cipher);
    }
  }
}

export function clearManagedAccount(dataDir) {
  // Match the desktop sign-out, including the search file's managed and
  // BYOK entries. ElevenLabs settings have their own store.
  clearInference(dataDir);
  clearSearchKey(dataDir);
  return ["inference", "search"];
}

export function isRelayUrl(value, path = "/inference") {
  const url = URL.parse(value ?? "");
  return url?.protocol === "http:" && url.hostname === "127.0.0.1" && url.pathname === path;
}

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
  for (const name of [...INFERENCE_ENV, "BZ_MUSIC_VIA_GATEWAY", "BZ_MANAGED_EXPIRED"]) {
    delete process.env[name];
  }
  const inference = loadProvider("inference", (checked) => loadInference(dataDir, checked), cipher, log);
  if (inference?.provider === "beezilla" && isRelayUrl(inference.baseUrl)) return inference;
  if (inference?.provider === "beezilla" && isExpired(inference)) {
    process.env.BZ_MANAGED_EXPIRED = "1";
    log("The BeeZilla inference session expired. Connect the account again in Settings.");
    return inference;
  }
  if (!inference?.key) return;
  process.env.BZ_CHAT_KEY = inference.key;
  if (inference.baseUrl) process.env.BZ_CHAT_BASE_URL = inference.baseUrl;
  if (inference.model) process.env.BZ_CHAT_MODEL = inference.model;
  if (inference.provider === "beezilla" && inference.baseUrl) {
    process.env.BZ_MUSIC_VIA_GATEWAY = inference.baseUrl;
  }
  return inference;
}

export function applyStoredMusicToEnv(dataDir, cipher, configuredKey, log = () => {}) {
  // The previous launch's injected key must not look like an operator override
  // after a change or removal in Settings.
  const key = configuredKey || loadProvider("music", (checked) => loadMusicKey(dataDir, checked), cipher, log)?.key;
  if (key) process.env.BZ_ELEVEN_KEY = key;
  else delete process.env.BZ_ELEVEN_KEY;
}

export function createRuntimeEnv({ dataDir, cipher, connect, relay, log = () => {} }) {
  const configuredMusic = process.env.BZ_ELEVEN_KEY?.trim();
  const configuredSearch = process.env.BZ_BRAVE_KEY?.trim();
  const configuredInference = INFERENCE_ENV.map((name) => [name, process.env[name]?.trim()]);
  const identityEnv = ["BZ_LOCAL_OWNER_NAME", "BZ_LOCAL_OWNER_EMAIL"]
    .map((name) => [name, process.env[name]]);

  return function applyRuntimeEnv() {
    for (const [name, value] of identityEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    applyIdentityToEnv(dataDir, log);
    const inference = applyStoredInferenceToEnv(dataDir, cipher, log);
    const managedInference = connect?.getToken("inference");
    if (relay && managedInference && inference?.provider !== "byok") {
      process.env.BZ_CHAT_KEY = relay.key;
      process.env.BZ_CHAT_BASE_URL = relay.origin + "/inference";
      process.env.BZ_MUSIC_VIA_GATEWAY = process.env.BZ_CHAT_BASE_URL;
      const model = managedInference.model || inference?.model;
      if (model) process.env.BZ_CHAT_MODEL = model;
      delete process.env.BZ_MANAGED_EXPIRED;
    } else if (!inference || (inference.provider === "beezilla" && isRelayUrl(inference.baseUrl))) {
      // Only the startup environment is operator configuration. A prior
      // runtime's injected credentials must never become the fallback.
      for (const [name, value] of configuredInference) if (value) process.env[name] = value;
      if (!configuredInference.some(([, value]) => value) && (connect?.needsSignIn() || inference)) {
        process.env.BZ_MANAGED_EXPIRED = "1";
      }
    }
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
    if (relay && connect?.getToken("search")) {
      process.env.BZ_SEARCH_TOKEN = relay.key;
      process.env.BZ_SEARCH_GATEWAY_URL = relay.origin + "/search";
    } else if (managed?.expired || isRelayUrl(managed?.gateway, "/search") || connect?.needsSignIn()) {
      process.env.BZ_SEARCH_EXPIRED = "1";
    }
    else if (managed) {
      process.env.BZ_SEARCH_TOKEN = managed.token;
      process.env.BZ_SEARCH_GATEWAY_URL = managed.gateway;
    }
  };
}
