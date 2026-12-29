#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// eval-gate.mjs — CR-60 (#738): the verdict helper for deploy scripts.
//
// scripts/eval-live.mjs owns the run; this file owns the *verdict* a deploy
// script reads. It takes run documents (one or more), optionally a baseline
// (evals/baseline.json) and the gate thresholds, and emits exactly one JSON
// object on stdout:
//
//   {
//     "ok": false,                       // sign-off holds when false
//     "regressions": [                   // one entry per withheld sign-off
//       { "id": "h10-buy-vs-lease",
//         "kind": "drop" | "floor" | "abort" | "transport" | "no-run",
//         "rate": 0.4, "baseline": 1.0, "delta": -0.6,
//         "detail": "fell 60 points vs baseline (40% vs 100%)" }
//     ],
//     "overall": { "runs": 15, "passes": 13, "rate": 0.867 },
//     "runs": [ { "path": "...", "startedAt": "...", "dryRun": false,
//                 "gate": { ... } } ]
//   }
//
// Exit codes (the contract deploy scripts key on):
//   0 — ok, sign-off holds
//   1 — regression: sign-off is WITHHELD (the gate bit)
//   2 — the gate could not be computed: no run documents given, none readable,
//       or every document is a dry-run. "Unknown" is never "pass".
//
// Rules (same as the runner's gate, re-checked here so a deploy script gets a
// verdict even from a run document written by an older runner):
//   - any case at or above `--drop` (default 0.20) below its baseline rate, or
//     below the previous run's rate when --previous is given;
//   - overall rate under `--min-overall` (default 0.90);
//   - an aborted run, or a run whose transport errors dominate;
//   - a run document with dryRun:true is EXCLUDED — a mock run is not evidence.
//
// Usage:
//   node scripts/eval-gate.mjs --run evals/history/2026-12-29T00-00-00Z.json \
//       [--baseline evals/baseline.json] [--previous <run.json>] \
//       [--min-overall 0.9] [--drop 0.2] [--allow-empty-history]
//
//   With no --run: reads the newest non-dry-run document in evals/history.
//   --previous: an explicit previous run document for the regression diff;
//   with no --baseline and no --previous, per-case drops are judged against
//   evals/baseline.json when it exists, and only the overall floor + abort
//   rules bite otherwise.
// ─────────────────────────────────────────────────────────────────────────────
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HISTORY_DIR = join(ROOT, "evals", "history");

const argv = process.argv.slice(2);
const value = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = argv[i + 1];
  return next !== undefined && !next.startsWith("--") ? next : fallback;
};
const wants = (name) => argv.includes(`--${name}`);

const opt = {
  runs: argv
    .map((a, i) => (a === "--run" ? argv[i + 1] : null))
    .filter(Boolean)
    .map((p) => resolve(ROOT, p)),
  baseline: value("baseline", join(ROOT, "evals", "baseline.json")),
  previous: value("previous") ? resolve(ROOT, value("previous")) : null,
  minOverall: Number(value("min-overall", "0.9")),
  drop: Number(value("drop", "0.2")),
  history: resolve(ROOT, value("history", HISTORY_DIR)),
};

const pct = (r) => `${Math.round(r * 100)}%`;

const readRun = (path) => {
  if (!existsSync(path)) return { path, error: `no such file: ${path}` };
  try {
    const doc = JSON.parse(readFileSync(path, "utf8"));
    if (doc?.kind !== "bz-eval-run" || !Array.isArray(doc.cases))
      return { path, error: `not a bz-eval-run document: ${path}` };
    return { path, doc };
  } catch (err) {
    return { path, error: `unreadable: ${err?.message ?? err}` };
  }
};

/** The newest non-dry-run document in the history directory. */
const newestRun = (dir) => {
  if (!existsSync(dir)) return null;
  let best = null;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    const r = readRun(join(dir, file));
    if (r.error || r.doc.dryRun) continue;
    if (!best || String(r.doc.startedAt ?? "") > String(best.doc.startedAt ?? "")) best = r;
  }
  return best;
};

