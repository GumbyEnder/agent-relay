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
//       every document is a dry-run, a --run file is missing/invalid/empty,
//       an explicit --baseline is missing/malformed/a dry-run document, or
//       --previous is missing/invalid/empty/a dry-run document. "Unknown" is
//       never "pass" — a fail-open here withholds nothing, so every one of
//       these refuses the verdict instead of shrinking the evidence.
//
// Rules (same as the runner's gate, re-checked here so a deploy script gets a
// verdict even from a run document written by an older runner):
//   - any case at or above `--drop` (default 0.20) below its baseline rate, or
//     below the previous run's rate when --previous is given;
//   - overall rate under `--min-overall` (default 0.90) — checked on EVERY
//     evaluated run, not just the newest;
//   - an aborted run, or a run whose transport errors dominate;
//   - the runner's own gate hold — honoured on EVERY evaluated run, not just
//     the newest;
//   - a run document with dryRun:true is EXCLUDED — a mock run is not evidence,
//     and one passed as --previous or --baseline is invalid evidence (exit 2).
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
//   rules bite otherwise. That implied default is the ONLY optional baseline:
//   an explicit --baseline must exist and be a valid, non-dry-run baseline
//   document, or the gate exits 2 instead of silently dropping the diff.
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

/**
 * Mock/stand-in markers of a dry-run document. A mock run is never evidence —
 * not as a --run, not as --previous, not as --baseline (HOLD #20448 (4)).
 * The runner stamps `dryRun: true` + `origin: "dry-run"`; the other markers
 * are defensive in case a stand-in carries a different shape.
 */
const isDryDoc = (doc) =>
  !!doc && (doc.dryRun === true || doc.origin === "dry-run" || doc.transport === "mock");

const readRun = (path) => {
  if (!existsSync(path)) return { path, error: `no such file: ${path}` };
  try {
    const doc = JSON.parse(readFileSync(path, "utf8"));
    if (doc?.kind !== "bz-eval-run" || !Array.isArray(doc.cases))
      return { path, error: `not a bz-eval-run document: ${path}` };
    // Empty evidence (HOLD #20448 (2)): a document with zero evaluated cases
    // says nothing about the model — whether or not it carries a claimed
    // overall, there is no per-case evidence behind the number. Refuse it
    // like an unreadable document instead of letting it slide as a "pass".
    const evaluated = doc.cases.filter((c) => c && typeof c.rate === "number").length;
    if (!evaluated) {
      const hasOverall = !!(doc.overall && typeof doc.overall.rate === "number");
      return {
        path,
        error: `empty evidence (zero evaluated cases${
          hasOverall ? "; the claimed overall has no cases behind it" : " and no overall result"
        }): ${path}`,
      };
    }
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
    if (r.error || isDryDoc(r.doc)) continue;
    if (!best || String(r.doc.startedAt ?? "") > String(best.doc.startedAt ?? "")) best = r;
  }
  return best;
};

