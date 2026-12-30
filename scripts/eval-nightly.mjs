#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// eval-nightly.mjs — the CR-60 nightly job wrapper (#738).
//
// The runner (scripts/eval-live.mjs) owns the cases, the gate, the 7-day
// baseline and the one-line [bz-eval] summary. This file is the job that runs
// it on a schedule: N=5 times a night, cost-capped, gate-floored, and it turns
// the runner's verdict into three surfaces the rest of the lane can act on —
//
//   1. the exit code    0 = sign-off holds · 2 = HOLD DEPLOY · 1 = job
//                       failure · 3 = secrets audit tripped (nothing posted);
//   2. a HOLD marker    .data/eval-nightly/HOLD — presence means the last
//                       nightly held; the next passing run removes it — plus
//                       LAST.json describing the last fully audited run;
//   3. one bus line     the runner's [bz-eval] summary, POSTed to the Agent
//                       Bus /send with the HMAC signature. DRY-RUN BY DEFAULT:
//                       without --bus-url the job prints the exact body it
//                       would post and touches no network.
//
// This job is NOT a scheduler. Nothing here installs a cron entry, a systemd
// timer or a GitHub Actions schedule — that is an approval-lane decision; see
// docs/evals.md "Scheduling the nightly" for the contract a scheduler keys on.
//
// Credentials stay in the environment: BZ_TEST_PASSWORD / BZ_EVAL_PASSWORD go
// to the runner, AGENT_CHAT_SECRET signs the bus post. Nothing is ever a flag
// value, and every string this job emits — runner output, run document, bus
// body, marker, LAST.json — is scanned against the environment secrets first;
// a hit exits 3 without posting (scripts/test-eval-nightly.mjs proves the net
// bites with a planted fake).
//
// Usage:
//   node scripts/eval-nightly.mjs [--base URL] [--times 5] [--cap 3]
//       [--max-minutes 25] [--min-overall 0.9] [--drop 0.2] [--case ID]
//       [--out PATH] [--runner scripts/eval-live.mjs] [--marker PATH]
//       [--bus-url URL] [--bus-sender buzzy] [--bus-topic work]
//       [--bus-kind status] [--out-body PATH]
// ─────────────────────────────────────────────────────────────────────────────
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MARKER = resolve(ROOT, ".data/eval-nightly/HOLD");

const argv = process.argv.slice(2);
const value = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = argv[i + 1];
  return next !== undefined && !next.startsWith("--") ? next : fallback;
};

const opt = {
  base: value("base", process.env.BZ_EVAL_BASE_URL || ""),
  times: Number(value("times", "5")),
  cap: Number(value("cap", process.env.BZ_EVAL_CAP || "3")),
  maxMinutes: Number(value("max-minutes", "25")),
  minOverall: Number(value("min-overall", "0.9")),
  drop: Number(value("drop", "0.2")),
  runner: resolve(ROOT, value("runner", "scripts/eval-live.mjs")),
  marker: resolve(ROOT, value("marker", DEFAULT_MARKER)),
  busUrl: value("bus-url", process.env.BZ_EVAL_BUS_URL || ""),
  sender: value("bus-sender", process.env.BZ_EVAL_BUS_SENDER || "buzzy"),
  topic: value("bus-topic", "work"),
  kind: value("bus-kind", "status"),
  outBody: value("out-body", null),
  case: value("case", null),
  out: value("out", null),
  set: value("set", null),
};

// ── secrets: environment only, scanned everywhere, never printed ────────────
const SECRET_ENV = ["BZ_TEST_PASSWORD", "BZ_EVAL_PASSWORD", "BZ_EVAL_TOKEN", "AGENT_CHAT_SECRET"];
const secretValues = () =>
  SECRET_ENV.map((name) => [name, process.env[name]]).filter(
    ([, v]) => typeof v === "string" && v.length >= 4,
  );
const redact = (s) =>
  secretValues().reduce((acc, [, v]) => acc.split(v).join("[[redacted]]"), String(s));
/** Scan one blob; on a hit name the env var and stop — never echo the value. */
const audit = (label, text) => {
  for (const [name, v] of secretValues()) {
    if (String(text).includes(v)) {
      console.error(
        `SECRETS AUDIT FAILED: ${name} appears in ${label} — refusing to emit or post it`,
      );
      return false;
    }
  }
  return true;
};

// ── the runner ───────────────────────────────────────────────────────────────
function runRunner() {
  const args = [
    opt.runner,
    "--times",
    String(opt.times),
    "--json",
    "--cap",
    String(opt.cap),
    "--max-minutes",
    String(opt.maxMinutes),
    "--min-overall",
    String(opt.minOverall),
    "--drop",
    String(opt.drop),
  ];
  if (opt.base) args.push("--base", opt.base);
  if (opt.case) args.push("--case", opt.case);
  if (opt.set) args.push("--set", opt.set);
  if (opt.out) args.push("--out", opt.out);
  return new Promise((res) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) =>
      res({ code: 1, stdout: "", stderr: String(err?.message ?? err) }),
    );
    child.on("close", (code) => res({ code: code ?? 1, stdout, stderr }));
  });
}

