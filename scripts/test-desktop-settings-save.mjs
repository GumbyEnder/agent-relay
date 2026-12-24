// Run: node --test scripts/test-desktop-settings-save.mjs
// Real Settings renderer, in-memory DOM and local bridge. No keys, disk writes,
// network, Electron or actual engine restarts are required for these regressions.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../public/buzzy/settings.html", import.meta.url), "utf8");
const code = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const tick = () => new Promise((done) => setImmediate(done));
const own = { provider: "byok", key: "masked", model: "original", baseUrl: "" };
const account = { provider: "beezilla", key: "masked" };
const ok = (data) => ({ ok: true, data });
const saved = (status, restarted = true) => ok({ saved: {}, status, restarted, started: false });

async function page(state = {}, overrides = {}) {
  const nodes = {};
  const body = { id: "body" }, documentElement = { id: "html" };
  let activeElement = body;
  const focusListeners = new Set();
  const $ = (id) => nodes[id];
  const radios = () => [$("provider-beezilla"), $("provider-byok")];
  for (const [, tag, before, id, after] of html.matchAll(/<(\w+)\b([^>]*?)\bid="([^"]+)"([^>]*)>/g)) {
    const attrs = before + after;
    const listeners = {};
    nodes[id] = {
      id, tag, style: {}, classList: { toggle() {} }, textContent: "", innerHTML: "",
      hidden: /\bhidden\b/.test(attrs), _disabled: /\bdisabled\b/.test(attrs),
      get disabled() { return this._disabled; },
      set disabled(value) {
        this._disabled = value;
        if (value && activeElement === this) activeElement = body;
      },
      value: attrs.match(/value="([^"]*)"/)?.[1] || "",
      _checked: /\bchecked\b/.test(attrs),
      get checked() { return this._checked; },
      set checked(value) {
        if (value) for (const r of radios()) r._checked = false;
        this._checked = value;
      },
      querySelectorAll: () => [$("key"), $("model"), $("baseUrl")],
      addEventListener(type, cb) { listeners[type] = cb; },
      fire(type) { return listeners[type]?.(); },
      click() { if (!this.disabled) return this.fire("click"); },
      setAttribute() {}, removeAttribute() {},
      getClientRects() { return this.hidden ? [] : [{}]; },
      focus() {
        if (this.disabled || this.hidden || activeElement === this) return;
        // eslint-disable-next-line @typescript-eslint/no-this-alias -- the fake page has to know which element has the focus
        activeElement = this;
        for (const notice of focusListeners) notice({ target: this });
      },
    };
  }
  // Preserve the real initial prompt so restoring it is observable.
  $("connect-hint").textContent = html.match(/id="connect-hint"[^>]*>([^<]+)</)[1];
  $("connect-hint").className = "hint";
  const document = {
    body, documentElement, get activeElement() { return activeElement; },
    addEventListener(type, listener) { if (type === "focusin") focusListeners.add(listener); },
    removeEventListener(type, listener) { if (type === "focusin") focusListeners.delete(listener); },
    getElementById: $,
    querySelectorAll: (q) => q === "button" ? Object.values(nodes).filter(n => n.tag === "button") : radios(),
    querySelector: (q) => radios().find(r => q.endsWith(":checked") ? r.checked : q.includes(r.value)),
  };
  const settings = overrides === null ? undefined : { get: async () => ok(state), ...overrides };
  runInNewContext(code, { window: { beezilla: { settings } }, document, navigator: {} });
  await tick();
  const edit = (id, text) => { $(id).value = text; $(id).fire("input"); };
  const choose = (provider) => { const r = $("provider-" + provider); r.checked = true; r.fire("change"); };
  return { $, edit, choose, focused: () => activeElement.id };
}

test("managed inference only needs Connect; no second Save, even after connecting", async () => {
  let calls = 0;
  const state = {};
  const { $ } = await page(state, {
    connect: async () => { calls++; state.inference = account; return ok({ ok: true, started: true }); },
  });
  assert.equal($("save-inference").hidden, true);
  await $("connect-account").click();
  assert.equal(calls, 1);
  assert.equal($("save-inference").hidden, true);
  assert.match($("connect-hint").textContent, /connected and saved/i);
  assert.match($("save-summary").textContent, /no unsaved changes/i);
});