function main() {
  // Dangling value-flags are invalid evidence requests, never silently
  // dropped (HOLD #20448 (1)): a --run with no file behind it is as missing
  // as a file that does not exist.
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag !== "--run" && flag !== "--baseline" && flag !== "--previous") continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      console.error(`eval-gate: ${flag} given without a file argument`);
      return 2;
    }
  }
  const runFlags = argv.filter((a) => a === "--run").length;
  if (runFlags !== opt.runs.length) {
    console.error("eval-gate: --run given without a file argument");
    return 2;
  }
  // Gather the run documents: explicit --run wins; otherwise the newest in history.
  let documents = opt.runs.length ? opt.runs.map(readRun) : [];
  if (!documents.length) {
    const newest = newestRun(opt.history);
    if (newest) documents = [newest];
  }
  const bad = documents.filter((d) => d.error);
  const real = documents.filter((d) => !d.error && !isDryDoc(d.doc));
  const dry = documents.filter((d) => !d.error && isDryDoc(d.doc));

  // HOLD #20448 (1)+(2): EVERY file passed via --run must exist and be valid,
  // non-empty evidence. A missing, unreadable, malformed or empty document
  // beside a good one refuses the verdict (exit 2) instead of being silently
  // dropped — shrinking the evidence must never widen the verdict.
  if (bad.length) {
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

  // Baseline (HOLD #20448 (3)+(4)): an EXPLICIT --baseline is evidence the
  // caller asked for — a missing, unparseable, schema-invalid or dry-run file
  // refuses the verdict instead of silently dropping the per-case drop
  // checks. Only the implied default (evals/baseline.json, which nobody
  // passed) stays optional, as documented: "when it exists". An implied
  // default that EXISTS but is not a valid baseline is refused too — a
  // malformed committed baseline must not quietly disable the diff.
  const baselineExplicit = wants("baseline");
  let baselineCases = null;
  if (opt.baseline) {
    if (!existsSync(opt.baseline)) {
      if (baselineExplicit) {
        console.error(`eval-gate: --baseline file not found: ${opt.baseline}`);
        return 2;
      }
      // implied default, absent — documented as optional
    } else {
      let b;
      try {
        b = JSON.parse(readFileSync(opt.baseline, "utf8"));
      } catch {
        b = undefined;
      }
      const problem =
        b === undefined
          ? "is not readable JSON"
          : isDryDoc(b)
            ? "is a dry-run document — a mock run is not evidence"
            : !(
                b &&
                typeof b === "object" &&
                !Array.isArray(b) &&
                b.cases &&
                typeof b.cases === "object" &&
                !Array.isArray(b.cases) &&
                Object.values(b.cases).every((c) => c && typeof c === "object")
              )
              ? "is not a valid baseline document (expected { cases: { <id>: { rate } } } — a run document's cases array is not a baseline)"
              : null;
      if (problem) {
        console.error(`eval-gate: --baseline ${problem}: ${opt.baseline}`);
        return 2;
      }
      baselineCases = b.cases;
    }
  }
  // Previous run: explicit document, else the newest history doc older than the
  // newest evaluated one (the runner already embeds previousRun when it had one).
  // A dry-run document passed as --previous is a mock run, not evidence
  // (HOLD #20448 (4)) — refuse it instead of diffing the real run against a
  // stand-in.
  let previousDoc = null;
  if (opt.previous) {
    const r = readRun(opt.previous);
    if (r.error) {
      console.error(`eval-gate: ${r.error}`);
      return 2;
    }
    if (isDryDoc(r.doc)) {
      console.error(
        `eval-gate: --previous is a dry-run document — a mock run is not evidence: ${opt.previous}`,
      );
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
    const runBefore = regressions.length;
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
    // HOLD #20448 (5): the overall floor and the runner's own hold apply to
    // EVERY evaluated run, not just the newest — an older run under the floor
    // or holding the deploy withholds sign-off exactly like a newer one.
    const runOverall = doc.overall;
    if (runOverall && typeof runOverall.rate === "number" && runOverall.rate < opt.minOverall - 1e-9) {
      regressions.push({
        id: "__overall__",
        kind: "floor",
        rate: runOverall.rate,
        baseline: opt.minOverall,
        delta: +(runOverall.rate - opt.minOverall).toFixed(4),
        detail: `overall ${pct(runOverall.rate)} is under the ${pct(opt.minOverall)} floor (${path})`,
      });
    }
    const runGateHold =
      doc.gate?.holdDeploy === true ||
      (doc.gate && doc.gate.ok === false && Array.isArray(doc.gate.reasons));
    if (runGateHold && regressions.length === runBefore) {
      // The re-check found nothing for THIS run, but the runner said hold —
      // carry its reasons through so the verdict says hold too. A hold with
      // no reasons still holds: unknown is never pass.
      const reasons = Array.isArray(doc.gate?.reasons) ? doc.gate.reasons : [];
      for (const r of reasons) {
        regressions.push({
          id: "__runner__",
          kind: "drop",
          rate: null,
          baseline: null,
          delta: null,
          detail: `${r} (${path})`,
        });
      }
      if (!reasons.length) {
        regressions.push({
          id: "__runner__",
          kind: "drop",
          rate: null,
          baseline: null,
          delta: null,
          detail: `the runner's gate held the deploy without listing reasons (${path})`,
        });
      }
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