import { hostname as machineHostname } from "node:os";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { cloudBaseUrl as normalizeCloudUrl } from "../../desktop/connect.mjs";
import { readRegular, writeAtomic } from "../cli/system.mjs";
import { explicitlyHttpCloud, mintedEndpoint } from "./relay.mjs";

const SCOPES = ["inference", "search", "music"];
const RECONNECT = "Sign in to your BeeZilla account to continue.";
const EXPIRED = "The sign-in code expired. Start again to get a new code.";
const CLOUD_URL_ERROR = "Use an HTTPS URL for the BeeZilla account service. Plain HTTP requires an explicit http:// BZ_CLOUD_URL.";
const DEFAULT_CLOUD_URL = "https://beezilla.net";
const printable = (value) => String(value ?? "").replace(/[^\x20-\x7e]/g, " ").trim().slice(0, 80);
const safeIdentityChars = { "<": "‹", ">": "›", '"': "″", "'": "’", "&": "＆" };
const identityText = (value) => typeof value === "string"
  // eslint-disable-next-line no-control-regex -- deliberate: matches control bytes so they can be stripped
  ? value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ").replace(/[<>"'&]/g, (char) => safeIdentityChars[char]).trim().slice(0, 320) : "";
// Talk also renders the local owner in an HTML menu. Keep account text from
// becoming markup when it adopts the cloud identity.
const identity = (account) => ({ name: identityText(account?.name), email: identityText(account?.email) });
const deviceCode = (value) => typeof value === "string" && /^[\w.-]{1,512}$/.test(value);
const deviceCredential = (value) => deviceCode(value) && /^bzd_[\w-]+$/.test(value);

function webUrl(value, allowHttp) {
  const url = typeof value === "string" && URL.parse(value);
  if (!url || url.username || url.password || url.hash) return null;
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) return null;
  return url.href;
}

function capability(value, scope, at, allowHttp) {
  const url = mintedEndpoint(scope === "inference" ? value?.baseUrl : value?.endpoint, allowHttp);
  const seconds = Number(value?.expiresInSeconds);
  const stated = Date.parse(value?.expiresAt);
  const duration = seconds > 0 ? seconds * 1000 : stated - at;
  const expiresAt = Math.min(at + 3_600_000, at + duration, Number.isFinite(stated) ? stated : Infinity);
  if (value?.ok !== true || !url || typeof value.token !== "string" ||
    !/^[\w.-]{1,4096}$/.test(value.token) || !(expiresAt > at)) return null;
  return { token: value.token, url: url.href, expiresAt, model: printable(value.model).replace(/[<>]/g, "") };
}

const usableCipher = (cipher) => typeof cipher?.encrypt === "function" && typeof cipher?.decrypt === "function";
const encryptionError = (reason) => "BeeZilla cannot encrypt the account credential: " + reason + ". Fix the secret key file and reconnect.";

function readCredential({ stateDir, cipher, allowPlaintextKeys }) {
  try {
    const saved = JSON.parse(readRegular(join(stateDir, "device.json")));
    if (saved.encrypted === false && !allowPlaintextKeys) {
      return { detail: "BeeZilla ignored an unencrypted account credential in device.json. Reconnect with a usable secret key file." };
    }
    const credential = saved.encrypted === true ? cipher?.decrypt?.(Buffer.from(saved.credential, "base64"))
      : saved.encrypted === false ? saved.credential : null;
    if (!deviceCredential(credential)) throw new Error();
    return { credential, account: identity(saved.account), encrypted: saved.encrypted };
  } catch (err) {
    if (err.code === "ENOENT") return {};
    return { detail: "BeeZilla could not open the saved account credential. Check the secret key file or reconnect." };
  }
}

export function accountCredentialDiagnostic({ stateDir, cipher, allowPlaintextKeys = process.env.BZ_ALLOW_PLAINTEXT_KEYS === "1" }) {
  const { credential, encrypted, detail } = readCredential({ stateDir, cipher, allowPlaintextKeys });
  if (detail) return { ok: false, detail };
  if (!credential) return { ok: true, detail: "No BeeZilla account is connected." };
  return { ok: true, detail: encrypted ? "The connected BeeZilla account credential is encrypted."
    : "The connected BeeZilla account credential is unencrypted and plaintext storage is enabled." };
}