test("desktop first-run probe can still paste directly; user sees a final, non-repeatable save", async () => {
  let calls = 0;
  const { $, choose, edit } = await page({}, {
    saveInference: async () => { calls++; return saved({ inference: own }); },
  });
  assert.equal($("save-inference").disabled, false);
  choose("byok");
  assert.match($("inference-current").innerHTML, /paste your key/i);
  assert.equal($("clear-inference").disabled, true);
  $("key").value = "fixture-only";
  await $("save-inference").click();
  assert.equal($("key").value, "");
  assert.match($("inference-current").innerHTML, /your own key/i);
  assert.match($("inference-status").textContent, /saved.*no further save/i);
  assert.equal($("save-inference").disabled, true);
  await $("save-inference").click();
  assert.equal(calls, 1);
  edit("key", "another-fixture");
  assert.equal($("save-inference").disabled, false);
  assert.match($("save-summary").textContent, /Intelligence/);
});

test("saving search does not reset a different provider, model, URL or key draft", async () => {
  const { $, choose, edit } = await page({ inference: account }, {
    saveSearch: async () => saved({ inference: account, search: { provider: "Brave" } }),
  });
  choose("byok");
  edit("key", "draft"); edit("model", "modified"); edit("baseUrl", "https://example.invalid");
  edit("search-key", "search-fixture");
  await $("save-search").click();
  assert.equal($("provider-byok").checked, true);
  assert.equal($("model").value, "modified");
  assert.equal($("baseUrl").value, "https://example.invalid");
  assert.equal($("key").value, "draft");
  assert.equal($("search-key").value, "");
  assert.match($("save-summary").textContent, /Unsaved changes: Intelligence\./);
});

test("one write at a time, even across sections; late completion leaves newer edits alone", async () => {
  let resolve, calls = 0;
  const pending = new Promise((done) => { resolve = done; });
  const { $, edit } = await page({ inference: own }, {
    saveInference: () => { calls++; return pending; },
    saveMusic: async () => { calls++; return saved({}); },
    clear: async () => { calls++; return ok({ cleared: "inference", status: {} }); },
  });
  edit("key", "first"); edit("music-key", "also-dirty");
  const wait = $("save-inference").click();
  $("save-inference").fire("click"); $("save-music").click(); $("clear-inference").click();
  edit("key", "second"); edit("model", "changed while saving");
  resolve(saved({ inference: own })); await wait;
  assert.equal(calls, 1);
  assert.equal($("key").value, "second");
  assert.equal($("model").value, "changed while saving");
  assert.equal($("save-inference").disabled, false);
  assert.match($("inference-status").textContent, /unsaved edits/i);
  assert.match($("save-summary").textContent, /Intelligence, Music/);
});

test("save and restart are different outcomes; no duplicate save if restart fails", async () => {
  const { $, edit } = await page({}, { saveMusic: async () => saved({ music: { provider: "test" } }, false) });
  edit("music-key", "fixture");
  await $("save-music").click();
  assert.match($("music-status").textContent, /Saved.*Restart BeeZilla/);
  assert.doesNotMatch($("music-status").textContent, /restarted|is ready/);
  assert.equal($("save-music").disabled, true);
});

test("rejected and thrown writes keep drafts retryable, without echoing secrets", async () => {
  for (const saveSearch of [async () => ({ ok: false, error: "example-secret" }), async () => { throw Error("example-secret"); }]) {
    const { $, edit } = await page({}, { saveSearch });
    edit("search-key", "example-secret");
    await $("save-search").click();
    assert.equal($("search-key").value, "example-secret");
    assert.equal($("save-search").disabled, false);
    assert.match($("search-status").textContent, /not saved|could not confirm/i);
    assert.doesNotMatch($("search-status").textContent, /example-secret/);
  }
});

test("a stale startup response cannot overwrite a completed save", async () => {
  let finish;
  const { $, edit, choose } = await page({}, {
    get: () => new Promise((done) => { finish = done; }),
    saveInference: async () => saved({ inference: own }),
  });
  choose("byok"); edit("key", "fixture"); await $("save-inference").click();
  finish(ok({ inference: account })); await tick();
  assert.equal($("provider-byok").checked, true);
  assert.match($("inference-current").innerHTML, /your own key/);
});

test("the browser without a desktop bridge cannot save; status text is announced", async () => {
  const { $, choose } = await page({}, null);
  choose("byok");
  assert.equal($("nobridge").style.display, "block");
  assert.equal($("save-inference").disabled, true);
  for (const id of ["save-summary", "connect-hint", "inference-status", "search-status", "music-status"]) {
    assert.match(html, new RegExp('id="' + id + '"[^>]*role="status"'));
  }
});

