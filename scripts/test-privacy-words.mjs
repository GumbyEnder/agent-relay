// Guard: the privacy pop-up says what the server says, and Open always asks first.
// Owner, 2026-11-28: the tooltips are "BZilla looks for opportunities...", Lockdown "goes the
// extra mile", Open "shared with everyone so they can build on your work and send you back
// positive changes". Plain node, no dependencies; reads the sources as text.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(root, p), "utf8");
const js = read("public/buzzy/privacy.js");
const ts = read("src/lib/buzzy/openBoards.ts");
const talk = read("public/buzzy/talk.html");
const pilot = read("public/buzzy/pilot.js");

let failures = 0;
const check = (ok, what) => {
  if (!ok) {
    failures++;
    console.error("FAIL:", what);
  }
};

// Join the run of string literals (a + b + c) that starts right here, as written in the source.
function literal(src) {
  const parts = [];
  const re = /\s*(?:\+\s*)?("(?:[^"\\]|\\.)*")/y;
  let m;
  while ((m = re.exec(src))) parts.push(JSON.parse(m[1]));
  return parts.join("");
}
function after(text, marker) {
  const i = text.indexOf(marker);
  return i < 0 ? null : text.slice(i + marker.length);
}

const words = after(ts, "export const MODE_WORDS");
check(words !== null, "openBoards.ts exports MODE_WORDS");
for (const mode of ["advocate", "lockdown", "open"]) {
  const server = literal(after(words ?? "", `${mode}:`) ?? "");
  const page = literal(after(after(js, `${mode}: {`) ?? "", "desc:") ?? "");
  check(server.length > 20, `MODE_WORDS.${mode} was read (${server.length} chars)`);
  check(page === server, `privacy.js ${mode} desc equals MODE_WORDS.${mode}\n  page:   ${page}\n  server: ${server}`);
  check(new RegExp(`role="radio" data-mode="${mode}"`).test(talk), `talk.html has the ${mode} radio`);
}
check(/long: "Open",/.test(js), 'Open\'s long label is "Open"');
check(!/Open to the world/.test(js), 'privacy.js no longer says "Open to the world"');
check(/var fallback = "advocate"/.test(js), "the page's default is Advocate");

// Each radio carries its sentence as a hover tooltip and as its accessible name.
check(/r\.title = MODES\[rm\]\.desc/.test(js), "each radio's title is its mode's sentence");
check(/setAttribute\("aria-label", MODES\[rm\]\.label \+ ": " \+ MODES\[rm\]\.desc\)/.test(js), 'each radio\'s aria-label is "<Mode>: <sentence>"');

// The confirm panel exists, starts hidden, and `confirm: true` is sent from the Yes path only.
for (const id of ["privacyConfirm", "privacyConfirmText", "privacyYes", "privacyNo"]) check(talk.includes(`id="${id}"`), `talk.html has #${id}`);
check(/class="pp-confirm hidden" id="privacyConfirm"/.test(talk), "the confirm panel starts hidden");
const sends = js.match(/confirm: true/g) || [];
check(sends.length === 1, `privacy.js sends "confirm: true" in exactly one place (found ${sends.length})`);
const yesFn = after(js, "function yes() {") ?? "";
const yesBody = yesFn.slice(0, yesFn.indexOf("function notNow"));
check(yesBody.includes("confirm: true"), "that one place is the Yes handler");
check(/yesBtn\.addEventListener\("click", yes\)/.test(js), "the Yes button runs yes()");
check(!/noBtn\.addEventListener\("click", yes\)/.test(js), "Not now never runs yes()");
const setFn = after(js, "function set(mode) {") ?? "";
check(/if \(mode === "open"\) \{ showConfirm\(\); return; \}/.test(setFn.slice(0, 400)), "choosing Open shows the confirm panel instead of switching");
check(/res\.ok\) \{\s*hideConfirm\(\);\s*apply\("open"\)/.test(yesBody), "Open is applied only after the server says yes");

// The pilot leaves the question on screen after choosing Open.
const pv = after(pilot, 'case "privacy":') ?? "";
const pvBody = pv.slice(0, pv.indexOf('case "history"'));
check(/v !== "open"/.test(pvBody) && /#privacyClose/.test(pvBody), 'pilot.js closes the pop-up after every mode except "open"');
check(!/\{ sel: "#privacyClose"[^}]*\},\s*\]/.test(pvBody), "pilot.js has no unconditional final Close click");

if (failures) {
  console.error(`privacy words: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("privacy words: all checks passed");
