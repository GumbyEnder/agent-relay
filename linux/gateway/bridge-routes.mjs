import { createSettingsHandlers } from "../../desktop/settings.mjs";
import { createRuntimeEnv } from "./runtime-env.mjs";

export const CONNECT_UNAVAILABLE = "BeeZilla account connection arrives with device sign-in. My own key works today.";
const UPDATES_UNAVAILABLE = "In-app updates are not available on this server yet. Use your server's package tools to update BeeZilla.";
const fail = (error) => ({ ok: false, error });
const success = (data) => ({ ok: true, data });

const settingsKinds = new Map([["saveInference", "inference"], ["saveSearch", "search"], ["saveMusic", "music"]]);
const knownKinds = new Set(settingsKinds.values());

export function createBridge({
  dataDir, supervisor, cipher, restartRuntime, version, logPaths, log = () => {}, audit = () => {},
  applyRuntimeEnv = createRuntimeEnv({ dataDir, cipher, log }), allowPlaintextKeys = false,
}) {
  // The desktop handlers still own the saves and their response shape. Starting
  // through the gateway lets it hide the old upstream and supervise the new child.
  const runtime = restartRuntime ? {
    isHealthy: () => supervisor?.isHealthy() ?? false,
    stop: async () => {},
    start: restartRuntime,
  } : supervisor;
  const settings = createSettingsHandlers({ dataDir: () => dataDir, supervisor: runtime, cipher, beforeRestart: applyRuntimeEnv });
  const uiRates = new Map();
  let settingsQueue = Promise.resolve();

  function logUi(message, sessionKey) {
    if (typeof message !== "string") return fail("Send a text message to record a diagnostic.");
    if (!sessionKey) return fail("Sign in to record a diagnostic.");
    const now = Date.now();
    for (const [key, times] of uiRates) {
      while (times.length && times[0] <= now - 60_000) times.shift();
      if (!times.length) uiRates.delete(key);
    }
    const times = uiRates.get(sessionKey) ?? [];
    if (times.length >= 20) return fail("Wait a minute before sending more diagnostics.");
    times.push(now);
    uiRates.set(sessionKey, times);

    // Diagnostics sometimes include a provider error or transcript. Do not
    // persist credential-bearing messages, transcript text, or forged log lines.
    let line = message.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ");
    if (/\b(?:authorization|cookie|password|secret|api[-_ ]?key|access[-_ ]?token|session[-_ ]?id)\b|\b(?:token|key|code)\s*[:=]|\bBearer\s|\b(?:sk[-_]|BSA)[A-Za-z0-9_-]{5,}|\b[A-Z2-9]{5}-[A-Z2-9]{5}\b|(?<![\w-])[\w-]{43}(?![\w-])|\b[0-9a-f]{64}\b/i.test(line)) {
      line = "Credential details omitted.";
    } else {
      for (const name of ["BZ_CHAT_KEY", "BZ_ELEVEN_KEY", "BZ_BRAVE_KEY", "BZ_SEARCH_TOKEN"]) {
        const secret = process.env[name];
        if (secret) line = line.replaceAll(secret, "[redacted]");
      }
      line = line.replace(/(\btext=).*$/i, "$1[omitted]");
    }
    log("[ui] " + line.slice(0, 600));
    return success({ logged: true });
  }

  async function handle(area, action, payload, ctx = {}) {
    if (area === "settings") {
      if (action === "get") return success({
        ...settings.status(), keysEncrypted: cipher?.encrypted === true,
        keysEncryptionReason: cipher?.encrypted ? null : cipher?.reason ?? "the key file is unavailable",
      });
      if (action === "connect") return fail(CONNECT_UNAVAILABLE);
      const kind = action === "clear" ? payload : settingsKinds.get(action);
      if (!knownKinds.has(kind)) return fail("Choose an inference, search, or music key to change.");
      if (action !== "clear" && !cipher?.encrypted && !allowPlaintextKeys) {
        return fail("BeeZilla cannot encrypt keys right now: " + (cipher?.reason ?? "the key file is unavailable")
          + ". Fix the key file or run sudo beezilla doctor.");
      }
      if (action !== "clear" && (typeof payload?.key !== "string" || !payload.key.trim())) {
        return fail("Paste the API key before saving.");
      }
      if (action === "saveInference" && ["baseUrl", "model", "expiresAt"].some(
        (name) => payload[name] != null && typeof payload[name] !== "string",
      )) return fail("Enter the inference settings as text.");

      // A later save must not replace a store while an earlier restart is still
      // reading its credentials or stop a launcher that has just been spawned.
      const change = settingsQueue.then(async () => {
        const result = await settings[action](payload);
        audit(action === "clear" ? "settings.cleared" : "settings.saved", { kind, ip: ctx.clientIp });
        if (result.reason && !result.restarted && !result.started) {
          return fail("The key change was saved. BeeZilla could not restart its local runtime.");
        }
        return success(result);
      });
      settingsQueue = change.catch(() => {});
      return change.catch((err) => fail(/^An ElevenLabs API key|^That is the API key ID/.test(err?.message)
        ? err.message : "BeeZilla could not change that key. Check the settings and try again."));
    }

    if (area === "app") {
      if (action === "version") return success({
        version, update: { available: null, downloaded: null, downloading: null, checkedAt: null, error: UPDATES_UNAVAILABLE },
      });
      if (action === "logs" || action === "openLogs") return success({ ...logPaths(), journal: "journalctl -u beezilla" });
      if (action === "log") return logUi(payload, ctx.sessionKey);
    } else if (area === "updates" && ["status", "check", "download", "install"].includes(action)) {
      return fail(UPDATES_UNAVAILABLE);
    } else if (area === "account" && ["refresh", "signin", "signout"].includes(action)) {
      return fail(CONNECT_UNAVAILABLE);
    }
    return fail("This BeeZilla action is not available on the server.");
  }

  return { handle };
}