test("an unchanged stored key is not a fresh save; removal preserves another draft", async () => {
  const { $, edit } = await page({ inference: own }, {
    clear: async (kind) => ok({ cleared: kind, restarted: true, status: {} }),
  });
  assert.equal($("save-inference").disabled, true);
  edit("music-key", "pending");
  await $("clear-inference").click();
  assert.equal($("model").value, "");
  assert.equal($("music-key").value, "pending");
  assert.equal($("clear-inference").disabled, true);
  assert.match($("save-summary").textContent, /Unsaved changes: Music\./);
});

test("a malformed bridge reply cannot discard a draft or announce success", async () => {
  const { $, edit } = await page({}, { saveSearch: async () => ok({}) });
  edit("search-key", "pending");
  await $("save-search").click();
  assert.equal($("search-key").value, "pending");
  assert.equal($("save-search").disabled, false);
  assert.match($("search-status").textContent, /Not saved/);
});

test("Connect, Remove key and reconnect replace opposing results without a page reload", async () => {
  let current = {};
  const { $ } = await page({}, {
    get: async () => ok(current),
    connect: async () => { current = { inference: account }; return ok({ ok: true, started: true }); },
    clear: async kind => { current = {}; return ok({ cleared: kind, restarted: true, status: current }); },
  });
  const hint = $("connect-hint"), prompt = hint.textContent;
  await $("connect-account").click();
  assert.match(hint.textContent, /connected and saved/i);
  await $("clear-inference").click();
  assert.match($("inference-status").textContent, /key removed/i);
  assert.match($("inference-current").innerHTML, /nothing configured/i);
  assert.equal(hint.textContent, prompt);
  assert.equal(hint.className, "hint");
  await $("connect-account").click();
  assert.equal($("inference-status").textContent, "");
  assert.match(hint.textContent, /connected and saved/i);
  assert.match($("inference-current").innerHTML, /BeeZilla inference/);
});

test("saving an own key retires the hidden Connect result; saving Music does not", async () => {
  const { $, choose, edit } = await page({ inference: account }, {
    connect: async () => ok({ ok: true, restarted: true }),
    saveMusic: async () => saved({ inference: account, music: { provider: "fixture" } }),
    saveInference: async () => saved({ inference: own }),
  });
  const hint = $("connect-hint"), prompt = hint.textContent;
  await $("connect-account").click();
  edit("music-key", "fixture"); await $("save-music").click();
  assert.match(hint.textContent, /connected and saved/i);
  choose("byok"); edit("key", "fixture"); await $("save-inference").click();
  assert.match($("inference-status").textContent, /Saved.*No further save/);
  choose("beezilla");
  assert.equal(hint.textContent, prompt);
  assert.match($("inference-current").innerHTML, /your own key/);
});

test("a slow Connect refresh keeps a newer draft visible without freezing a stale save instruction", async () => {
  let finish, reads = 0;
  const { $, choose, edit } = await page({}, {
    get: () => ++reads === 1 ? Promise.resolve(ok({})) : new Promise(resolve => { finish = resolve; }),
    connect: async () => ok({ ok: true, started: true }),
  });
  const waiting = $("connect-account").click();
  await tick();
  choose("byok"); edit("key", "new-draft"); choose("beezilla");
  finish(ok({ inference: account })); await waiting;
  assert.equal($("key").value, "new-draft");
  assert.match($("inference-status").textContent, /not been saved.*My own key/i);
  assert.match($("save-summary").textContent, /My own key/);
  assert.match($("connect-hint").textContent, /Connected and saved/);
  choose("byok"); edit("key", ""); choose("beezilla");
  assert.match($("save-summary").textContent, /No unsaved changes/);
  assert.doesNotMatch($("connect-hint").textContent, /still have unsaved/i);
});

test("a confirmed Connect followed by a failed status refresh cannot replay the old provider", async () => {
  for (const [before, fail] of [
    [{ inference: own }, async () => ({ ok: false })],
    [{}, async () => { throw Error("fixture-only"); }],
  ]) {
    let reads = 0;
    const { $, choose } = await page({}, {
      get: () => ++reads === 1 ? Promise.resolve(ok(before)) : fail(),
      connect: async () => ok({ ok: true, started: true }),
    });
    choose("beezilla"); await $("connect-account").click();
    choose("byok"); choose("beezilla");
    assert.match($("connect-hint").textContent, /connected.*reopen settings/i);
    assert.doesNotMatch($("inference-current").innerHTML, /your own key|nothing configured/i);
    assert.doesNotMatch($("connect-hint").textContent, /fixture-only/i);
  }
});

