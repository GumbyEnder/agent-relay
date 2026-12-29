// Offline parity check for the standalone desktop Settings entry point.
// Run from any folder: node --test scripts/test-desktop-settings-controls.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const desktop = read("desktop/main.mjs");
const settings = read("public/buzzy/settings.html");
const shapes = read("scripts/fixtures/hosted-control-shape.css");
const css = settings.match(/<style>([\s\S]*?)<\/style>/)[1];
const button = css.match(/(?:^|\n)\s*(?:main )?button\s*\{([^}]*)\}/)?.[1] ?? "";
const hosted = shapes.match(/:where\(button,\s*\[data-bz-shaped-button\][^{}]*\{([^}]*)\}/)[1];
function value(block, name) {
  const entry = block.split(";").find((line) => line.trim().startsWith(name + ":"));
  assert.ok(entry, "missing " + name);
  return entry.split(":")[1].replace(/\s*!important\s*$/, "").trim().replace(/\s+/g, " ");
}

test("the desktop entry keeps local inference actions without pulling in site chrome", () => {
  // The desktop opens the /buzzy/settings route (settingsWindowFor in
  // main.mjs), not the raw .html file — the route is what the owner gets.
  assert.match(desktop, /settingsWindowFor\([^\n]+\/buzzy\/settings(?!\.html)/);
  const panel = settings.match(/<section id="inference">([\s\S]*?)<\/section>/)[1];
  for (const id of ["connect-account", "save-inference", "clear-inference"]) {
    assert.match(panel, new RegExp('<button\\b[^>]*\\bid="' + id + '"'));
  }
  // Site chrome stays out: the page's one asset is this line's own
  // update-line.js module (the single Settings display, #840/#289).
  for (const ref of settings.matchAll(/<(?:link|script)\b[^>]*(?:href|src)=["']([^"']+)["']/gi)) {
    assert.equal(ref[1], "/buzzy/update-line.js", "no site chrome — only the local update line script");
  }
});

test("labelled buttons match hosted geometry, spacing and default accent", () => {
  for (const key of ["border-radius", "--bz-tip", "--bz-control-padding", "clip-path"]) {
    assert.equal(value(button, key), value(hosted, key), key);
  }
  const palette = shapes.match(/:root\s*\{([^}]*)\}/)[1];
  for (const [property, token] of [["background", "--bz-accent"], ["color", "--bz-accent-ink"]]) {
    assert.equal(value(button, property), "var(" + token + ", " + value(palette, token) + ")");
  }
  assert.match(value(button, "padding"), /calc\(var\(--bz-tip\) \+ var\(--bz-control-padding\)\)/);
});

test("keyboard focus survives clipping and narrow rows can wrap without revealing hidden actions", () => {
  const focus = css.match(/main button:focus-visible\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(value(focus, "outline"), /solid currentColor/);
  assert.ok(parseFloat(value(focus, "outline-offset")) < 0);
  assert.ok(parseFloat(value(button, "min-height")) >= 44);
  assert.doesNotMatch(button, /\bdisplay\s*:/);
  assert.match(css, /\.row\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.row \.status\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /@media \(forced-colors: active\)\s*\{\s*main button\s*\{[^}]*clip-path:\s*none/);
});
