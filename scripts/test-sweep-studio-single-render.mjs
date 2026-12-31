// BZ011: changing the selection must not start a second paid render.
// Run the page's actual script, with provider responses held until explicitly released.
// run-sweep-tests.mjs automatically includes this regression in CI.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/studio.html", import.meta.url), "utf8");
const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const labels = { renderBtn: "Create track", editBtn: "Change this passage" };
const flush = () => new Promise((resolve) => setImmediate(resolve));
const saved = () => ({
  title: "Single render test",
  plan: { prompt: "Piano melody", lyrics: "", instruments: ["piano"], seconds: 30 },
  versions: [], edits: [],
});
const response = (body, ok = true) => ({ ok, async json() { return body; } });

class Element {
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
  // Deliberately dispatch even when disabled to test the handler's own guard too.
  fire(type, event = {}) { this.listeners[type].call(this, { target: this, ...event }); }
  getBoundingClientRect() { return { left: 0, width: this.clientWidth }; }
  setPointerCapture() {}
  getContext() { return new Proxy({}, { get: () => () => {} }); }
}

function harness() {
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)]
    .map((match) => [match[1], new Element(match[1])]));
  const posts = [];
  const pending = [];
  runInNewContext(script, {
    URLSearchParams, location: { search: "?job=bz011-test" },
    document: { getElementById: (id) => elements[id], createElement: () => new Element() },
    window: { addEventListener() {}, BeeZillaChat: { mount() {} } },
    setInterval() {},
    fetch(_url, options) {
      if (options.method === "GET") return Promise.resolve(response(saved()));
      posts.push(JSON.parse(options.body));
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    },
  });
  return {
    elements, posts, pending,
    select(from = 100, to = 300) {
      elements.wave.fire("pointerdown", { clientX: from, pointerId: 1 });
      elements.wave.fire("pointermove", { clientX: to });
      elements.wave.fire("pointerup");
    },
  };
}

for (const [outcome, finish] of [
  ["success", ({ resolve }) => resolve(response({ state: saved(), bytes: 1024 }))],
  ["HTTP failure", ({ resolve }) => resolve(response({ error: "Provider unavailable" }, false))],
  ["network failure", ({ reject }) => reject(new TypeError("Failed to fetch"))],
  ["invalid JSON", ({ resolve }) => resolve({ json: async () => { throw new SyntaxError("Invalid JSON"); } })],
]) {
  for (const first of ["editBtn", "renderBtn"]) {
    const h = harness();
    await flush();
    const e = h.elements;
    e.instruction.value = "Bring the piano forward";
    h.select();
    e[first].fire("click");
    assert.equal(h.posts.length, 1, "starts the requested render");
    const original = structuredClone(h.posts[0]);
    const progress = e[first].textContent;

    // A real waveform drag used to overwrite busy()'s disabled state.
    h.select(350, 550);
    if (!e.editBtn.disabled) e.editBtn.fire("click");
    assert.equal(h.posts.length, 1, `${first}: changing the selection cannot send a second paid request`);
    assert.equal(e.editBtn.disabled, true, `${first}: a new selection cannot re-enable a pending edit`);
    assert.equal(e.renderBtn.disabled, true, `${first}: both paid actions stay disabled`);
    assert.match(e.selLabel.textContent, /Selected/, "the person can still select a passage");
    e.editBtn.fire("click");
    e.renderBtn.fire("click");
    e.clearSel.fire("click");
    h.select(400, 580);
    e.editBtn.fire("click");
    assert.equal(h.posts.length, 1, `${first}: repeated events cannot start competing paid requests`);
    assert.deepEqual(h.posts[0], original, "the in-flight request keeps its original passage and brief");
    assert.equal(e[first].textContent, progress, "ignored events keep the progress label");

    finish(h.pending[0]);
    await flush();
    assert.equal(e.renderBtn.disabled, false, `${outcome}: Create track becomes available`);
    assert.equal(e.editBtn.disabled, first === "editBtn" && outcome === "success",
      `${outcome}: edit availability follows the remaining selection`);
    assert.equal(e[first].textContent, labels[first], `${outcome}: restores the original button label`);
    assert.equal(h.posts.length, 1, `${outcome}: no automatic extra render`);

    // A later intentional edit is still possible after every completion path.
    h.select();
    assert.equal(e.editBtn.disabled, false);
    e.editBtn.fire("click");
    assert.equal(h.posts.length, 2, `${outcome}: unlocks for the next intentional edit`);
    h.pending[1].resolve(response({ state: saved(), bytes: 1024 }));
    await flush();
    assert.equal(e.editBtn.disabled, true, "successful edit clears the selection");
    assert.equal(e.renderBtn.disabled, false, "successful edit releases the shared render guard");
    console.log(`PASS ${first}: selection changes, duplicate events, ${outcome}, next edit`);
  }
}
