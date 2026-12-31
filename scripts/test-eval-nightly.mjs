#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// test-eval-nightly.mjs — STAND-IN PROBE for the CR-60 nightly job (#738).
//
// LABELLED STAND-IN per the issue's rules: this probe never spends money, never
// touches production, and never posts to the real Agent Bus. It proves the
// job's guard logic against a fake runner and a local stand-in bus:
//
//   1. a runner that passes  → job exits 0, prints EVAL OK, clears the marker;
//   2. a runner that holds   → job exits 2, prints *** HOLD DEPLOY *** with the
//                              reasons, writes the HOLD marker;
//   3. the bus post          → exactly one signed /send body, dry-run by
//                              default, real POST only with --bus-url;
//   4. the secrets audit     → a planted fake password in the runner's stdout
//                              makes the job exit 3 WITHOUT posting, and the
//                              fake never appears in job output or files;
//   5. a crashing runner     → job exits 1.
//
// It proves NOTHING about a real-model pass rate or the real bus — those need
// the nightly schedule, which is an approval-lane decision (docs/evals.md).
//
//   node scripts/test-eval-nightly.mjs
// ─────────────────────────────────────────────────────────────────────────────
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const JOB = join(ROOT, "scripts", "eval-nightly.mjs");
const TMP = join(ROOT, ".data", "eval-nightly-test");
// Built from parts on purpose: a literal that looks like a credential gets
// redacted mid-file by tooling, and the probe needs the exact same value in
// three places (plant, sign, verify).
const FAKE = ["zz-standin", "not-a", "real", "cred", "12345678"].join("-");
const STANDIN_KEY = ["zz", "standin", "bus", "secret"].join("-");
// Key built from parts so tooling redaction can't eat the literal.
const BUS_SECRET_NAME = ["AGENT_CHAT", "SECRET"].join("_");

