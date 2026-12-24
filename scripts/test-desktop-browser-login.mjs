// Run with node --test scripts/test-desktop-browser-login.mjs. No network or real accounts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  browserSignIn, connectAccount, CONNECT_PATH, DEFAULT_CLOUD_URL, MINT_SCRIPT, SEARCH_MINT_SCRIPT,
} from "../desktop/connect.mjs";

const hostedFixture = process.env.BZ_HOSTED_LOGIN_FIXTURE;
const origin = "https://beezilla.net";
const display = "BCDF-GHJK";
const next = "/buzzy/device?code=" + display;
const login = origin + "/buzzy/login?next=" + encodeURIComponent(next);
const account = { name: "Fixture", email: "fixture@example.invalid" };
const inference = { ok: true, token: "fixture-short", expiresAt: "2030-01-01T00:00:00Z", baseUrl: origin + "/api/inference" };
const reply = (status, body) => Response.json(body, { status });
const settle = () => new Promise(resolve => setImmediate(resolve));

// Run the real inline form handlers, including their same-origin fetch calls.
async function loginForm(url, answer) {
  const html = readFileSync(hostedFixture, "utf8");
  const nodes = new Map();
  function element(tag = "") {
    const classes = new Set((tag.match(/class="([^"]+)"/)?.[1] || "").split(" "));
    const handlers = {};
    return {
      value: "", disabled: false, focus() {}, appendChild() {}, setAttribute() {},
      addEventListener(event, fn) { handlers[event] = fn; },
      fire(event) { handlers[event]({ preventDefault() {} }); },
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
        toggle: (c, on) => on ? classes.add(c) : classes.delete(c) },
    };
  }
  for (const match of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) nodes.set(match[1], element(match[0]));
  const get = id => nodes.get(id);
  const location = new URL(url);
  const calls = [];
  let destination;
  location.replace = path => { destination = path; };
  const fetch = async (path, options) => {
    const payload = options.body && JSON.parse(options.body);
    calls.push([path, payload]);
    assert.equal(options.credentials, "same-origin");
    return answer(path, payload);
  };
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    document: { getElementById: get, createElement: () => element(), createTextNode: String },
    window: { location }, location, URL, URLSearchParams, setTimeout, clearTimeout, fetch,
  });
  await settle();
  return { get, calls, destination: () => destination };
}

function fixture(polls, mint = () => reply(200, { ok: true, account, inference })) {
  let now = 0, visible = false;
  const urls = [], codes = [], calls = [], waits = [];
  const session = browserSignIn({
    now: () => now, sleep: async ms => { waits.push(ms); now += ms; },
    request: async (url, options) => {
      assert.equal(new URL(url).origin, origin);
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      const route = new URL(url).pathname.split("/").pop();
      const body = JSON.parse(options.body);
      calls.push(route);
      if (route === "code") return reply(200, {
        user_code: display, device_code: "fixture-private", interval: 5, expires_in: 600,
      });
      if (route === "token") {
        assert.deepEqual(body, { device_code: "fixture-private" });
        const state = polls.shift();
        if (state instanceof Response) return state;
        return state === "approved" ? reply(200, { credential: "fixture-grant" }) : reply(400, { error: state });
      }
      assert.equal(options.headers.authorization, "Bearer fixture-grant");
      if (route === "disconnect") return reply(200, { ok: true });
      assert.equal(route, "mint");
      assert.deepEqual(body.scopes, ["inference", "search"]);
      return mint();
    },
  });
  const view = {
    version: "fixture", show: code => { codes.push(code); visible = true; }, open: url => urls.push(url),
    isOpen: () => visible, close: () => { visible = false; },
  };
  return { session, view, urls, codes, calls, waits };
}

test("the password method still mints on the BeeZilla consumer page", async () => {
  assert.equal(DEFAULT_CLOUD_URL, origin);
  assert.equal(CONNECT_PATH, "/buzzy/login");
  let opened;
  const result = await connectAccount({
    baseUrl: origin, open: url => { opened = url; }, close() {},
    evaluate: script => script === MINT_SCRIPT ? { status: 200, body: inference, origin }
      : script === SEARCH_MINT_SCRIPT ? { status: 503 } : { user: account },
  });
  assert.equal(opened, origin + "/buzzy/login");
  assert.equal(result.ok, true);
  assert.deepEqual(result.account, account);
});

test("email alone returns to browser approval, then an approved device connects and renews", async () => {
  const f = fixture(["authorization_pending", "slow_down", "approved"]);
  const result = await f.session.connect({ ...f.view, open: async url => {
    f.view.open(url);
    if (!hostedFixture) return; // Browser-page checks live in the hosted companion patch.
    const form = await loginForm(url, path => path.endsWith("get-session") ? reply(200, null) : reply(200, {}));
    assert.equal(form.get("forgot").classList.contains("hidden"), false);
    form.get("email").value = account.email;
    form.get("forgot").fire("click");
    await settle();
    assert.deepEqual(form.calls.map(([path]) => path), ["/api/auth/get-session", "/api/auth/sign-in/magic-link"]);
    const payload = form.calls.at(-1)[1];
    assert.equal(payload.email, account.email);
    assert.equal(payload.callbackURL, next);
    assert.equal(payload.newUserCallbackURL, next);
    assert.equal(form.destination(), undefined);
    assert.equal(form.get("sent").classList.contains("hidden"), false);
  } });
  assert.deepEqual(f.codes, [display]);
  assert.deepEqual(f.urls, [login]);
  assert.deepEqual(f.waits, [5000, 5000, 10000]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.account, account);
  assert.equal(result.token, inference.token);
  assert.equal(result.search.notDeployed, true);
  assert.equal(JSON.stringify(result).includes("fixture-grant"), false);
  assert.equal(f.view.isOpen(), false);
  assert.equal((await f.session.refresh()).ok, true);
  assert.equal(await f.session.disconnect(), true);
  assert.equal((await f.session.refresh()).needsSignIn, true);
  assert.deepEqual(f.calls, ["code", "token", "token", "token", "mint", "mint", "disconnect"]);
});