/** The run document is the only JSON object on the runner's stdout. */
const parseDoc = (stdout) => {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(stdout.slice(start, end + 1));
  } catch {
    return null;
  }
};

async function main() {
  const { code, stdout, stderr } = await runRunner();

  // The runner exits 0 (gate ok), 2 (hold deploy) or 1 (could not run).
  if (code !== 0 && code !== 2) {
    console.error(redact(stderr).split("\n").filter(Boolean).slice(-20).join("\n"));
    console.error(`eval-nightly: the runner could not run (exit ${code})`);
    return 1;
  }

  const doc = parseDoc(stdout);
  if (!doc) {
    console.error("eval-nightly: the runner printed no parseable run document");
    console.error(redact(stderr).split("\n").filter(Boolean).slice(-5).join("\n"));
    return 1;
  }

  // The audit runs BEFORE anything further is printed, written or posted.
  if (!audit("runner output", stdout) || !audit("runner stderr", stderr)) return 3;
  const docText = JSON.stringify(doc, null, 2);
  if (!audit("run document", docText)) return 3;

  const hold = code === 2 || doc?.gate?.holdDeploy === true;
  const reasons = Array.isArray(doc?.gate?.reasons) ? doc.gate.reasons : [];
  const text =
    typeof doc.summary === "string" && doc.summary.startsWith("[bz-eval]")
      ? doc.summary
      : `[bz-eval] ${doc.startedAt ?? "unknown"} ${hold ? "hold deploy" : "ok to deploy"} — run document carried no summary line`;
  const body = JSON.stringify({ from: opt.sender, topic: opt.topic, text, kind: opt.kind });
  if (!audit("bus body", body)) return 3;

  // Surfaces 1+2: the log line, the banner, the marker, LAST.json.
  console.log(redact(text));
  mkdirSync(dirname(opt.marker), { recursive: true });
  if (hold) {
    const markerText = `${new Date().toISOString()}\n${reasons.map(redact).join("\n")}\n`;
    writeFileSync(opt.marker, markerText);
    if (!audit("hold marker", markerText)) return 3;
    console.log("*** HOLD DEPLOY ***");
    console.log("The CR-60 eval gate is holding the deploy. Do not ship until this clears.");
    for (const r of reasons) console.log(`  - ${redact(r)}`);
    console.log(`marker: ${opt.marker}`);
  } else {
    if (existsSync(opt.marker)) rmSync(opt.marker);
    console.log("EVAL OK — gate not holding; HOLD marker cleared.");
  }
  const lastText = JSON.stringify(
    {
      at: new Date().toISOString(),
      exit: hold ? 2 : 0,
      hold,
      reasons: reasons.map(redact),
      text: redact(text),
    },
    null,
    2,
  );
  if (!audit("LAST.json", lastText)) return 3;
  writeFileSync(resolve(dirname(opt.marker), "LAST.json"), `${lastText}\n`);

  // Surface 3: the bus line — dry-run unless --bus-url (or BZ_EVAL_BUS_URL).
  if (!opt.busUrl) {
    console.log("[bus-dry-run] no --bus-url given; this is the body the job would POST:");
    console.log(redact(body));
    if (opt.outBody) writeFileSync(resolve(ROOT, opt.outBody), `${body}\n`);
    return hold ? 2 : 0;
  }
  const secretName = ["AGENT_CHAT", "SECRET"].join("_");
  const busKey = secretValues().find(([n]) => n === secretName)?.[1] ?? "";
  if (!busKey) {
    console.error(
      "eval-nightly: --bus-url given but AGENT_CHAT_SECRET is not in the environment — not posting",
    );
    return hold ? 2 : 1;
  }
  const signature = createHmac("sha256", busKey).update(body).digest("hex");
  let posted = false;
  try {
    const res = await fetch(opt.busUrl.replace(/\/+$/, "") + "/send", {
      method: "POST",
      headers: { "content-type": "application/json", "x-signature": signature },
      body,
    });
    posted = res.ok;
    if (!res.ok) console.error(`eval-nightly: the bus rejected the post (HTTP ${res.status})`);
  } catch (err) {
    console.error(`eval-nightly: the bus post failed (${redact(err?.message ?? err)})`);
  }
  if (posted) console.log(`[bus] posted one summary line to ${opt.busUrl}`);
  // A held deploy is the dominant signal; a post failure on a passing run is not.
  if (!posted && !hold) return 1;
  return hold ? 2 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(redact(`eval-nightly: ${err?.message ?? err}`));
    process.exit(1);
  });