function scheduleTimer(fn, ms) {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

export function cloudBaseUrl(raw = process.env.BZ_CLOUD_URL || DEFAULT_CLOUD_URL) {
  return normalizeCloudUrl(raw);
}

export function createConnect({
  cloudUrl, stateDir, dataDir = join(dirname(stateDir), "data"), cipher,
  allowPlaintextKeys = process.env.BZ_ALLOW_PLAINTEXT_KEYS === "1",
  version, hostname = machineHostname(), publicHost, log = () => {}, audit = () => {},
  fetch: request = globalThis.fetch, now = Date.now, onChange = () => {}, schedule = scheduleTimer,
}) {
  const file = join(stateDir, "device.json");
  const identityFile = join(dataDir, "identity.json");
  const configuredCloud = cloudUrl || process.env.BZ_CLOUD_URL || undefined;
  const allowHttp = explicitlyHttpCloud(configuredCloud);
  function accountService() {
    let base;
    try { base = webUrl(cloudBaseUrl(configuredCloud), allowHttp); } catch { /* no usable address: refused just below */ }
    if (!base || URL.parse(base).search) throw new Error(CLOUD_URL_ERROR);
    return base.replace(/\/+$/, "");
  }
  let { credential, account, detail: lastError } = readCredential({ stateDir, cipher, allowPlaintextKeys });
  let state = lastError ? "error" : credential ? "connected" : "none";
  let unreadableCredential = Boolean(lastError);
  let reconnect = unreadableCredential;
  if (lastError) log(lastError);
  let pending, tokens = {}, activated = false;
  let startJob, mintJob, disconnectJob, pollCancel, mintCancel, expiryCancel;
  const polls = new Set();
  let retry = 30_000, nextMint = 0, generation = 0;
  let closed = false;
  const lifetime = new AbortController();

  async function post(action, body, secret, timeout = 15_000) {
    const deadline = AbortSignal.timeout(timeout);
    const response = await request(accountService() + "/api/device/" + action, {
      method: "POST", redirect: "error",
      headers: { "content-type": "application/json", ...(secret ? { authorization: "Bearer " + secret } : {}) },
      body: JSON.stringify(body),
      // A token response may contain a single-use grant even after shutdown.
      // Let that request finish so we can revoke any credential it returns.
      signal: ["token", "disconnect"].includes(action) ? deadline : AbortSignal.any([lifetime.signal, deadline]),
    });
    // The mint status alone classifies failures. A refusal must not be
    // reclassified as a timeout just because its response body stalls.
    if (action === "disconnect" || (action === "mint" && response.status !== 200)) {
      void response.body?.cancel().catch(() => {});
      return { status: response.status };
    }
    let bodyResult;
    try { bodyResult = await response.json(); } catch (err) {
      if (action === "mint" && err.name !== "SyntaxError") throw err;
    }
    return { status: response.status, body: bodyResult ?? {} };
  }

  function status() {
    const current = Object.values(tokens).filter((token) => token.expiresAt > now());
    return {
      state: pending ? "pending" : state,
      ...(pending?.details ?? {}), ...(account ? { account: { ...account } } : {}),
      ...(current.length ? { tokensExpireAt: new Date(Math.min(...current.map((token) => token.expiresAt))).toISOString() } : {}),
      ...(lastError ? { lastError } : {}),
    };
  }

  function getToken(scope) {
    const token = tokens[scope];
    return token && token.expiresAt > now() ? token : null;
  }

  function queueMint(ms) {
    mintCancel?.();
    ms = Math.max(0, ms);
    nextMint = now() + ms;
    if (!closed) mintCancel = schedule(() => {
      mintCancel = undefined;
      if (!closed) return mint({ scheduled: true });
    }, ms);
  }

  function forget(nextState) {
    credential = undefined;
    account = undefined;
    tokens = {};
    activated = false;
    state = nextState;
    nextMint = 0;
    retry = 30_000;
    mintCancel?.();
    expiryCancel?.();
    rmSync(file, { force: true });
    rmSync(identityFile, { force: true });
  }

  async function signInNeeded() {
    state = "error";
    if (reconnect) return;
    reconnect = true;
    activated = false;
    await onChange("sign-in-needed");
  }

  function watchExpiry() {
    expiryCancel?.();
    const next = Math.min(...["inference", "search"].map((scope) => getToken(scope)?.expiresAt ?? Infinity));
    if (!Number.isFinite(next) || closed) return;
    const watched = tokens;
    expiryCancel = schedule(async () => {
      if (closed || watched !== tokens) return;
      try {
        if (!getToken("inference")) {
          lastError ??= RECONNECT;
          await signInNeeded();
        } else {
          await onChange("ready");
          if (watched === tokens) watchExpiry();
        }
      } catch { log("BeeZilla could not apply expired account access. Check the service log."); }
    }, Math.max(0, next - now()));
  }

  async function mintOnce() {
    const active = credential;
    try { accountService(); } catch (err) {
      lastError = err.message;
      await signInNeeded();
      return { ok: false, needsSignIn: true, error: lastError };
    }
    let result;
    try { result = await post("mint", { scopes: SCOPES }, active); } catch { /* no answer: handled below, where result is still unset */ }
    if (credential !== active || closed) return { ok: false, needsSignIn: true, error: RECONNECT };
    if ([401, 403].includes(result?.status)) {
      reconnect = true;
      lastError = "This device's BeeZilla access was revoked. Sign in again to reconnect.";
      try { forget("revoked"); } catch { log("BeeZilla could not remove the revoked account state from disk."); }
      audit("account-revoked");
      log(lastError);
      await onChange("revoked");
      return { ok: false, needsSignIn: true, error: lastError };
    }
    const at = now();
    const fresh = {};
    if (result?.status === 200 && result.body.ok === true) {
      for (const scope of SCOPES) {
        const token = capability(result.body[scope], scope, at, allowHttp);
        if (token?.expiresAt > now()) fresh[scope] = token;
      }
    }
    if (!fresh.inference) {
      const temporary = !result || result.status >= 500;
      if (temporary) {
        lastError = "BeeZilla could not refresh account access. It will try again shortly.";
        queueMint(retry);
        retry = Math.min(retry * 2, 600_000);
      } else {
        lastError = result.status === 200
          ? "BeeZilla did not return a usable inference endpoint. Use HTTPS unless BZ_CLOUD_URL explicitly uses HTTP, and check the endpoint path."
          : "BeeZilla refused to refresh account access. Sign in again or check the account service.";
        tokens = {};
        expiryCancel?.();
      }
      if (!getToken("inference")) await signInNeeded();
      log(lastError);
      return { ok: false, needsSignIn: reconnect, error: lastError };
    }
    const searchChanged = Boolean(getToken("search")) !== Boolean(fresh.search);
    const modelChanged = getToken("inference")?.model !== fresh.inference.model;
    tokens = fresh;
    const notify = !activated || reconnect || searchChanged || modelChanged;
    reconnect = false;
    state = "connected";
    if (notify) {
      await onChange("ready");
      if (credential !== active || closed) return { ok: false, needsSignIn: true, error: RECONNECT };
      activated = true;
    }
    lastError = undefined;
    retry = 30_000;
    const shortest = Math.min(...Object.values(fresh).map((token) => token.expiresAt));
    const duration = shortest - at;
    queueMint(at + Math.max(Math.min(60_000, duration * 0.5), duration * 0.8) - now());
    watchExpiry();
    return { ok: true, expiresAt: new Date(shortest).toISOString() };
  }

  function mint({ scheduled = false, force = false } = {}) {
    if (!credential || closed) return Promise.resolve({ ok: false, needsSignIn: true, error: lastError ?? RECONNECT });
    if (mintJob) return mintJob;
    // A manual refresh can recover an expired turn, but repeated clicks must
    // not defeat the successful mint interval or the cloud failure backoff.
    if (!force && !scheduled && now() < nextMint) {
      return Promise.resolve(lastError
        ? { ok: false, needsSignIn: reconnect, error: lastError }
        : { ok: true, expiresAt: status().tokensExpireAt });
    }
    mintCancel?.();
    nextMint = 0;
    mintJob = mintOnce().catch(() => {
      if (state === "revoked") return { ok: false, needsSignIn: true, error: lastError };
      lastError = "BeeZilla could not update the local account state. Check the state directory and service log.";
      state = "error";
      activated = false;
      log(lastError);
      return { ok: false, needsSignIn: !credential, error: lastError };
    }).finally(() => { mintJob = undefined; });
    return mintJob;
  }

  function endFlow(flow, error) {
    if (pending !== flow) return;
    pending = undefined;
    lastError = error;
    if (error && !credential && state !== "revoked") state = "error";
  }

  function queuePoll(flow) {
    pollCancel = schedule(() => {
      const job = poll(flow).finally(() => polls.delete(job));
      polls.add(job);
      return job;
    }, Math.max(0, Math.min(flow.interval, flow.expires - now())));
  }

  async function revoke(secret) {
    const result = await post("disconnect", {}, secret, 5000).catch(() => null);
    return result?.status === 200 || result?.status === 401;
  }

  async function discard(secret) {
    if (!(await revoke(secret))) log("BeeZilla could not revoke a discarded device grant. Check Your servers on the BeeZilla website.");
  }

  async function poll(flow) {
    if (closed || pending !== flow) return;
    if (now() >= flow.expires) return endFlow(flow, EXPIRED);
    let result;
    try {
      result = await post("token", { device_code: flow.code }, undefined, Math.min(15_000, flow.expires - now()));
    } catch { /* no answer: result stays unset and is handled below */ }
    const body = result?.body;
    const issued = result?.status === 200 && deviceCredential(body.credential) ? body.credential : null;
    if (closed || pending !== flow || now() >= flow.expires) {
      if (issued) await discard(issued);
      if (!closed) endFlow(flow, EXPIRED);
      return;
    }
    if (issued) {
      // Finish any previous account mint before replacing the credential it
      // could revoke. Keep the flow pending until the runtime picked up the identity.
      await mintJob?.catch(() => {});
      if (closed || pending !== flow || now() >= flow.expires) {
        await discard(issued);
        if (!closed) endFlow(flow, EXPIRED);
        return;
      }
      let savedSecret;
      const encrypted = usableCipher(cipher);
      try {
        if (!encrypted && !allowPlaintextKeys) throw new Error();
        savedSecret = encrypted ? Buffer.from(cipher.encrypt(issued)).toString("base64") : issued;
      } catch {
        endFlow(flow, encryptionError(encrypted ? "the configured secret key failed" : cipher?.reason ?? "a usable secret key is unavailable"));
        await discard(issued);
        return;
      }
      try {
        const person = identity(body.account);
        mkdirSync(dataDir, { recursive: true, mode: 0o700 });
        writeAtomic(identityFile, JSON.stringify({ ...person, savedAt: new Date(now()).toISOString() }) + "\n", { mode: 0o600 });
        try {
          writeAtomic(file, JSON.stringify({ encrypted, account: person, credential: savedSecret }) + "\n", { mode: 0o600 });
        } catch (err) {
          // The token response is single-use. Restore the old identity if the
          // replacement credential could not be committed.
          if (account) writeAtomic(identityFile, JSON.stringify({ ...account, savedAt: new Date(now()).toISOString() }) + "\n", { mode: 0o600 });
          else rmSync(identityFile, { force: true });
          throw err;
        }
        credential = issued;
        unreadableCredential = false;
        account = person;
        tokens = {};
        activated = false;
        retry = 30_000;
        audit("account-connected");
        const minted = await mint({ force: true });
        endFlow(flow, minted.ok ? undefined : minted.error);
      } catch {
        endFlow(flow, "BeeZilla could not save the device sign-in. Check the state directory and try again.");
        log("BeeZilla could not save or apply the new account credential.");
        if (credential !== issued) await discard(issued);
      }
      return;
    }
    if (body?.error === "expired_token") return endFlow(flow, EXPIRED);
    if (body?.error === "access_denied") return endFlow(flow, "The account approval was denied. Start again to reconnect.");
    if (body?.error === "slow_down" || result?.status === 429) flow.interval += 5000;
    else if (result && result.status < 500 && body?.error !== "authorization_pending") {
      return endFlow(flow, "BeeZilla could not finish device sign-in. Start again to get a new code.");
    }
    queuePoll(flow);
  }

  function start() {
    if (closed || disconnectJob) return Promise.reject(new Error("BeeZilla is closing the current account connection. Try again shortly."));
    if (pending) return Promise.resolve({ ...pending.details });
    if (startJob) return startJob;
    const started = generation;
    startJob = (async () => {
      accountService();
      if (!usableCipher(cipher) && !allowPlaintextKeys) {
        throw new Error(encryptionError(cipher?.reason ?? "a usable secret key is unavailable"));
      }
      let result;
      try {
        result = await post("code", {
          client_name: printable(hostname), client_host: printable(publicHost || hostname), client_version: printable(version),
        });
      } catch { /* no answer: result stays unset and is handled below */ }
      if (started !== generation || closed) throw new Error("Device sign-in was cancelled. Start again to get a new code.");
      if (result?.status === 429) throw new Error("BeeZilla is receiving too many sign-in requests. Wait a minute and try again.");
      const body = result?.body;
      const verificationUri = webUrl(body?.verification_uri, allowHttp);
      const verificationUriComplete = webUrl(body?.verification_uri_complete, allowHttp);
      if (result?.status === 200 && (!verificationUri || !verificationUriComplete)) throw new Error(CLOUD_URL_ERROR);
      if (result?.status !== 200 || !deviceCode(body.device_code) || typeof body.user_code !== "string" ||
        !/^[A-Z0-9-]{1,32}$/i.test(body.user_code) ||
        !verificationUri || !verificationUriComplete || new URL(verificationUri).origin !== new URL(verificationUriComplete).origin ||
        !Number.isFinite(body.expires_in) || body.expires_in <= 0 || !Number.isFinite(body.interval) || body.interval < 1) {
        throw new Error("BeeZilla could not get a sign-in code. Check the account service and try again.");
      }
      const expires = now() + Math.min(600, body.expires_in) * 1000;
      const details = { userCode: body.user_code, verificationUri, verificationUriComplete, expiresAt: new Date(expires).toISOString() };
      lastError = undefined;
      pending = { code: body.device_code, expires, interval: body.interval * 1000, details };
      queuePoll(pending);
      return { ...details };
    })().catch((err) => {
      if (started === generation && !closed) {
        lastError = err.message;
        if (!credential) state = "error";
      }
      throw err;
    }).finally(() => { startJob = undefined; });
    return startJob;
  }

  function disconnect() {
    if (disconnectJob) return disconnectJob;
    disconnectJob = (async () => {
      generation++;
      pollCancel?.();
      pending = undefined;
      const active = credential;
      const canConfirmRemoteState = !unreadableCredential;
      forget("none");
      reconnect = false;
      unreadableCredential = false;
      lastError = undefined;
      await mintJob?.catch(() => {});
      const revocation = active ? revoke(active) : Promise.resolve(canConfirmRemoteState);
      audit("account-disconnected");
      const changes = await onChange("disconnected");
      const cloudDisconnected = await revocation;
      if (!cloudDisconnected) log("BeeZilla disconnected locally but could not revoke the cloud grant. Use the account's Your servers page to revoke it.");
      return { ...changes, identityDeleted: true, cloudDisconnected };
    })().finally(() => { disconnectJob = undefined; });
    return disconnectJob;
  }

  return { start, status, mint, disconnect, getToken, allowHttp, needsSignIn: () => reconnect, hasCredential: () => Boolean(credential), close() {
    closed = true;
    generation++;
    lifetime.abort();
    pending = undefined;
    pollCancel?.();
    mintCancel?.();
    expiryCancel?.();
    return Promise.allSettled(polls);
  } };
}