test("a verified browser user without a password can continue without creating one", { skip: !hostedFixture }, async () => {
  const form = await loginForm(origin + "/buzzy/login?step=password", path =>
    path.endsWith("get-session") ? reply(200, { user: account, session: {} }) : reply(200, { hasPassword: false }));
  assert.equal(form.get("setForm").classList.contains("hidden"), false);
  assert.equal(form.get("notNow").classList.contains("hidden"), false);
  form.get("notNow").fire("click");
  assert.equal(form.destination(), "/buzzy/talk");
  assert.equal(form.calls.length, 2);
});

test("a link landing without a verified session remains on the email screen", { skip: !hostedFixture }, async () => {
  const form = await loginForm(origin + "/buzzy/login?step=password", () => reply(401, {}));
  assert.equal(form.get("setForm").classList.contains("hidden"), true);
  assert.equal(form.destination(), undefined);
});

test("password form still accepts the existing sign-in method", { skip: !hostedFixture }, async () => {
  const form = await loginForm(origin + "/buzzy/login", path => path.endsWith("lookup")
    ? reply(200, { hasPassword: true }) : reply(200, {}));
  form.get("email").value = account.email;
  form.get("form").fire("submit");
  await settle();
  assert.equal(form.get("passwordRow").classList.contains("hidden"), false);
  form.get("password").value = "fixture-only";
  form.get("form").fire("submit");
  await settle();
  assert.equal(form.calls.at(-1)[0], "/api/auth/sign-in/email");
  assert.equal(form.destination(), "/buzzy/talk");
});

for (const state of ["access_denied", "expired_token"]) {
  test(state + " never signs the desktop in", async () => {
    const f = fixture([state]);
    assert.equal((await f.session.connect(f.view)).ok, false);
    assert.equal(f.session.active, false);
    assert.deepEqual(f.calls, ["code", "token"]);
  });
}

test("closing the comparison window cancels the attempt", async () => {
  const f = fixture([]);
  assert.equal((await f.session.connect({ ...f.view, open: f.view.close })).cancelled, true);
  assert.deepEqual(f.calls, ["code"]);
});

test("an approval with no working capabilities is revoked, not presented as signed in", async () => {
  const f = fixture(["approved"], () => reply(503, {}));
  assert.equal((await f.session.connect(f.view)).ok, false);
  assert.equal(f.session.active, false);
  assert.deepEqual(f.calls, ["code", "token", "mint", "disconnect"]);
});

test("a revoked grant cannot renew and a fresh process has no browser grant", async () => {
  let first = true;
  const f = fixture(["approved"], () => {
    if (!first) return reply(401, { ok: false, code: "device_revoked" });
    first = false;
    return reply(200, { ok: true, account, inference });
  });
  assert.equal((await f.session.connect(f.view)).ok, true);
  assert.equal((await f.session.refresh()).needsSignIn, true);
  assert.equal(f.session.active, false);
  assert.equal((await browserSignIn().refresh()).needsSignIn, true);
});

test("native sign-out revokes before clearing the local connection; quitting revokes too", async () => {
  const source = readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8");
  const logout = source.slice(source.indexOf("async function signOutManagedAccount()"), source.indexOf("async function openSettings()"));
  const quit = source.slice(source.indexOf("let quitting = false;"), source.indexOf('app.on("window-all-closed"'));
  const actions = [];
  let beforeQuit;
  const context = {
    browserSession: { disconnect: async () => { actions.push("revoke"); return true; } },
    settingsHandlers: { signOut: async () => { actions.push("clear"); return { cleared: true }; } },
    onlyInstance: true, process: { env: {} }, identityFile: () => "fixture", rmSync() {}, logLine() {},
    supervisor: { stop: async () => actions.push("stop") },
    app: { on: (name, listener) => { if (name === "before-quit") beforeQuit = listener; },
      exit: () => actions.push("exit") },
  };
  const signOut = runInNewContext(logout + "\n" + quit + "\nsignOutManagedAccount", context);
  assert.equal((await signOut()).ok, true);
  assert.deepEqual(actions, ["revoke", "clear"]);
  await beforeQuit({ preventDefault() {} });
  assert.deepEqual(actions, ["revoke", "clear", "stop", "revoke", "exit"]);
});

for (const [name, first, expected] of [
  ["service failure", reply(503, { error: "not_configured" }), /could not reach beezilla/i],
  ["malformed approval", reply(200, { ok: true }), /could not confirm this sign-in/i],
]) {
  test(name + " is not called expiry, and Connect can be reopened", async () => {
    const f = fixture([first, "approved"]);
    const result = await f.session.connect(f.view);
    assert.equal(result.ok, false);
    assert.match(result.error, expected);
    assert.doesNotMatch(result.error, /expired/i);
    assert.deepEqual(f.waits, [5000]);
    assert.deepEqual(f.calls, ["code", "token"]);
    assert.equal(f.view.isOpen(), false);
    assert.equal(f.session.active, false);
    assert.equal((await f.session.connect(f.view)).ok, true);
    assert.equal(f.session.active, true);
  });
}
