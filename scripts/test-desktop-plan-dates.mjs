// node --test scripts/test-desktop-plan-dates.mjs
// Exercise the real Planner panel with a small DOM, no service and no clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = name => readFileSync(new URL("../public/buzzy/" + name, import.meta.url), "utf8");
const html = read("planner.html");
const program = read("planner-dates.js");

function launch(hostname = "127.0.0.1", desktop = true) {
  const nodes = new Map();
  const document = { getElementById: id => nodes.get(id), createElement: node };
  function node(tag) {
    const listeners = {};
    return {
      tag, children: [], value: "", checked: false, textContent: "",
      append(...items) {
        for (const item of items) {
          if (typeof item !== "string") item.parent = this;
          this.children.push(item);
        }
      },
      remove() { this.parent.children = this.parent.children.filter(x => x !== this); },
      replaceChildren() { this.children = []; },
      setAttribute(k, v) { this[k] = v; },
      removeAttribute(k) { delete this[k]; },
      focus() { document.activeElement = this; },
      addEventListener(name, listener) { listeners[name] = listener; },
      fire(name) {
        let prevented = false;
        listeners[name]({ preventDefault() { prevented = true; } });
        if (name === "submit") assert.equal(prevented, true);
      },
    };
  }
  for (const [tag, type, id] of html.matchAll(/<(\w+)[^>]* id="(workDate\w+)"[^>]*>/g)) {
    assert.equal(nodes.has(id), false);
    nodes.set(id, { ...node(type), hidden: /\bhidden\b/.test(tag) });
  }
  class Clockless extends Date {
    constructor(...args) {
      assert.ok(args.length, "the preview cannot invent a start");
      super(...args);
    }
    static now() { throw new Error("no clock"); }
  }
  vm.runInNewContext(program, { document, window: { location: {hostname}, beezilla: desktop ? {} : undefined }, Date: Clockless });
  const get = key => nodes.get("workDate" + key);
  const click = key => get(key).fire("click");
  const row = (index = 0) => {
    const fields = [];
    function walk(n) {
      if (typeof n === "string") return;
      if (n.tag === "input") fields.push(n);
      n.children.forEach(walk);
    }
    walk(get("Steps").children[index]);
    const [title, days, personal] = fields;
    return {title, days, personal};
  };
  const set = (title, days, index = 0) => {
    row(index).title.value = title;
    row(index).days.value = String(days);
  };
  const preview = () => {
    get("Form").fire("submit");
    return get("List").children.map(item => item.textContent);
  };
  return {get, click, row, set, preview, document};
}

test("a native collapsed control appears only in desktop Planner; no network, storage or scheduler", () => {
  assert.match(html, /<details [^>]*id="workDatePreview" hidden>\s*<summary>Preview work dates<\/summary>/);
  assert.match(html, /<script src="\/buzzy\/planner-dates.js" defer>/);
  assert.match(html, /Nothing is saved or scheduled/);
  assert.match(html, /public holidays are not/);
  assert.match(html, /id="workDateError" role="alert"/);
  assert.match(html, /id="workDateHeading" tabindex="-1" aria-describedby="workDateBasis"/);
  assert.doesNotMatch(program, /fetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|indexedDB|setInterval|innerHTML|\/api\//);
  for (const [host, desktop] of [["beezilla.net", true], ["localhost", false]]) {
    const ui = launch(host, desktop);
    assert.ok(ui.get("Preview").hidden);
    assert.equal(ui.get("Steps").children.length, 0);
  }
  assert.equal(launch().get("Preview").hidden, false);
});

test("an ordered plan includes day one, skips weekends and keeps names as text", () => {
  const {get, set, row, click, preview, document} = launch();
  get("Start").value = "2026-12-04";
  set("<Draft>", 3);
  click("Add");
  assert.equal(document.activeElement, row(1).title);
  set("Review", 1, 1);
  assert.deepEqual(preview(), [
    "<Draft>: Fri 4 Dec 2026 through Tue 8 Dec 2026 (3 working days).",
    "Review: Wed 9 Dec 2026 (1 working day).",
  ]);
  assert.equal(document.activeElement, get("Heading"));
  assert.equal(get("Result").hidden, false);
});

test("a weekend is explained, not silently moved; leap day, new year and DST are calendar dates", () => {
  const {get, set, preview} = launch();
  set("Work", 2);
  get("Start").value = "2028-02-26";
  assert.match(preview()[0], /Mon 28 Feb 2028 through Tue 29 Feb 2028/);
  assert.match(get("Basis").textContent, /Sat 26 Feb 2028 falls on a weekend/);
  assert.equal(get("Start").value, "2028-02-26");
  get("Start").value = "2026-12-31";
  assert.match(preview()[0], /Thu 31 Dec 2026 through Fri 1 Jan 2027/);
  get("Start").value = "2024-03-08";
  assert.match(preview()[0], /Fri 8 Mar 2024 through Mon 11 Mar 2024/);
});

test("payments, appointments and explicitly marked steps block all dependent estimates", () => {
  for (const title of ["Pay the deposit", "Doctor appointment", "Rent", "Medical visit", "Private step"]) {
    const {get, set, row, click, preview} = launch();
    get("Start").value = "2026-11-30";
    set("Measure", 2);
    click("Add");
    set(title, 1, 1);
    if (title === "Private step") {
      row(1).personal.checked = true;
      row(1).personal.fire("change");
      assert.ok(row(1).days.disabled);
    }
    click("Add");
    set("Install", 3, 2);
    const lines = preview();
    assert.match(lines[0], /Mon 30 Nov 2026 through Tue 1 Dec 2026/);
    assert.match(lines[1], /needs your date/);
    assert.match(lines[2], /waiting for your date for step 2/);
    assert.doesNotMatch(lines.slice(1).join(" "), /2026/);
  }
});

test("bad dates and durations give a named refusal, focus the field and show no partial estimates", () => {
  const {get, set, row, preview, document} = launch();
  set("Review", 2);
  for (const date of ["", "2026-02-29", "2026-12-32", "2026-01-01T10:00", "9999-12-31"]) {
    get("Start").value = date;
    assert.deepEqual(preview(), []);
    assert.equal(document.activeElement, get("Start"));
    assert.ok(get("Result").hidden);
  }
  get("Start").value = "2026-11-30";
  set(" ", 1);
  assert.deepEqual(preview(), []);
  assert.equal(document.activeElement, row().title);
  for (const days of ["", 0, -1, 1.5, 61, "1e1"]) {
    set("Review", days);
    assert.deepEqual(preview(), []);
    assert.equal(document.activeElement, row().days);
    assert.equal(row().days["aria-invalid"], "true");
    assert.match(get("Error").textContent, /1 to 60 whole working days/);
  }
});

test("editing removes stale results; add and remove keep focus and enforce the 20-step bound", () => {
  const {get, set, row, click, preview, document} = launch();
  assert.ok(get("Remove").disabled);
  set("Estimate", 1);
  get("Start").value = "2026-12-01";
  assert.equal(preview().length, 1);
  get("Form").fire("input");
  assert.ok(get("Result").hidden);
  assert.equal(get("List").children.length, 0);
  for (let i = 1; i < 22; i++) click("Add");
  assert.equal(get("Steps").children.length, 20);
  assert.ok(get("Add").disabled);
  click("Remove");
  assert.equal(get("Steps").children.length, 19);
  assert.equal(document.activeElement, row(18).title);
  assert.equal(get("Add").disabled, false);
});
