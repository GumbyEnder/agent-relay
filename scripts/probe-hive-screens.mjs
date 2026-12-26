#!/usr/bin/env node
/**
 * The new screens of the Hive work (issue #874) in a real browser, one check after another: getting started,
 * the question bar with Privacy and approvals, the Hive page, the privacy notes, the board's Share, and the people in
 * a company.
 *
 * Each is a script of its own that can be run alone. This one gives each a time limit, goes on when one
 * fails, and says at the end how every one of them went.
 *
 *   usage: node scripts/probe-hive-screens.mjs [name …]      only those whose file name has that in it
 *   env:   SHOTS        one folder for every picture (none are kept without it); handed on as it is
 *          PROBE_LIMIT  seconds each one may take, instead of its own limit below
 *   exit:  0 all passed, 1 one failed, took too long or could not run
 *
 * Four of them answer their own APIs and need nothing but a browser (npx playwright install chromium).
 * probe-privacy-notes, probe-company-people and probe-hive-trade start the built app themselves, so `npm run build` comes first.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The script, and how many seconds it may take on a slow machine. */
const PROBES = [
  ["probe-getting-started", 300],
  ["probe-ask-bar", 300],
  ["probe-board-share", 300],
  ["probe-hive-page", 480],
  ["probe-privacy-notes", 420],
  ["probe-company-people", 240],
  // No screen: a whole trade between two people, over HTTP, on the same build.
  ["probe-hive-trade", 200],
  // The same, with one of the two on a computer of their own that reaches the Hive over the network.
  ["probe-hive-trade", 200, "--from-a-computer"],
];
const only = process.argv.slice(2);
const wanted = PROBES.filter(([name]) => !only.length || only.some((o) => name.includes(o)));
if (!wanted.length) { console.error("None of them is called that. There are: " + PROBES.map(([n]) => n).join(", ")); process.exit(1); }

const env = { ...process.env };
if (env.SHOTS) { env.SHOTS = path.resolve(env.SHOTS); mkdirSync(env.SHOTS, { recursive: true }); }

let running = null;
/** The probe and whatever it started (its server, its browser): they are one group of processes. */
const kill = (child, signal) => { try { process.kill(-child.pid, signal); } catch { /* all gone already */ } };
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { if (running) kill(running, "SIGKILL"); process.exit(1); });

function run(name, seconds, ...args) {
  return new Promise((done) => {
    const began = Date.now(), child = spawn(process.execPath, [path.join(HERE, name + ".mjs"), ...args], { cwd: path.join(HERE, ".."), env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const bad = [];
    let late = false, rest = "", last = "";
    running = child;
    const line = (l) => { if (/^\s*FAIL\b/.test(l)) bad.push(l.trim()); if (l.trim()) last = l.trim(); };
    child.stdout.on("data", (d) => { process.stdout.write(d); rest += d; const lines = rest.split("\n"); rest = lines.pop(); lines.forEach(line); });
    child.stderr.on("data", (d) => { process.stderr.write(d); for (const l of String(d).split("\n")) if (/error|exist|cannot|no browser|build/i.test(l) && !/^\s*at /.test(l)) last = l.trim(); });
    const timer = setTimeout(() => { late = true; kill(child, "SIGKILL"); }, seconds * 1000);
    let over = false;
    const end = (code) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      line(rest);
      kill(child, "SIGKILL");      // a server or a browser it left behind
      running = null;
      const took = Math.round((Date.now() - began) / 1000);
      // It counts only when it ended well by itself: no FAIL line may be hidden behind an exit of 0.
      const why = late ? `stopped after ${seconds} seconds` : bad.length ? `${bad.length} failed` : code !== 0 ? `ended with ${code}: ${last.slice(0, 200)}` : "";
      done({ name: [name, ...args].join(" "), took, bad, why });
    };
    child.on("error", (e) => { last = String(e.message); end("no start"); });
    child.on("close", (code, signal) => end(code ?? signal));
  });
}

const all = [];
for (const [name, seconds, ...args] of wanted) {
  console.log(`\n════ ${[name, ...args].join(" ")} ════`);
  if (!existsSync(path.join(HERE, name + ".mjs"))) { all.push({ name, took: 0, bad: [], why: "there is no such file" }); continue; }
  all.push(await run(name, Number(process.env.PROBE_LIMIT) || seconds, ...args));
}
console.log("\n════ How they went ════");
for (const r of all) {
  console.log(`${r.why ? "FAIL" : "ok  "}  ${r.name.padEnd(34)} ${String(r.took).padStart(4)} s${r.why ? "   " + r.why : ""}`);
  for (const l of r.bad.slice(0, 12)) console.log("        " + l.slice(0, 240));
  if (r.bad.length > 12) console.log(`        … and ${r.bad.length - 12} more, above`);
}
const failed = all.filter((r) => r.why).length;
if (env.SHOTS) console.log("\nPictures: " + env.SHOTS);
console.log(failed ? `\n${failed} of ${all.length} failed` : `\nall ${all.length} passed`);
process.exit(failed ? 1 : 0);
