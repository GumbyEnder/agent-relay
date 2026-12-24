// BZ010: failed Studio writes must release their controls and keep the draft retryable.
// Execute the page's actual script; run-sweep-tests.mjs discovers this test in CI.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/studio.html", import.meta.url), "utf8");
const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const labels = {
  savePlan: "Save brief", saveLyrics: "Save lyrics",
  renderBtn: "Create track", editBtn: "Change this passage",
};
const flush = () => new Promise((resolve) => setImmediate(resolve));
const saved = () => ({
  title: "Network test", plan: { prompt: "Saved brief", lyrics: "Saved lyrics", instruments: ["piano"], seconds: 30 },
  versions: [], edits: [],
});
const response = (body, ok = true) => ({ ok, status: ok ? 200 : 502, async json() { return body; } });

class Element {
  id;
  value = "";
  textContent = "";
  children = [];
  listeners = {};
  disabled = false;
  duration = 30;
  clientWidth = 600;
  classList = { add() {}, remove() {} };
  constructor(id) { this.id = id; this.textContent = labels[id] || ""; }
  set innerHTML(_value) { this.children = []; }
  appendChild(child) { this.children.push(child); }
  addEventListener(type, handler) { this.listeners[type] = handler; }
  fire(type, event = {}) { this.listeners[type].call(this, { target: this, preventDefault() {}, ...event }); }
  getBoundingClientRect() { return { left: 0, width: this.clientWidth }; }
  setPointerCapture() {}
  getContext() { return new Proxy({}, { get: () => () => {} }); }
}

function harness() {
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)]
    .map((match) => [match[1], new Element(match[1])]));
  const posts = [];
  let release;
  let reply;
  runInNewContext(script, {
    URLSearchParams,
    location: { search: "?job=bz010-test" },
    document: {
      getElementById: (id) => elements[id],
      createElement: () => new Element(),
    },
    window: { addEventListener() {}, BeeZillaChat: { mount() {} } },
    setInterval() {},
    fetch(_url, options) {
      if (options.method === "GET") return Promise.resolve(response(saved()));
      posts.push(JSON.parse(options.body));
      return new Promise((resolve, reject) => { release = () => reply(resolve, reject); });
    },
  });
  return {
    elements, posts,
    reply(fn) { reply = fn; },
    release() { release(); },
    select() {
      elements.wave.fire("pointerdown", { clientX: 100, pointerId: 1 });
      elements.wave.fire("pointermove", { clientX: 300 });
      elements.wave.fire("pointerup");
    },
  };
}

// An unfixed handler rejects without a catch. Capture that too, so the test can
// report the stuck button assertion rather than terminating on an unhandled rejection.
const unhandled = [];
const onUnhandled = (error) => unhandled.push(error);
process.on("unhandledRejection", onUnhandled);
try {
  for (const [failure, reply] of [
    ["network", (_resolve, reject) => reject(new TypeError("Failed to fetch"))],
    ["invalid JSON", (resolve) => resolve({ ok: false, status: 502, json: async () => { throw new SyntaxError("Invalid JSON"); } })],
    ["HTTP error", (resolve) => resolve(response({ error: "Music service unavailable" }, false))],
  ]) {
    for (const [id, label] of Object.entries(labels)) {
      const h = harness();
      await flush();
      const e = h.elements;
      e.prompt.value = "Unsaved brief";
      e.lyrics.value = "Unsaved lyrics\nsecond line";
      e.tempo.value = "96 BPM";
      e.key.value = "A minor";
      e.seconds.value = "45";
      e.instruction.value = "Bring the piano forward";
      h.select();
      const fields = ["prompt", "lyrics", "tempo", "key", "seconds", "instruction"];
      const draft = fields.map((field) => e[field].value);
      const selection = e.selLabel.textContent;

      h.reply(reply);
      e[id].fire("click");
      assert.equal(e[id].disabled, true, `${id}: disabled during the request`);
      assert.notEqual(e[id].textContent, label, `${id}: displays progress during the request`);
      h.release();
      await flush();
      assert.equal(e[id].disabled, false, `${id}: ${failure} releases the busy button`);
      assert.equal(e[id].textContent, label, `${id}: ${failure} restores its label`);
      assert.match(e.status.className, /bad/, `${id}: ${failure} reports an error`);
      assert.ok(e.status.textContent.length, `${id}: ${failure} explains the failure`);
      assert.deepEqual(fields.map((field) => e[field].value), draft, `${id}: keeps every unsaved field`);
      assert.equal(e.selLabel.textContent, selection, `${id}: keeps the passage selection`);
      assert.equal(h.posts.length, 1, `${id}: never retries automatically`);

      h.reply((resolve) => resolve(response({ state: saved(), bytes: 1024 })));
      e[id].fire("click");
      assert.equal(h.posts.length, 2, `${id}: can retry without a reload`);
      assert.deepEqual(h.posts[1], h.posts[0], `${id}: retry sends the preserved draft and selection`);
      h.release();
      await flush();
      assert.match(e.status.className, /good/, `${id}: retry succeeds`);
      assert.equal(e[id].textContent, label, `${id}: success restores its label`);
      assert.equal(e[id].disabled, id === "editBtn", `${id}: success respects selection requirements`);
      console.log(`PASS ${label}: ${failure}, preserved draft, successful retry`);
    }
  }

  // A passage can be cleared while its edit is waiting. Cleanup must not enable
  // Change this passage when no selection remains, even on failure.
  const h = harness();
  await flush();
  h.elements.instruction.value = "Bring the piano forward";
  h.select();
  h.reply((_resolve, reject) => reject(new TypeError("Failed to fetch")));
  h.elements.editBtn.fire("click");
  h.elements.clearSel.fire("click");
  h.release();
  await flush();
  assert.equal(h.elements.editBtn.disabled, true, "failed edit with cleared selection stays unavailable");
  assert.equal(h.elements.editBtn.textContent, labels.editBtn, "cleared edit releases progress label");
  h.select();
  assert.equal(h.elements.editBtn.disabled, false, "selecting a new passage enables retry");
  assert.equal(unhandled.length, 0, "write failures are handled without unhandled rejections");
  console.log("PASS edit cleanup respects a cleared selection; no unhandled write failures");
} finally {
  process.off("unhandledRejection", onUnhandled);
}
