/**
 * "Connect your BeeZilla account" — how a desktop install gets OUR inference.
 *
 * The cloud already issues the credential (POST /api/inference-token): a short-lived,
 * inference-scoped token minted for the signed-in owner. This module is the desktop
 * half: sign in on OUR site inside a window, then ask that window for the token and
 * hand it to the credential store.
 *
 * Two rules shape it:
 *
 *  1. The embedded password flow fetches inside the cloud page. For an email
 *     link the external browser approves a device instead. Neither copies cookies.
 *  2. Electron-free on purpose. `connectAccount()` takes the things it needs — open a
 *     URL, evaluate JS in it, close it — so the whole contract is testable without a
 *     display, and main.mjs stays a thin shell over it.
 */

// The consumer host serves /buzzy/login and both same-origin capability mints.
export const CONNECT_PATH = "/buzzy/login";

/** What we ask the cloud page to do. Kept as one string so it is auditable. */
export const MINT_SCRIPT = `(async () => {
  try {
    const res = await fetch("/api/inference-token", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    // Read the TEXT first: a host that answers a redirect or an HTML page (the
    // consumer domain does exactly that for a path it does not own) used to surface
    // as "the window returned something unreadable" with no way to tell what was
    // reached. The origin travels with the answer for the same reason.
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { ok: false, error: "not JSON from " + location.origin + ": " + text.slice(0, 120).replace(/\\s+/g, " ") };
    }
    return JSON.stringify({ status: res.status, body, origin: location.origin, url: location.href });
  } catch (err) {
    return JSON.stringify({
      status: 0,
      body: { ok: false, error: String(err && err.message || err) },
      origin: location.origin,
      url: location.href,
    });
  }
})()`;

/**
 * Who signed in. The desktop's own identity is a synthetic single row
 * (`owner@beezilla.local`), which reads as "the app doesn't know me" right after a
 * user signed in with their real account. The account is right there in the page
 * we already have open, so read it and let the local owner adopt the name/email.
 * Best-effort: a failure here must never fail the connect.
 */
export const PROFILE_SCRIPT = `(async () => {
  try {
    const res = await fetch("/api/auth/get-session", { credentials: "include" });
    const body = await res.json().catch(() => ({}));
    const user = body && body.user ? body.user : null;
    return JSON.stringify({ status: res.status, user: user ? { name: user.name || "", email: user.email || "" } : null });
  } catch (err) {
    return JSON.stringify({ status: 0, user: null, error: String(err && err.message || err) });
  }
})()`;

/**
 * The search half. Separate call because our search quota is a different capability
 * and the deployment may not have it yet — a 503 here must not fail the sign-in.
 */
export const SEARCH_MINT_SCRIPT = `(async () => {
  try {
    const res = await fetch("/api/search-token", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const body = await res.json().catch(() => ({}));
    return JSON.stringify({ status: res.status, body });
  } catch (err) {
    return JSON.stringify({ status: 0, body: { ok: false, error: String(err && err.message || err) } });
  }
})()`;

// Keep the explicit BZ_CLOUD_URL override for embedded staging/test installs.
export const DEFAULT_CLOUD_URL = "https://beezilla.net";

/**
 * Network failures read very differently from credential failures, and the user-facing
 * answer is different too: "check your connection, or use your own key" — not an
 * Electron error string, and definitely not a 180-second wait on a blank window.
 */
const UNREACHABLE = /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_INTERNET_DISCONNECTED|ERR_ADDRESS_UNREACHABLE|ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i;

export function isUnreachable(error) {
  return UNREACHABLE.test(String(error?.message ?? error ?? ""));
}

const unreachableMessage = (base) =>
  `could not reach BeeZilla at ${base.replace(/^https?:\/\//, "")} — check your connection and try again, or use your own API key in the meantime`;