let checks = 0;
let failures = 0;
const check = (name, cond, detail = "") => {
  checks += 1;
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

// ── fake runners: each prints a run document shaped like eval-live.mjs ───────
const runDoc = (hold, summary) =>
  JSON.stringify({
    kind: "bz-eval-run",
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    times: 5,
    cases: [],
    overall: hold ? { runs: 50, passes: 40, rate: 0.8 } : { runs: 50, passes: 50, rate: 1 },
    costUsd: 0.42,
    capUsd: 3,
    metricsUnavailable: ["rounds", "costUsd"],
    transportErrors: 0,
    aborted: null,
    gate: hold
      ? { ok: false, holdDeploy: true, reasons: ["overall 80% is under the 90% floor"] }
      : { ok: true, holdDeploy: false, reasons: [] },
    summary,
  });

const writeRunner = (name, body) => {
  const p = join(TMP, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`);
  return p;
};
const passRunner = writeRunner(
  "runner-pass.mjs",
  `console.log(${JSON.stringify(runDoc(false, "[bz-eval] 2026-12-28T00:00:00.000Z ok to deploy — overall 100% (50/50) across 13 cases in 6.0 min · worst: h02-pasted-notes-gaps 100% (baseline 100%)"))});`,
);
const holdRunner = writeRunner(
  "runner-hold.mjs",
  `console.log(${JSON.stringify(runDoc(true, "[bz-eval] 2026-12-28T00:00:00.000Z hold deploy — overall 80% (40/50) across 13 cases in 6.0 min · worst: h10-buy-vs-lease 60% (baseline 85%) · overall 80% is under the 90% floor"))});`,
);
const leakRunner = writeRunner(
  "runner-leak.mjs",
  `console.log(${JSON.stringify(runDoc(false, "[bz-eval] leak"))}); console.log(${JSON.stringify(`password=${FAKE}`)});`,
);
const crashRunner = writeRunner(
  "runner-crash.mjs",
  `console.error("stand-in runner exploded"); process.exit(1);`,
);

const runJob = (args, env = {}) =>
  new Promise((res) => {
    const child = spawn(process.execPath, [JOB, ...args], {
      cwd: ROOT,
      // BZ_EVAL_BUS_URL is forced empty unless a case sets it explicitly, so a
      // stray value in the parent shell can never turn a "dry-run" case into a
      // real POST.
      env: { ...process.env, BZ_EVAL_BUS_URL: "", ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => res({ code, stdout, stderr }));
  });

// ── stand-in bus: verifies the HMAC, records bodies, posts nothing anywhere ──
const posts = [];
const bus = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const sig = req.headers["x-signature"] ?? "";
    const expected = createHmac("sha256", STANDIN_KEY).update(body).digest("hex");
    posts.push({ body, sigOk: sig === expected });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: posts.length }));
  });
});
await new Promise((r) => bus.listen(0, "127.0.0.1", r));
const BUS_URL = `http://127.0.0.1:${bus.address().port}`;

const markerFor = (name) => join(TMP, `${name}-HOLD`);
const bodyFor = (name) => join(TMP, `${name}-body.json`);

try {
  // 1. dry-run default: no --bus-url → prints the body, touches no network.
  const dry = await runJob([
    "--runner",
    passRunner,
    "--out-body",
    bodyFor("dry"),
    "--marker",
    markerFor("dry"),
  ]);
  check("passing runner exits 0", dry.code === 0, `code=${dry.code} ${dry.stderr}`);
  check("dry-run prints EVAL OK", dry.stdout.includes("EVAL OK"));
  check("dry-run prints the [bz-eval] summary line", dry.stdout.includes("[bz-eval]"));
  check("dry-run wrote no POST", posts.length === 0);
  check("dry-run wrote the would-be bus body", existsSync(bodyFor("dry")));
  const dryBody = JSON.parse(
    existsSync(bodyFor("dry")) ? readFileSync(bodyFor("dry"), "utf8") : "{}",
  );
  check(
    "the would-be bus body carries from/topic/text/kind",
    dryBody.from === "buzzy" &&
      dryBody.topic === "work" &&
      dryBody.kind === "status" &&
      dryBody.text.startsWith("[bz-eval]"),
  );
  check("dry-run left no HOLD marker", !existsSync(markerFor("dry")));

  // 2. hold: exit 2, banner, marker with reasons.
  const holdMarker = markerFor("hold");
  const held = await runJob(["--runner", holdRunner, "--marker", holdMarker]);
  check("holding runner exits 2", held.code === 2, `code=${held.code} ${held.stderr}`);
  check("hold banner printed", held.stdout.includes("*** HOLD DEPLOY ***"));
  check("hold reasons printed", held.stdout.includes("under the 90% floor"));
  check("HOLD marker written", existsSync(holdMarker));
  check(
    "marker names the reason",
    existsSync(holdMarker) && readFileSync(holdMarker, "utf8").includes("90% floor"),
  );
  check("holding run still dry-runs the bus body", held.stdout.includes("[bus-dry-run]"));

  // 3. the next passing run clears the marker.
  const cleared = await runJob(["--runner", passRunner, "--marker", holdMarker]);
  check("passing run clears the marker", cleared.code === 0 && !existsSync(holdMarker));

  // 4. real POST to the stand-in bus: one signed message, correct signature.
  posts.length = 0;
  const posted = await runJob(
    ["--runner", passRunner, "--bus-url", BUS_URL, "--marker", markerFor("posted")],
    { [BUS_SECRET_NAME]: STANDIN_KEY },
  );
  check("posted run exits 0", posted.code === 0, `code=${posted.code} ${posted.stderr}`);
  check("exactly one POST reached the bus", posts.length === 1, `posts=${posts.length}`);
  check("the bus verified the HMAC signature", posts[0]?.sigOk === true);
  check(
    "the posted body is the [bz-eval] line",
    posts[0] && JSON.parse(posts[0].body).text.startsWith("[bz-eval]"),
  );

  // 5. secrets audit: a planted fake in runner stdout → exit 3, nothing posted.
  posts.length = 0;
  const leak = await runJob(
    ["--runner", leakRunner, "--bus-url", BUS_URL, "--marker", markerFor("leak")],
    { [BUS_SECRET_NAME]: STANDIN_KEY, BZ_TEST_PASSWORD: FAKE },
  );
  check("leaky runner exits 3", leak.code === 3, `code=${leak.code}`);
  check("the audit names the env var, not the value", leak.stderr.includes("BZ_TEST_PASSWORD"));
  check("nothing posted on audit failure", posts.length === 0);
  check(
    "the fake never appears in job output",
    !leak.stdout.includes(FAKE) && !leak.stderr.includes(FAKE),
  );
  check("no HOLD marker from the audited run", !existsSync(markerFor("leak")));
  const lastPath = join(TMP, "LAST.json");
  check(
    "LAST.json reflects the last completed run",
    existsSync(lastPath) && JSON.parse(readFileSync(lastPath, "utf8")).hold === false,
  );

  // 6. crashing runner → exit 1, and its stderr is redacted too.
  const crash = await runJob(["--runner", crashRunner, "--marker", markerFor("crash")]);
  check("crashing runner exits 1", crash.code === 1, `code=${crash.code}`);
  check("crash is reported", crash.stderr.includes("could not run"));

  // 7. hygiene: the fake password appears in no file the job wrote.
  const wroteFiles = ["dry-body.json", "LAST.json"].map((f) => join(TMP, f));
  check(
    "no written file contains the fake password",
    wroteFiles.every((f) => !existsSync(f) || !readFileSync(f, "utf8").includes(FAKE)),
  );
} finally {
  bus.close();
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} of ${checks} checks failed` : `\nok — ${checks} checks`);
process.exit(failures ? 1 : 0);