function main() {
  // Gather the run documents: explicit --run wins; otherwise the newest in history.
  let documents = opt.runs.length ? opt.runs.map(readRun) : [];
  if (!documents.length) {
    const newest = newestRun(opt.history);
    if (newest) documents = [newest];
  }
  const bad = documents.filter((d) => d.error);
  const real = documents.filter((d) => !d.error && d.doc.dryRun !== true);
  const dry = documents.filter((d) => !d.error && d.doc.dryRun === true);

  if (bad.length && !real.length) {
    console.error(`eval-gate: ${bad.map((b) => b.error).join("; ")}`);
    return 2;
  }
  if (!real.length) {
    console.error(
      dry.length
        ? `eval-gate: only dry-run documents found (${dry.length}) — a mock run is not evidence; refusing to issue a verdict`
        : "eval-gate: no run documents given and evals/history is empty — refusing to issue a verdict",
    );
    return 2;
  }

  // Baseline: explicit file, or the committed evals/baseline.json when present.
  let baselineCases = null;
  if (opt.baseline && existsSync(opt.baseline)) {
    try {
      const b = JSON.parse(readFileSync(opt.baseline, "utf8"));
      if (b?.cases && typeof b.cases === "object") baselineCases = b.cases;
    } catch {
      /* a malformed baseline is not a baseline */
    }
  }
  // Previous run: explicit document, else the newest history doc older than the
  // newest evaluated one (the runner already embeds previousRun when it had one).
  let previousDoc = null;
  if (opt.previous) {
    const r = readRun(opt.previous);
    if (r.error) {
      console.error(`eval-gate: ${r.error}`);
      return 2;
    }
    previousDoc = r.doc;
  }

  const regressions = [];
  const runsMeta = [];
  // Judge every given document; the newest one's overall rate is the headline.
  let newest = null;
  for (const { path, doc } of real) {
    if (!newest || String(doc.startedAt ?? "") > String(newest.doc.startedAt ?? "")) newest = { path, doc };
  }

  for (const { path, doc } of real) {
    const prevById = new Map(
      (previousDoc?.cases ?? doc.previousRun?.cases ?? []).map((c) => [c?.id, c]),
    );
    for (const c of doc.cases ?? []) {
      if (!c?.id || typeof c.rate !== "number") continue;
      const base =
        typeof c.baseline === "number"
          ? c.baseline
          : baselineCases?.[c.id]?.rate ?? prevById.get(c.id)?.rate ?? null;
      if (base !== null && typeof base === "number" && base - c.rate >= opt.drop - 1e-9) {
        regressions.push({
          id: c.id,
          kind: "drop",
          rate: c.rate,
          baseline: base,
          delta: +(c.rate - base).toFixed(4),
          detail: `fell ${Math.round((base - c.rate) * 100)} points (${pct(c.rate)} vs ${pct(base)}) in ${path}`,
        });
      }
    }
    if (doc.aborted) {
      regressions.push({
        id: "__run__",
        kind: "abort",
        rate: null,
        baseline: null,
        delta: null,
        detail: `the run aborted: ${doc.aborted} (${path})`,
      });
    }
    const totalRuns = (doc.cases ?? []).reduce((n, c) => n + (c.runs ?? 0), 0);
    const transportErrors = Number(doc.transportErrors ?? 0);
    if (totalRuns > 0 && transportErrors >= totalRuns) {
      regressions.push({
        id: "__run__",
        kind: "transport",
        rate: null,
        baseline: null,
        delta: null,
        detail: `every run was a transport error (${transportErrors}/${totalRuns}) — a provider outage, not a model failure (${path})`,
      });
    }
    runsMeta.push({
      path,
      startedAt: doc.startedAt ?? null,
      dryRun: doc.dryRun === true,
      overall: doc.overall ?? null,
      gate: doc.gate ?? null,
      summary: doc.summary ?? null,
    });
  }

  const overall = newest?.doc?.overall ?? null;
  if (overall && typeof overall.rate === "number" && overall.rate < opt.minOverall - 1e-9) {
    regressions.push({
      id: "__overall__",
      kind: "floor",
      rate: overall.rate,
      baseline: opt.minOverall,
      delta: +(overall.rate - opt.minOverall).toFixed(4),
      detail: `overall ${pct(overall.rate)} is under the ${pct(opt.minOverall)} floor (${newest.path})`,
    });
  }
  if (!newest) {
    regressions.push({
      id: "__run__",
      kind: "no-run",
      rate: null,
      baseline: null,
      delta: null,
      detail: "no real run document was evaluated",
    });
  }
  // The runner's own gate verdict on the newest document also holds the line:
  // if it said hold, this verdict says hold, even if a threshold differed.
  const newestGateHold =
    newest?.doc?.gate?.holdDeploy === true ||
    (newest?.doc?.gate && newest.doc.gate.ok === false && Array.isArray(newest.doc.gate.reasons));
  if (newestGateHold && !regressions.length) {
    for (const r of newest.doc.gate.reasons ?? []) {
      regressions.push({ id: "__runner__", kind: "drop", rate: null, baseline: null, delta: null, detail: String(r) });
    }
  }

  const verdict = {
    ok: regressions.length === 0,
    regressions,
    overall: overall
      ? { runs: overall.runs ?? null, passes: overall.passes ?? null, rate: overall.rate ?? null }
      : null,
    thresholds: { minOverall: opt.minOverall, drop: opt.drop },
    baseline: baselineCases ? opt.baseline : null,
    previousRun: previousDoc ? { startedAt: previousDoc.startedAt ?? null } : null,
    dryRunsExcluded: dry.length,
    runs: runsMeta,
  };
  console.log(JSON.stringify(verdict, null, 2));
  return verdict.ok ? 0 : 1;
}

process.exit(main());