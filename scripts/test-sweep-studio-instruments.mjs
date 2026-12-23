// BZ005: instrument controls must preserve the unsaved Studio form.
// Run the page's actual script and event handlers; test-sweep discovers this in CI.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/studio.html", import.meta.url), "utf8");
const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];

class Element {
  value = "";
  children = [];
  listeners = {};
  classList = { add() {}, remove() {} };
  set innerHTML(_value) { this.children = []; }
  appendChild(child) { this.children.push(child); }
  addEventListener(type, handler) { this.listeners[type] = handler; }
  fire(type, event = {}) {
    this.listeners[type].call(this, { target: this, preventDefault() {}, ...event });
  }
}

const saved = {
  prompt: "Saved brief", lyrics: "Saved lyrics", tempo: "90 BPM",
  key: "C major", seconds: 30, instruments: ["piano", "cello"],
};
const fields = ["prompt", "lyrics", "tempo", "key", "seconds"];
const drafts = [
  ["Unsaved brief", "[Verse]\nNew lyrics — café 🎵", "123 BPM", "F minor", "77"],
  ["", "", "", "", "3"],
  ["  keep spaces  ", "\n  keep line breaks\n", "  101 BPM ", " A minor ", "300"],
];

for (const values of drafts) {
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)]
    .map((match) => [match[1], new Element()]));
  const posts = [];
  runInNewContext(script, {
    URLSearchParams,
    location: { search: "?job=bz005-test" },
    document: {
      getElementById: (id) => elements[id],
      createElement: () => new Element(),
    },
    window: { addEventListener() {}, BeeZillaChat: { mount() {} } },
    setInterval() {},
    async fetch(_url, options) {
      if (options.method === "POST") posts.push(JSON.parse(options.body));
      return {
        ok: true, status: 200,
        async json() { return { title: "Track", plan: structuredClone(saved), versions: [], edits: [] }; },
      };
    },
  });
  // Let the initial GET render the saved plan before typing.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fields.map((id) => String(elements[id].value)), fields.map((id) => String(saved[id])));
  fields.forEach((id, i) => { elements[id].value = values[i]; });

  const assertDraft = (action) => assert.deepEqual(fields.map((id) => elements[id].value), values, action);
  const instruments = () => elements.instList.children.map((chip) => chip.textContent);
  const add = (name) => {
    elements.instInput.value = name;
    elements.instInput.fire("keydown", { key: "Enter" });
  };
  const remove = (name) => elements.instList.children.find((chip) => chip.textContent === name).children[0].fire("click");

  add("  violin  ");
  assertDraft("adding an instrument preserves every unsaved field exactly");
  assert.deepEqual(instruments(), ["piano", "cello", "violin"]);
  assert.equal(elements.instInput.value, "");
  remove("cello");
  assertDraft("removing a saved instrument preserves every unsaved field exactly");
  assert.deepEqual(instruments(), ["piano", "violin"]);
  add("flute");
  remove("violin");
  assertDraft("repeated add/remove preserves the draft");
  assert.deepEqual(instruments(), ["piano", "flute"]);
  add("   ");
  assertDraft("blank instrument entry preserves the draft");
  assert.deepEqual(instruments(), ["piano", "flute"]);
  assert.equal(posts.length, 0, "instrument controls do not implicitly save");

  elements.saveLyrics.fire("click");
  elements.savePlan.fire("click");
  assert.equal(posts[0].plan.lyrics, values[1], "Save lyrics sends the draft after instrument changes");
  const expectedPlan = {
    prompt: values[0].trim(), lyrics: values[1], tempo: values[2].trim() || undefined,
    key: values[3].trim() || undefined, seconds: Number(values[4]), instruments: ["piano", "flute"],
  };
  // JSON omits undefined fields, as does the real API request.
  assert.deepEqual(posts[1].plan, JSON.parse(JSON.stringify(expectedPlan)), "Save brief sends the preserved plan");
}
console.log("Studio instruments: add/remove keeps normal, empty and whitespace drafts; saves send the preserved plan.");
