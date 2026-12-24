// What the installer is made from (desktop/package.json, desktop/dist.mjs): everything it names is
// there, the tests that open the packaged app are not in it, its lockfile is about the same app, and
// a Mac build says why it wants the microphone (macOS refuses it silently otherwise). And the main
// process reads console messages the way the packed Electron hands them over.
//
// Run: node scripts/test-sweep-desktop-packaging.mjs   (run by run-sweep-tests.mjs)
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const pkg = JSON.parse(read("desktop/package.json"));
const lock = JSON.parse(read("desktop/package-lock.json"));
const { build } = pkg;

for (const f of build.files) assert.ok(existsSync(join(ROOT, "desktop", f)), `the installer names ${f}, which isn't there`);
assert.ok(!build.files.some((f) => /smoke|test|\*/.test(f)), "a test would be in the installer");
assert.ok(build.files.includes(pkg.main));
for (const icon of [build.icon, build.nsis.installerIcon, build.nsis.uninstallerIcon, build.mac.icon]) {
  assert.ok(existsSync(join(ROOT, "desktop", icon)), `no picture at ${icon}`);
}
console.log("  ok   the installer's files and pictures are there, and no test is one of them");

const locked = lock.packages[""];
assert.deepEqual([lock.version, locked.devDependencies, locked.dependencies], [pkg.version, pkg.devDependencies, pkg.dependencies]);
assert.equal(lock.packages["node_modules/electron"].version, build.electronVersion);
assert.equal(pkg.devDependencies.electron, build.electronVersion);
console.log("  ok   package.json, its lockfile and the Electron that is packed agree");

// The closure dist.mjs stages: from what the runtime starts, along every relative import.
const dist = read("desktop/dist.mjs");
const queue = [.../RUNTIME_SCRIPT_ENTRIES = \[([\s\S]*?)\];/.exec(dist)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
const seen = new Set();
while (queue.length) {
  const rel = queue.shift();
  if (seen.has(rel)) continue;
  assert.ok(existsSync(join(ROOT, rel)), `the app starts or imports ${rel}, which isn't there`);
  seen.add(rel);
  if (!/\.[mc]?js$/.test(rel)) continue;
  for (const m of read(rel).matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["'](\.{1,2}\/[^"']*)["']/g)) queue.push(posix.normalize(posix.join(posix.dirname(rel), m[1])));
}
assert.ok(![...seen].some((f) => /(^|\/)(test-|probe|seed-)|\.ts$/.test(f)), [...seen].join(", "));
console.log(`  ok   the ${seen.size} scripts the runtime starts or imports are all there`);

assert.deepEqual([build.mac.target, build.mac.identity, build.mac.hardenedRuntime], [["dir"], "-", false]);
assert.match(build.mac.extendInfo.NSMicrophoneUsageDescription, /BeeZilla/);
console.log("  ok   the Mac build is a folder to try, not a release, and asks for the microphone in words");

// Electron 35 moved the text onto the event; the separate arguments are on their way out.
const heard = [...read("desktop/main.mjs").matchAll(/\.on\("console-message", \((.*?)\) =>/g)].map((m) => m[1]);
assert.ok(heard.length >= 2 && heard.every((h) => h === "{ message }"), `a window reads its console by the old arguments: ${heard.join(" | ")}`);
console.log("  ok   both windows read console messages from the event");
