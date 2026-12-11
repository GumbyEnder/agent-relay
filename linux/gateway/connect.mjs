import { hostname as machineHostname } from "node:os";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { cloudBaseUrl } from "../../desktop/connect.mjs";
import { readRegular, writeAtomic } from "../cli/system.mjs";

const SCOPES = ["inference", "search", "music"];
const RECONNECT = "Sign in to your BeeZilla account to continue.";
const EXPIRED = "The sign-in code expired. Start again to get a new code.";
const printable = (value) => String(value ?? "").replace(/[^\x20-\x7e]/g, " ").trim().slice(0, 80);
const identityText = (value) => typeof value === "string"
  ? value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ").replace(/</g, "‹").replace(/>/g, "›").trim().slice(0, 320) : "";
// Talk also renders the local owner in an HTML menu. Keep account text from
// becoming markup when it adopts the cloud identity.
const identity = (account) => ({ name: identityText(account?.name), email: identityText(account?.email) });
const deviceCode = (value) => typeof value === "string" && /^[\w.-]{1,512}$/.test(value);
const deviceCredential = (value) => deviceCode(value) && /^bzd_[\w-]+$/.test(value);

function webUrl(value) {
  const url = typeof value === "string" && URL.parse(value);
  if (!url || url.username || url.password || url.hash) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" &&
    ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) return null;
  return url.href;
}

function capability(value, scope, at) {
  const url = webUrl(scope === "inference" ? value?.baseUrl : value?.endpoint);
  const seconds = Number(value?.expiresInSeconds);
  const stated = Date.parse(value?.expiresAt);
  const duration = seconds > 0 ? seconds * 1000 : stated - at;
  const expiresAt = Math.min(at + 3_600_000, at + duration, Number.isFinite(stated) ? stated : Infinity);
  if (value?.ok !== true || !url || typeof value.token !== "string" ||
    !/^[\w.-]{1,4096}$/.test(value.token) || !(expiresAt > at)) return null;
  return { token: value.token, url, expiresAt, model: printable(value.model).replace(/[<>]/g, "") };
}