export function cloudBaseUrl(raw = process.env.BZ_CLOUD_URL || DEFAULT_CLOUD_URL) {
  const value = (raw ?? "").trim().replace(/\/+$/, "");
  if (!value) return "";
  if (!/^https?:\/\//i.test(value)) throw new Error(`the BeeZilla URL must be http(s), got ${value.slice(0, 40)}`);
  return value;
}

/** Turn the page's answer into an outcome. Pure, so it is testable on its own. */
/**
 * @param {unknown} raw
 * @returns {{ok: boolean, token?: string, expiresAt?: string, baseUrl?: string, model?: string, error?: string, needsSignIn?: boolean}}
 */
/**
 * Search is optional: whatever goes wrong here, inference already works.
 * @param {unknown} raw
 * @returns {{ok: boolean, token?: string, expiresAt?: string, endpoint?: string, notDeployed?: boolean, error?: string}}
 */
export function interpretSearchMintResult(raw) {
  let parsed = null;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return { ok: false, error: "the BeeZilla window returned something unreadable" };
  }
  const status = Number(parsed?.status ?? 0);
  const body = parsed?.body ?? {};
  if (status === 503 || body.code === "not_configured") {
    return { ok: false, notDeployed: true, error: "BeeZilla search is not enabled on this deployment yet" };
  }
  if (status >= 200 && status < 300 && body.ok !== false && body.token) {
    return { ok: true, token: body.token, expiresAt: body.expiresAt, endpoint: body.endpoint };
  }
  return { ok: false, error: body.error || `the BeeZilla window answered ${status || "nothing"}` };
}

export function interpretMintResult(raw) {
  let parsed = null;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return { ok: false, error: "the BeeZilla window returned something unreadable" };
  }
  const status = Number(parsed?.status ?? 0);
  const body = parsed?.body ?? {};
  const origin = typeof parsed?.origin === "string" ? parsed.origin : null;

  if (status === 401 || body.code === "unauthenticated") {
    return { ok: false, needsSignIn: true, origin, error: "sign in to your BeeZilla account to use BeeZilla inference" };
  }
  if (status === 503 || body.code === "not_configured") {
    // Configuration problem on our side — do not blame the user's account.
    return { ok: false, origin, error: String(body.error ?? "BeeZilla inference is not available on this deployment yet") };
  }
  if (status !== 200 || body.ok !== true || typeof body.token !== "string" || !body.token) {
    return { ok: false, origin, error: String(body.error ?? `BeeZilla answered ${status || "nothing"}`) };
  }
  return {
    ok: true,
    token: body.token,
    expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : undefined,
    baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
    model: typeof body.model === "string" ? body.model : undefined,
    origin,
  };
}

/**
 * The whole flow: open our site, ask for a token, always close the window.
 * A failure to close must not swallow the result — the token matters more than a
 * leaked window, and main.mjs's process exit cleans up anyway.
 */
/**
 * @param {{open: (url: string) => Promise<void>, evaluate: (script: string) => Promise<unknown>, close: () => Promise<void>|void, isOpen?: () => boolean, baseUrl?: string, signInDeadlineMs?: number, pollMs?: number}} deps
 * @returns {Promise<{ok: boolean, token?: string, expiresAt?: string, baseUrl?: string, model?: string, error?: string, needsSignIn?: boolean}>}
 */
