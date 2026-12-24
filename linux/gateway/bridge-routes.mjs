import { createSettingsHandlers } from "../../desktop/settings.mjs";
import { createRuntimeEnv } from "./runtime-env.mjs";

const UPDATE_COMMAND = "sudo beezilla update --apply";
const UPDATE_INSTRUCTIONS = "Run " + UPDATE_COMMAND + " on the server to download and install BeeZilla.";
const fail = (error) => ({ ok: false, error });
const success = (data) => ({ ok: true, data });

const settingsKinds = new Map([["saveInference", "inference"], ["saveSearch", "search"], ["saveMusic", "music"]]);
const knownKinds = new Set(settingsKinds.values());

export function createBridge({
  dataDir, supervisor, cipher, restartRuntime, version, logPaths, log = () => {}, audit = () => {},
  connect, relay, updates, applyRuntimeEnv = createRuntimeEnv({ dataDir, cipher, log }), allowPlaintextKeys = false,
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

  function serialize(change) {
    const result = settingsQueue.then(change);
    settingsQueue = result.catch(() => {});
    return result;
  }

  const encryptionError = () => "BeeZilla cannot encrypt keys right now: " + (cipher?.reason ?? "the key file is unavailable")
    + ". Fix the key file or run sudo beezilla doctor.";

  function describe(state = settings.status()) {
    if (!relay) return state;
    if (process.env.BZ_CHAT_KEY === relay.key || (process.env.BZ_MANAGED_EXPIRED === "1" && !state.inference)) {
      state.inference = { ...state.inference, provider: "beezilla", source: "store", key: null,
        encrypted: Boolean(cipher?.encrypted), expiresAt: null, expired: !connect.getToken("inference") };
    }
    if (process.env.BZ_SEARCH_TOKEN === relay.key && !process.env.BZ_BRAVE_KEY) {
      state.search = connect.getToken("search") ? { provider: "beezilla", source: "managed", key: null, expiresAt: null } : null;
      state.searchNeedsReconnect = !state.search;
    }
    if (!state.search && process.env.BZ_SEARCH_EXPIRED === "1") state.searchNeedsReconnect = true;
    return state;
  }

  function updateStatus(state = updates?.status()) {
    return { ...state, version: state?.installed ?? version, downloaded: null, downloading: null };
  }

  async function startConnect() {
    if (!connect) return fail("Device sign-in is unavailable on this server.");
    try { return success({ pending: true, ...await connect.start() }); }
    catch (err) { return fail(err.message); }
  }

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
    // eslint-disable-next-line no-control-regex -- deliberate: matches control bytes so they can be stripped
    let line = message.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ");
    if (/\b(?:authorization|cookie|password|secret|api[-_ ]?key|access[-_ ]?token|session[-_ ]?id)\b|\b(?:token|key|code)\s*[:=]|\bBearer\s|\bbz1\.[\w.-]+|\b(?:sk[-_]|BSA|bzd_)[A-Za-z0-9_-]{5,}|\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b|(?<![\w-])[\w-]{43}(?![\w-])|\b[0-9a-f]{64}\b/i.test(line)) {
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
        ...describe(), keysEncrypted: cipher?.encrypted === true,
        keysEncryptionReason: cipher?.encrypted ? null : cipher?.reason ?? "the key file is unavailable",
      });
      if (action === "connect") return startConnect();
      const kind = action === "clear" ? payload : settingsKinds.get(action);
      if (!knownKinds.has(kind)) return fail("Choose an inference, search, or music key to change.");
      if (action !== "clear" && !cipher?.encrypted && !allowPlaintextKeys) {
        return fail(encryptionError());
      }
      if (action !== "clear" && (typeof payload?.key !== "string" || !payload.key.trim())) {
        return fail("Paste the API key before saving.");
      }
      if (action === "saveInference" && ["baseUrl", "model", "expiresAt"].some(
        (name) => payload[name] != null && typeof payload[name] !== "string",
      )) return fail("Enter the inference settings as text.");

      // A later save must not replace a store while an earlier restart is still
      // reading its credentials or stop a launcher that has just been spawned.
      const change = serialize(async () => {
        // The web form can save only an owner-supplied key. Managed settings
        // are provisioned by the device flow, never by a client payload.
        const result = await settings[action](action === "saveInference" && connect ? { ...payload, provider: "byok" } : payload);
        audit(action === "clear" ? "settings.cleared" : "settings.saved", { kind, ip: ctx.clientIp });
        if (result.reason && !result.restarted && !result.started) {
          return fail("The key change was saved. BeeZilla could not restart its local runtime.");
        }
        return success({ ...result, ...(result.status ? { status: describe(result.status) } : {}) });
      });
      return change.catch((err) => fail(/^An ElevenLabs API key|^That is the API key ID/.test(err?.message)
        ? err.message : "BeeZilla could not change that key. Check the settings and try again."));
    }

    if (area === "app") {
      if (action === "version") return success({ version, update: updateStatus() });
      if (action === "logs" || action === "openLogs") return success({ ...logPaths(), journal: "journalctl -u beezilla" });
      if (action === "log") return logUi(payload, ctx.sessionKey);
    } else if (area === "updates") {
      if (action === "status") return success(updateStatus());
      if (action === "download" || action === "install") return { ...fail(UPDATE_INSTRUCTIONS), command: UPDATE_COMMAND };
      if (action === "check" && updates) {
        try { return success(updateStatus(await updates.check())); }
        catch { return fail("BeeZilla could not check the Linux update feed. Try again later."); }
      }
    } else if (area === "account" && connect) {
      if (action === "signin") return startConnect();
      if (action === "refresh") {
        const { ok, expiresAt, error } = await connect.mint();
        return ok ? success({ expiresAt }) : { ...fail(error), needsSignIn: true };
      }
      if (action === "signout") {
        try { return success({ ...await connect.disconnect(), status: describe() }); }
        catch { return fail("BeeZilla could not finish disconnecting. Check the service log and try again."); }
      }
    }
    return fail("This BeeZilla action is not available on the server.");
  }

  return { handle, serialize };
}
