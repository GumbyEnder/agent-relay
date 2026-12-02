// Bug sweep 2026-12-01 (B07-4): a failed Sketch save is announced to screen readers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const s = readFileSync(new URL("../public/buzzy/sketch.html", import.meta.url), "utf8");
assert.match(s, /<span id="saveError" role="alert"/, "an alert region for save failures exists");
const fn = s.slice(s.indexOf("function setSaved(ok)"), s.indexOf("function setSaved(ok)") + 700);
assert.match(fn, /getElementById\("saveError"\)\.textContent = ok \? "" : "Save failed\. Your changes are not saved\."/, "setSaved(false) announces the failure");
console.log("sketch save failures are announced");