function scheduleTimer(fn, ms) {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

export { cloudBaseUrl };

export function createConnect({
  cloudUrl, stateDir, dataDir = join(dirname(stateDir), "data"), cipher,
  version, hostname = machineHostname(), publicHost, log = () => {}, audit = () => {},
  fetch: request = globalThis.fetch, now = Date.now, onChange = () => {}, schedule = scheduleTimer,
}) {
  const file = join(stateDir, "device.json");
  const identityFile = join(dataDir, "identity.json");
  let credential, account, pending, lastError, state = "none", tokens = {}, activated = false;
  let startJob, mintJob, disconnectJob, pollCancel, mintCancel;
  let retry = 30_000, nextMint = 0, generation = 0;
  let closed = false;
  let unreadableCredential = false;
  const lifetime = new AbortController();
  try {
    const saved = JSON.parse(readRegular(file));
    const secret = saved.encrypted ? cipher?.decrypt?.(Buffer.from(saved.credential, "base64")) : saved.credential;
    if (!deviceCredential(secret)) throw new Error();
    credential = secret;
    account = identity(saved.account);
    state = "connected";
  } catch (err) {
    if (err.code !== "ENOENT") {
      unreadableCredential = true;
      state = "error";
      lastError = "BeeZilla could not open the saved account credential. Check the secret key file or reconnect.";
      log(lastError);
    }
  }

  async function post(action, body, secret, timeout = 15_000) {
    const response = await request(cloudBaseUrl(cloudUrl) + "/api/device/" + action, {
      method: "POST", redirect: "error",
      headers: { "content-type": "application/json", ...(secret ? { authorization: "Bearer " + secret } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout)]),
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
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
    rmSync(file, { force: true });
    rmSync(identityFile, { force: true });
  }

  async function mintOnce() {
    const active = credential;
    let result;
    try { result = await post("mint", { scopes: SCOPES }, active); } catch {}
    if (credential !== active || closed) return { ok: false, needsSignIn: true, error: RECONNECT };
    if (result?.status === 401 && result.body.code === "device_revoked") {
      forget("revoked");
      lastError = "This device's BeeZilla access was revoked. Sign in again to reconnect.";
      audit("account-revoked");
      log(lastError);
      return { ok: false, needsSignIn: true, error: lastError };
    }
    const at = now();
    const fresh = {};
    if (result?.status === 200 && result.body.ok === true) {
      for (const scope of SCOPES) {
        const token = capability(result.body[scope], scope, at);
        if (token?.expiresAt > now()) fresh[scope] = token;
      }
    }
    if (!fresh.inference) {
      lastError = "BeeZilla could not refresh account access. It will try again shortly.";
      if (!getToken("inference")) state = "error";
      log(lastError);
      queueMint(retry);
      retry = Math.min(retry * 2, 600_000);
      return { ok: false, needsSignIn: false, error: lastError };
    }
    tokens = fresh;
    if (!activated) {
      try {
        await onChange("ready");
      } catch {
        if (credential !== active || closed) return { ok: false, needsSignIn: true, error: RECONNECT };
        lastError = "Account access was saved but BeeZilla could not apply it. Check the service log.";
        state = "error";
        log(lastError);
        queueMint(retry);
        retry = Math.min(retry * 2, 600_000);
        return { ok: false, needsSignIn: false, error: lastError };
      }
      if (credential !== active || closed) return { ok: false, needsSignIn: true, error: RECONNECT };
      activated = true;
    }
    state = "connected";
    lastError = undefined;
    retry = 30_000;
    const shortest = Math.min(...Object.values(fresh).map((token) => token.expiresAt));
    queueMint(Math.max(at + 60_000, at + (shortest - at) * 0.8) - now());
    return { ok: true, expiresAt: new Date(shortest).toISOString() };
  }

  function mint({ scheduled = false, force = false } = {}) {
    if (!credential || closed) return Promise.resolve({ ok: false, needsSignIn: true, error: lastError ?? RECONNECT });
    if (mintJob) return mintJob;
    // A manual refresh can recover an expired turn, but repeated clicks must
    // not defeat the successful mint interval or the cloud failure backoff.
    if (!force && !scheduled && now() < nextMint) {
      return Promise.resolve(lastError
        ? { ok: false, needsSignIn: false, error: lastError }
        : { ok: true, expiresAt: status().tokensExpireAt });
    }
    mintCancel?.();
    mintJob = mintOnce().catch(() => {
      lastError = "BeeZilla could not update the local account state. Check the state directory and service log.";
      log(lastError);
      if (credential) {
        queueMint(retry);
        retry = Math.min(retry * 2, 600_000);
      }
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
    pollCancel = schedule(() => poll(flow), Math.max(0, Math.min(flow.interval, flow.expires - now())));
  }

  async function poll(flow) {
    if (closed || pending !== flow) return;
    if (now() >= flow.expires) return endFlow(flow, EXPIRED);
    let result;
    try {
      result = await post("token", { device_code: flow.code }, undefined, Math.min(15_000, flow.expires - now()));
    } catch {}
    if (closed || pending !== flow) return;
    if (now() >= flow.expires) return endFlow(flow, EXPIRED);
    const body = result?.body;
    if (result?.status === 200 && deviceCredential(body.credential)) {
      // Finish any previous account mint before replacing the credential it
      // could revoke. Keep the flow pending until the runtime picked up the identity.
      await mintJob?.catch(() => {});
      if (closed || pending !== flow) return;
      try {
        const person = identity(body.account);
        const encrypted = typeof cipher?.encrypt === "function";
        mkdirSync(dataDir, { recursive: true, mode: 0o700 });
        writeAtomic(identityFile, JSON.stringify({ ...person, savedAt: new Date(now()).toISOString() }) + "\n", { mode: 0o600 });
        try {
          writeAtomic(file, JSON.stringify({ encrypted, account: person,
            credential: encrypted ? cipher.encrypt(body.credential).toString("base64") : body.credential,
          }) + "\n", { mode: 0o600 });
        } catch (err) {
          // The token response is single-use. Restore the old identity if the
          // replacement credential could not be committed.
          if (account) writeAtomic(identityFile, JSON.stringify({ ...account, savedAt: new Date(now()).toISOString() }) + "\n", { mode: 0o600 });
          else rmSync(identityFile, { force: true });
          throw err;
        }
        credential = body.credential;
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
      let result;
      try {
        result = await post("code", {
          client_name: printable(hostname), client_host: printable(publicHost || hostname), client_version: printable(version),
        });
      } catch {}
      if (started !== generation || closed) throw new Error("Device sign-in was cancelled. Start again to get a new code.");
      if (result?.status === 429) throw new Error("BeeZilla is receiving too many sign-in requests. Wait a minute and try again.");
      const body = result?.body;
      const verificationUri = webUrl(body?.verification_uri);
      const verificationUriComplete = webUrl(body?.verification_uri_complete);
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
      unreadableCredential = false;
      lastError = undefined;
      await mintJob?.catch(() => {});
      const revocation = active ? post("disconnect", {}, active)
        .then(({ status }) => status === 200 || status === 401, () => false) : Promise.resolve(canConfirmRemoteState);
      audit("account-disconnected");
      const changes = await onChange("disconnected");
      const cloudDisconnected = await revocation;
      if (!cloudDisconnected) log("BeeZilla disconnected locally but could not revoke the cloud grant. Use the account's Your servers page to revoke it.");
      return { ...changes, identityDeleted: true, cloudDisconnected };
    })().finally(() => { disconnectJob = undefined; });
    return disconnectJob;
  }

  return { start, status, mint, disconnect, getToken, hasCredential: () => Boolean(credential), close() {
    closed = true;
    generation++;
    lifetime.abort();
    pending = undefined;
    pollCancel?.();
    mintCancel?.();
  } };
}