export async function connectAccount(deps) {
  let base;
  try {
    base = deps.baseUrl ?? cloudBaseUrl();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (!base) {
    return { ok: false, error: "no BeeZilla account server is configured (set BZ_CLOUD_URL)" };
  }

  try {
    await deps.open(`${base}${CONNECT_PATH}`);
  } catch (err) {
    // The likely case for a shipped app: the host does not resolve yet, or the user is
    // offline. Say that in words a non-technical user can act on, and stop.
    if (isUnreachable(err)) return { ok: false, unreachable: true, error: unreachableMessage(base) };
    return { ok: false, error: `could not open the BeeZilla window: ${err instanceof Error ? err.message : err}` };
  }

  let outcome;
  let search = null;
  const baseOrigin = (() => {
    try {
      return new URL(base).origin;
    } catch {
      return base;
    }
  })();
  // A mint is only valid on the origin whose cookie it rode. When the sign-in page
  // navigates somewhere else (the console 301s its BeeZilla pages to the product
  // domain since the 19 Nov split), the fetch runs on the wrong host, and the only
  // honest answer is to name both hosts rather than report "unreadable".
  const offOrigin = (result) =>
    result && !result.ok && result.origin && result.origin !== baseOrigin
      ? {
          ...result,
          offOrigin: true,
          needsSignIn: false,
          error: `the sign-in window left ${baseOrigin} for ${result.origin}; the app mints from ${baseOrigin}. Set BZ_CLOUD_URL to the host that serves BeeZilla sign-in. (${result.error})`,
        }
      : result;
  try {
    try {
      outcome = offOrigin(interpretMintResult(await deps.evaluate(MINT_SCRIPT)));
    } catch (err) {
      if (isUnreachable(err)) return { ok: false, unreachable: true, error: unreachableMessage(base) };
      throw err;
    }

    // A first visit is usually signed OUT. Rather than making the user find the
    // "connect" menu item again, keep the window open and watch for the sign-in to
    // land. The user closes the window to give up.
    const deadline = Date.now() + (deps.signInDeadlineMs ?? 180_000);
    const pollMs = deps.pollMs ?? 2_000;
    while (!outcome.ok && outcome.needsSignIn && Date.now() < deadline) {
      if (deps.isOpen && !deps.isOpen()) break;
      await new Promise((r) => setTimeout(r, pollMs));
      if (deps.isOpen && !deps.isOpen()) break;
      try {
        outcome = offOrigin(interpretMintResult(await deps.evaluate(MINT_SCRIPT)));
      } catch (err) {
        if (isUnreachable(err)) {
          return { ok: false, unreachable: true, error: unreachableMessage(base) };
        }
        break; // the window went away mid-poll
      }
    }

    // Inference is in hand; now the search half. It runs while the window is still
    // open (the session lives there), and its problems never undo the sign-in.
    if (outcome?.ok) {
      try {
        search = interpretSearchMintResult(await deps.evaluate(SEARCH_MINT_SCRIPT));
      } catch (err) {
        search = { ok: false, error: `search token: ${err instanceof Error ? err.message : err}` };
      }
      // Same window, same session: who is this? Adopted by the local owner row.
      try {
        const raw = await deps.evaluate(PROFILE_SCRIPT);
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (parsed?.user?.email) outcome.account = { name: parsed.user.name || "", email: parsed.user.email };
      } catch {
        /* identity is a nicety, not a requirement */
      }
    }
  } catch (err) {
    outcome = { ok: false, error: `could not reach BeeZilla: ${err instanceof Error ? err.message : err}` };
  } finally {
    try {
      await deps.close();
    } catch {
      /* window cleanup is best-effort */
    }
  }
  return { ...outcome, search };
}

// The email link opens in the person's ordinary browser, which does not
// share Electron's cookies. Use BeeZilla's existing, user-approved device
// grant. Only the display code leaves this process. The grant stays in RAM
// for short-lived capability refreshes and is revoked on sign-out or quit.
export function browserSignIn({
  request = globalThis.fetch,
  sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now,
} = {}) {
  let grant = null;
  let generation = 0;
  const cancelled = { ok: false, cancelled: true, error: "Sign-in cancelled." };
  const again = { ok: false, needsSignIn: true, error: "Open Connect to sign in to BeeZilla again." };
  const unavailable = { ok: false, error: "Could not reach BeeZilla. Check your connection and try again." };

  // No server-supplied link, redirected request or renderer-chosen host.
  async function post(route, body, authorization) {
    const response = await request(DEFAULT_CLOUD_URL + "/api/device/" + route, {
      method: "POST", redirect: "error", credentials: "omit",
      headers: {
        "content-type": "application/json",
        ...(authorization ? { authorization: "Bearer " + authorization } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(route === "disconnect" ? 2500 : 12000),
    });
    return { status: response.status, data: await response.json() };
  }

  async function revoke(value) {
    if (!value) return true;
    try {
      const { status } = await post("disconnect", {}, value);
      return status === 200 || status === 401;
    } catch { return false; }
  }

  async function mint(value) {
    const { status, data } = await post("mint", { scopes: ["inference", "search"] }, value);
    if (status === 401) return again;
    if (status !== 200 || data?.ok !== true || !data.account?.email || !data.inference?.ok) {
      return { ok: false, error: "BeeZilla could not connect this account to inference. Try again." };
    }
    const result = interpretMintResult({ status, body: data.inference });
    if (!result.ok) return { ok: false, error: "BeeZilla did not finish signing in. Try again." };
    return {
      ...result,
      account: { name: data.account.name || "", email: data.account.email },
      search: data.search?.ok ? interpretSearchMintResult({ status, body: data.search })
        : { ok: false, notDeployed: true },
    };
  }

  return {
    get active() { return Boolean(grant); },
    async disconnect() {
      generation++;
      const old = grant;
      grant = null;
      return revoke(old);
    },
    async refresh() {
      if (!grant) return again;
      const current = grant;
      try {
        const result = await mint(current);
        if (current !== grant) return cancelled;
        if (result.needsSignIn) grant = null;
        return result;
      } catch { return unavailable; }
    },
    async connect({ version, show, open, isOpen, close }) {
      const attempt = ++generation;
      const stopped = () => attempt !== generation || !isOpen();
      let pending;
      try {
        const started = now();
        const { status, data } = await post("code", {
          client_name: "BeeZilla desktop", client_host: "Local computer", client_version: version,
        });
        if (attempt !== generation) return cancelled;
        if (status === 429) return { ok: false, error: "Too many connection requests. Wait a moment and try again." };
        if (status !== 200 || !/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/.test(data?.user_code)
            || typeof data.device_code !== "string" || !data.device_code
            || !Number.isFinite(data.expires_in) || !Number.isFinite(data.interval)) {
          return { ok: false, error: "Browser sign-in is unavailable. Try again or use your password." };
        }
        const deadline = started + Math.min(600, data.expires_in) * 1000;
        let delay = Math.max(5, data.interval) * 1000;
        await show(data.user_code);
        if (stopped()) return cancelled;
        const login = new URL(CONNECT_PATH, DEFAULT_CLOUD_URL);
        login.searchParams.set("next", "/buzzy/device?code=" + data.user_code);
        await open(login.href);
        while (now() + delay < deadline) {
          await sleep(delay);
          if (stopped()) return cancelled;
          if (now() >= deadline) break;
          const poll = await post("token", { device_code: data.device_code });
          if (poll.status === 400 && poll.data?.error === "authorization_pending") continue;
          if (poll.status === 400 && poll.data?.error === "slow_down") { delay += 5000; continue; }
          if (poll.status === 400 && poll.data?.error === "access_denied") {
            return { ok: false, error: "You declined the connection in your browser." };
          }
          if (poll.status === 400 && poll.data?.error === "expired_token") break;
          if (poll.status >= 500) return unavailable;
          if (poll.status !== 200 || typeof poll.data?.credential !== "string" || !poll.data.credential) {
            return { ok: false, error: "BeeZilla could not confirm this sign-in. Open Connect to try again." };
          }
          pending = poll.data.credential;
          if (stopped()) return cancelled;
          const result = await mint(pending);
          if (stopped()) return cancelled;
          if (!result.ok) return result;
          const old = grant;
          grant = pending;
          pending = null;
          if (old) await revoke(old);
          return attempt === generation ? result : cancelled;
        }
        return { ok: false, error: "This connection code expired. Open Connect to get a new one." };
      } catch {
        return attempt === generation ? unavailable : cancelled;
      } finally {
        close();
        if (pending) await revoke(pending);
      }
    },
  };
}