test("a stale startup read cannot replace a newer confirmed account or its readiness", async () => {
  let finish, reads = 0, attempts = 0;
  const { $ } = await page({}, {
    get: () => ++reads === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(ok({ inference: account })),
    connect: async () => ok({ ok: true, restarted: ++attempts === 2 }),
  });
  await $("connect-account").click();
  assert.match($("connect-hint").textContent, /restart BeeZilla/i);
  await $("connect-account").click();
  finish(ok({ inference: own })); await tick();
  assert.match($("inference-current").innerHTML, /BeeZilla inference/);
  assert.match($("connect-hint").textContent, /BeeZilla is ready/);
  assert.doesNotMatch($("connect-hint").textContent, /restart BeeZilla/i);
  assert.equal($("inference-status").textContent, "");
});

test("Connect reports the last engine start, not just the first saved credential", async () => {
  const main = readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8");
  const refresh = main.match(/async function refreshManagedAccount\([\s\S]*?\n\}/)[0];
  const up = { started: true, restarted: false };
  const back = { started: false, restarted: true };
  const down = { restarted: false, reason: "private diagnostic" };
  for (const [first, second, final] of [
    [up, down, down], [down, back, back], [up, back, back], [down, down, down],
    [up, null, up], [down, null, down],
  ]) {
    const calls = [];
    const logs = [];
    const connect = runInNewContext("(" + refresh + ")", {
      accountBusy: null,
      logLine: message => logs.push(message),
      mintManagedCredential: async () => ({ ok: true, search: { ok: !!second } }),
      settingsHandlers: {
        async saveInference() { calls.push("inference"); return { saved: {}, ...first }; },
        async saveManagedSearch() { calls.push("search"); return { saved: {}, ...second }; },
      },
    });
    let reply;
    const { $ } = await page({}, {
      get: async () => ok({ inference: account }),
      connect: async () => ok(reply = await connect({ interactive: true })),
    });
    await $("connect-account").click();
    const hint = $("connect-hint").textContent;
    assert.deepEqual(calls, second ? ["inference", "search"] : ["inference"]);
    assert.match(hint, /Connected and saved/);
    assert.match(hint, final === down ? /Restart BeeZilla/ : /BeeZilla is ready/);
    assert.doesNotMatch(hint, final === down ? /is ready/ : /Restart BeeZilla/);
    assert.equal(reply.started, !!final.started);
    assert.equal(reply.restarted, final.restarted);
    assert.match(logs.at(-1), final === down ? /runtime not ready/ : /runtime (re)?started/);
    assert.doesNotMatch(JSON.stringify([reply, logs]), /private diagnostic/);
  }
});

test("a settled Intelligence save returns keyboard focus to the key field when Save is no longer available", async () => {
  const { $, choose, edit, focused } = await page({}, {
    saveInference: async () => saved({ inference: own }),
  });
  choose("byok"); edit("key", "synthetic");
  $("save-inference").focus();
  await $("save-inference").click();
  assert.equal($("save-inference").disabled, true);
  assert.equal(focused(), "key");
});

test("a canceled sign-in returns keyboard focus to Connect", async () => {
  const { $, focused } = await page({}, { connect: async () => ({ ok: false, error: "Synthetic cancellation." }) });
  $("connect-account").focus();
  await $("connect-account").click();
  assert.equal(focused(), "connect-account");
});

test("a refused save restores focus to the retry button", async () => {
  const { $, choose, edit, focused } = await page({}, { saveInference: async () => ({ ok: false }) });
  choose("byok"); edit("key", "synthetic");
  $("save-inference").focus();
  await $("save-inference").click();
  assert.equal(focused(), "save-inference");
});

test("a response does not steal focus from a new field even if that field has since lost focus", async () => {
  let complete;
  const { $, choose, edit, focused } = await page({}, { saveInference: () => new Promise(r => { complete = r; }) });
  choose("byok"); edit("key", "synthetic");
  $("save-inference").focus();
  const pending = $("save-inference").click();
  $("search-key").focus();
  assert.equal(focused(), "search-key");
  $("search-key").disabled = true;
  complete(saved({ inference: own }));
  await pending;
  assert.equal(focused(), "body");
});
