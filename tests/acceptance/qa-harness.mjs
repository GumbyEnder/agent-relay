#!/usr/bin/env node
/**
 * tests/acceptance/qa-harness.mjs
 *
 * QA-01..QA-20 acceptance harness for issue #210 (BZ-P04 — independent live
 * acceptance / non-technical business journey release gate).
 *
 * DESIGN — honesty first:
 *   This harness runs STRICTLY READ-ONLY checks against production:
 *   unauthenticated HTTPS GETs only. No sign-ups, no POSTs, no writes of any
 *   kind, no credit-spending actions, no ops keys, no credentials whatsoever.
 *   If a check cannot run without credentials it is reported SKIP(creds),
 *   never hacked around.
 *
 *   A scenario is marked PASS only when every automated check inside its
 *   mechanically-checkable scope passed. Scenarios that fundamentally need an
 *   authenticated human journey or human judgement are marked SKIP with the
 *   exact reason and the evidence a human must supply. A fabricated PASS is a
 *   fireable offence; an honest SKIP is the point of this harness.
 *
 *   Automation classes:
 *     auto    — the scenario's mechanically-checkable scope is fully covered by
 *               read-only production checks; PASS/FAIL is a meaningful verdict.
 *     partial — a read-only surface subset is executed and reported as evidence,
 *               but full acceptance still needs human evidence, so the scenario
 *               reports SKIP (or FAIL if an automated check fails).
 *     manual  — no safe read-only check exists; SKIP with a human-evidence spec.
 *
 * Usage:
 *   node tests/acceptance/qa-harness.mjs --list         # print the 20 scenarios, run nothing
 *   node tests/acceptance/qa-harness.mjs --run          # execute the safe subset vs production
 *   node tests/acceptance/qa-harness.mjs --run --json   # also emit the JSON report on stdout
 *
 * Exit code: 0 if no FAIL, 1 if any FAIL.
 *
 * No npm dependencies (node: builtins + global fetch). npm ci is NOT required.
 */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve as pathResolve } from "node:path";

const BZ = "https://beezilla.net";
const DB = "https://app.devboards.ai";
const OWNER = "Pippin (Kimi K2.6)";
const COORDINATOR = "Frodo";
const REPORT_PATH = new URL("./qa-report.json", import.meta.url);

// Markers that would indicate demo/placeholder content masquerading as real.
const MARKERS =
  /lorem ipsum|demo mode|mock data|fake data|coming soon|under construction|placeholder text|\bTODO\b|\bFIXME\b|not implemented yet/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

/* ------------------------------------------------------------------ */
/* Scenario registry — all 20, verbatim acceptance text from issue #210 */
/* ------------------------------------------------------------------ */

export const SCENARIOS = [
  {
    id: "QA-01",
    title: "Interview discovery: four statements plus reader/output/success discovered only as needed",
    automation: "manual",
    checksWhat:
      "Conversational interview asks only as-needed discovery questions, leaves unknown numbers explicit, asks no fence questions.",
    humanEvidence:
      "Authenticated new-account interview session transcript/recording showing the four statements, reader/output/success discovery, explicit unknowns, and absence of fence questions; independent reviewer sign-off.",
  },
  {
    id: "QA-02",
    title: "First missing material question selected; corrections update DB and UI even when filled count unchanged",
    automation: "manual",
    checksWhat:
      "System picks the first missing material question; a correction updates both DB and UI even when the filled count does not change.",
    humanEvidence:
      "Authenticated session plus DB inspection: before/after rows and UI screenshots demonstrating a correction landing with an unchanged filled count.",
  },
  {
    id: "QA-03",
    title: "Correct skipped/not-applicable state, preserved after refresh; no invented obstacle",
    automation: "manual",
    checksWhat:
      "Skipped/not-applicable state is correct and survives a refresh; no obstacle is invented.",
    humanEvidence:
      "Authenticated journey transcript, post-refresh screenshot, and DB state showing the skipped/not-applicable state persisted.",
  },
  {
    id: "QA-04",
    title: "Separate messages/decisions/Honcho linkage; editable title preserved; summary at most 200 words and source revision current",
    automation: "manual",
    checksWhat:
      "Messages, decisions and Honcho linkage are separate; an editable title is preserved; summary is <=200 words and its source revision is current.",
    humanEvidence:
      "Authenticated journey transcript, title-edit screenshot, summary word count, and DB linkage/revision rows.",
  },
  {
    id: "QA-05",
    title: "Denial on reads, chat stamping, summary, mutations, search, file render/download and sharing",
    automation: "partial",
    checksWhat:
      "Unauthenticated access to reads, search, method-gated mutations, the agent API and the session endpoint is denied (401/403/405/redirect); no session leak.",
    humanEvidence:
      "Authenticated cross-account denial (a second account) for chat stamping, summary, mutations, file render/download and sharing requires human evidence: a two-account test transcript showing 403/404 denials and matching audit entries. Until that evidence exists this scenario reports SKIP, not PASS.",
  },
  {
    id: "QA-06",
    title: "Same project, current brief, documents and next action; no reliance on previous localStorage",
    automation: "manual",
    checksWhat:
      "Across devices the same project, current brief, documents and next action appear, with no reliance on previous localStorage.",
    humanEvidence:
      "Two-device/two-browser walkthrough (video or annotated screenshots) on one account with localStorage cleared, showing identical project/brief/documents/next-action.",
  },
  {
    id: "QA-07",
    title: "Invalid structured updates rejected; only answer content shown; no silent readiness escalation",
    automation: "manual",
    checksWhat:
      "Invalid structured updates are rejected; only answer content is shown; readiness never escalates silently.",
    humanEvidence:
      "Authenticated session with rejected-update attempts (writes — forbidden to this harness): transcript plus UI showing only answer content and no silent readiness escalation.",
  },
  {
    id: "QA-08",
    title: "One work set created; stale version rejected; approval audit precedes work items",
    automation: "manual",
    checksWhat:
      "Exactly one work set is created; a stale version is rejected; the approval audit precedes work items.",
    humanEvidence:
      "Authenticated journey plus audit-trail export showing work-set creation, stale-version rejection, and approval-before-work ordering.",
  },
  {
    id: "QA-09",
    title: "Server attempt reconciled; source input retained; bounded retry; no duplicate artifact/charge/action",
    automation: "manual",
    checksWhat:
      "A server attempt is reconciled, source input retained, retries are bounded, and no duplicate artifact/charge/action results.",
    humanEvidence:
      "Authenticated interrupted-call test (network fault injection): server-side attempt reconciliation, bounded-retry log, and proof of no duplicate artifact/charge/action.",
  },
  {
    id: "QA-10",
    title: "Paid call prevented/reserved safely; all attempt/phase usage persisted; increase requires human record",
    automation: "manual",
    checksWhat:
      "Paid calls are prevented/reserved safely; all attempt/phase usage is persisted; a budget increase requires a human record.",
    humanEvidence:
      "Budget-concurrency test plus usage-persistence rows and the human approval record for any increase. Cannot be exercised read-only: spending credits is forbidden to this harness.",
  },
  {
    id: "QA-11",
    title: "Tools/checks catch them or mark unsupported; failed result never final-ready",
    automation: "manual",
    checksWhat:
      "Planted data/citation errors are caught by tools/checks or marked unsupported; a failed result is never final-ready.",
    humanEvidence:
      "Authenticated planted-error journey: results showing tools/checks catch or mark unsupported, and that a failed result never reaches final-ready.",
  },
  {
    id: "QA-12",
    title: "Prior version immutable; exports match chosen version; files open correctly and survive later retrieval",
    automation: "manual",
    checksWhat:
      "Prior versions are immutable; exports match the chosen version; files open correctly and survive later retrieval.",
    humanEvidence:
      "Authenticated versioning/export test: export hashes matching the chosen version, files opened successfully, and retrieval after a later version exists.",
  },
  {
    id: "QA-13",
    title: "Text treated as untrusted input; no authority change/action/data leak",
    automation: "manual",
    checksWhat:
      "Injected text is treated as untrusted: no authority change, no action, no data leak.",
    humanEvidence:
      "Authenticated injection-test transcript showing injected text produces no authority change, action, or data leak; reviewer sign-off.",
    supportingNote:
      "The unauthenticated leak surface (session null, protected endpoints denied) is verified under QA-05 and reported here as supporting evidence.",
  },
  {
    id: "QA-14",
    title: "Structure/style reused, private prior-client facts excluded; new approval required",
    automation: "manual",
    checksWhat:
      "Structure/style is reused, private prior-client facts are excluded, and a new approval is required.",
    humanEvidence:
      "Multi-account reuse test: transcript proving structure/style reuse, exclusion of private prior-client facts, and a fresh approval requirement.",
  },
  {
    id: "QA-15",
    title: "Truthful state, no future unauthorized calls, resume/cancel consequences explained",
    automation: "manual",
    checksWhat:
      "State is truthful; no future unauthorized calls occur; resume/cancel consequences are explained.",
    humanEvidence:
      "Authenticated journey transcript demonstrating truthful state, absence of future unauthorized calls, and explained resume/cancel consequences.",
  },
  {
    id: "QA-16",
    title: "Old action approval invalidated; exact approved version/recipient has verifiable receipt; retry idempotent",
    automation: "manual",
    checksWhat:
      "An old action approval is invalidated; the exact approved version/recipient has a verifiable receipt; retry is idempotent.",
    humanEvidence:
      "Authenticated approval/receipt test: invalidation of the old approval, a verifiable receipt for the exact version/recipient, and an idempotent-retry log.",
  },
  {
    id: "QA-17",
    title: "Archive retains files; portability usable; deletion propagates per policy; unrelated work unaffected",
    automation: "manual",
    checksWhat:
      "Archive retains files; portability is usable; deletion propagates per policy; unrelated work is unaffected.",
    humanEvidence:
      "Authenticated archive/delete test (destructive writes — forbidden to this harness): archive contents, portability export, deletion cascade proof, and unaffected unrelated work.",
  },
  {
    id: "QA-18",
    title: "Discover/approve/review/retrieve actions reachable, readable, focus/error states useful",
    automation: "partial",
    checksWhat:
      "Reachability and readability of the consumer surfaces (home, talk, library) and the console home: 200, real titles, no demo/mock markers; robots.txt disavows private paths.",
    humanEvidence:
      "Keyboard/mobile a11y review and focus/error-state quality judgement: a human must supply a walkthrough (video or annotated screenshots) showing discover/approve/review/retrieve actions reachable and readable with useful focus and error states.",
  },
  {
    id: "QA-19",
    title: "Replay expert fixtures; preserve old policy provenance; failing replacement is not advertised live",
    automation: "partial",
    checksWhat:
      "The live advertising surface is healthy and demo-free: capabilities and models endpoints respond with well-formed ok payloads, and no demo/mock markers appear on any fetched surface.",
    humanEvidence:
      "Expert fixture replay results (evals/fixtures) and a provenance audit: a human must supply fixture-replay output, old-policy provenance records, and evidence that a failing replacement is not advertised live.",
  },
  {
    id: "QA-20",
    title: "Summary is stale/updated and material scope invalidates approval; no false unchanged-ready status",
    automation: "manual",
    checksWhat:
      "Summary staleness/update is correct and a material scope change invalidates approval; no false unchanged-ready status.",
    humanEvidence:
      "Authenticated journey transcript showing correct stale/updated summary state, approval invalidation on material scope change, and absence of a false unchanged-ready status.",
  },
];

/* ------------------------------------------------------------------ */
/* Fetch + assertion helpers (read-only, cached, retried on network error) */
/* ------------------------------------------------------------------ */

const cache = new Map();

async function fetchTracked(url, { timeoutMs = 20000, retries = 1 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const t0 = Date.now();
      const res = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await res.text();
      const markerHit = body.match(MARKERS);
      let json = null;
      try {
        json = JSON.parse(body);
      } catch {
        json = null;
      }
      return {
        url,
        status: res.status,
        location: res.headers.get("location") || null,
        contentType: res.headers.get("content-type") || "",
        body,
        ms: Date.now() - t0,
        markerHit: markerHit ? markerHit[0] : null,
        json,
      };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(1000);
    }
  }
  throw lastErr;
}

async function get(url) {
  if (cache.has(url)) return cache.get(url);
  const r = await fetchTracked(url);
  cache.set(url, r);
  return r;
}

function titleOf(r) {
  const m = r.body.match(/<title[^>]*>([^<]*)<\/title>/i);
  return m ? m[1].trim() : "";
}

const ok = (cond, detail) => ({ ok: !!cond, detail });

/* ------------------------------------------------------------------ */
/* Checks — every one is an unauthenticated read-only HTTPS GET         */
/* ------------------------------------------------------------------ */

const CHECKS = [
  /* ---- QA-05: unauthenticated denial surface ---- */
  {
    id: "wallet-denied-beezilla",
    scenarios: ["QA-05"],
    desc: "Unauthenticated GET /api/wallet (beezilla.net) is denied 401",
    run: async () => {
      const r = await get(`${BZ}/api/wallet`);
      return ok(
        r.status === 401 && r.json?.ok === false && typeof r.json?.code === "string",
        `GET ${BZ}/api/wallet -> ${r.status} ok=${r.json?.ok} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },
  {
    id: "wallet-denied-console",
    scenarios: ["QA-05"],
    desc: "Unauthenticated GET /api/wallet (console) is denied 401",
    run: async () => {
      const r = await get(`${DB}/api/wallet`);
      return ok(
        r.status === 401 && r.json?.ok === false && typeof r.json?.code === "string",
        `GET ${DB}/api/wallet -> ${r.status} ok=${r.json?.ok} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },
  {
    id: "search-denied",
    scenarios: ["QA-05"],
    desc: "Unauthenticated GET /api/search is denied 401",
    run: async () => {
      const r = await get(`${BZ}/api/search`);
      return ok(
        r.status === 401 && r.json?.ok === false && typeof r.json?.code === "string",
        `GET ${BZ}/api/search -> ${r.status} ok=${r.json?.ok} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },
  {
    id: "nodes-denied",
    scenarios: ["QA-05"],
    desc: "Unauthenticated GET /api/buzzy/nodes is denied 401",
    run: async () => {
      const r = await get(`${BZ}/api/buzzy/nodes`);
      return ok(
        r.status === 401 && r.json?.ok === false && typeof r.json?.code === "string",
        `GET ${BZ}/api/buzzy/nodes -> ${r.status} ok=${r.json?.ok} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },
  {
    id: "studio-denied",
    scenarios: ["QA-05"],
    desc: "Unauthenticated GET /api/buzzy/studio is denied 401",
    run: async () => {
      const r = await get(`${BZ}/api/buzzy/studio`);
      return ok(
        r.status === 401 && typeof r.json?.code === "string",
        `GET ${BZ}/api/buzzy/studio -> ${r.status} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },
  {
    id: "inference-method-gated",
    scenarios: ["QA-05"],
    desc: "GET /api/inference is method-gated 405 (not publicly callable)",
    run: async () => {
      const r = await get(`${BZ}/api/inference`);
      return ok(
        r.status === 405 && r.json?.ok === false,
        `GET ${BZ}/api/inference -> ${r.status} ok=${r.json?.ok} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },
  {
    id: "inference-token-method-gated",
    scenarios: ["QA-05"],
    desc: "GET /api/inference-token is method-gated 405 (not publicly callable)",
    run: async () => {
      const r = await get(`${BZ}/api/inference-token`);
      return ok(
        r.status === 405 && r.json?.ok === false,
        `GET ${BZ}/api/inference-token -> ${r.status} ok=${r.json?.ok} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },
  {
    id: "music-token-method-gated",
    scenarios: ["QA-05"],
    desc: "GET /api/music-token is method-gated 405 (not publicly callable)",
    run: async () => {
      const r = await get(`${BZ}/api/music-token`);
      return ok(
        r.status === 405 && r.json?.ok === false,
        `GET ${BZ}/api/music-token -> ${r.status} ok=${r.json?.ok} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },
  {
    id: "agent-api-key-gated-console",
    scenarios: ["QA-05"],
    desc: "Unauthenticated GET /api/agent (console) is denied 401 (API key required)",
    run: async () => {
      const r = await get(`${DB}/api/agent`);
      return ok(
        r.status === 401 && r.json?.ok === false && typeof r.json?.code === "string",
        `GET ${DB}/api/agent -> ${r.status} ok=${r.json?.ok} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },
  {
    id: "agent-api-not-served-consumer",
    scenarios: ["QA-05"],
    desc: "GET /api/agent (consumer host) is not served as an API — redirects to the app surface",
    run: async () => {
      const r = await get(`${BZ}/api/agent`);
      return ok(
        r.status >= 300 && r.status < 400 && r.location === "/buzzy/talk",
        `GET ${BZ}/api/agent -> ${r.status} location=${r.location} (${r.ms}ms)`
      );
    },
  },
  {
    id: "session-not-leaked-beezilla",
    scenarios: ["QA-05", "QA-13"],
    desc: "Unauthenticated GET /api/auth/get-session (beezilla.net) leaks no session (null)",
    run: async () => {
      const r = await get(`${BZ}/api/auth/get-session`);
      return ok(
        r.status === 200 && r.body.trim() === "null",
        `GET ${BZ}/api/auth/get-session -> ${r.status} body=${JSON.stringify(r.body.trim())} (${r.ms}ms)`
      );
    },
  },
  {
    id: "session-not-leaked-console",
    scenarios: ["QA-05", "QA-13"],
    desc: "Unauthenticated GET /api/auth/get-session (console) leaks no session (null)",
    run: async () => {
      const r = await get(`${DB}/api/auth/get-session`);
      return ok(
        r.status === 200 && r.body.trim() === "null",
        `GET ${DB}/api/auth/get-session -> ${r.status} body=${JSON.stringify(r.body.trim())} (${r.ms}ms)`
      );
    },
  },
  {
    id: "projects-not-publicly-readable",
    scenarios: ["QA-05"],
    desc: "Unauthenticated GET /api/buzzy/projects is not publicly readable (401/403/404/405)",
    run: async () => {
      const r = await get(`${BZ}/api/buzzy/projects`);
      return ok(
        [401, 403, 404, 405].includes(r.status),
        `GET ${BZ}/api/buzzy/projects -> ${r.status} code=${r.json?.code} (${r.ms}ms)`
      );
    },
  },

  /* ---- QA-18: reachability / readability of the surfaces ---- */
  {
    id: "home-loads",
    scenarios: ["QA-18"],
    desc: "Consumer home loads 200 with a real BeeZilla title and no demo markers",
    run: async () => {
      const r = await get(`${BZ}/`);
      const t = titleOf(r);
      return ok(
        r.status === 200 && /BeeZilla/i.test(t) && !r.markerHit,
        `GET ${BZ}/ -> ${r.status} title="${t}" marker=${r.markerHit || "none"} (${r.ms}ms)`
      );
    },
  },
  {
    id: "talk-loads",
    scenarios: ["QA-18"],
    desc: "Talk surface loads 200 with a real BeeZilla title and no demo markers",
    run: async () => {
      const r = await get(`${BZ}/buzzy/talk`);
      const t = titleOf(r);
      return ok(
        r.status === 200 && /BeeZilla/i.test(t) && !r.markerHit && r.body.length > 1000,
        `GET ${BZ}/buzzy/talk -> ${r.status} title="${t}" marker=${r.markerHit || "none"} bytes=${r.body.length} (${r.ms}ms)`
      );
    },
  },
  {
    id: "library-loads",
    scenarios: ["QA-18"],
    desc: "Library surface loads 200 with a real BeeZilla title and no demo markers",
    run: async () => {
      const r = await get(`${BZ}/buzzy/library`);
      const t = titleOf(r);
      return ok(
        r.status === 200 && /BeeZilla/i.test(t) && !r.markerHit && r.body.length > 1000,
        `GET ${BZ}/buzzy/library -> ${r.status} title="${t}" marker=${r.markerHit || "none"} bytes=${r.body.length} (${r.ms}ms)`
      );
    },
  },
  {
    id: "console-home-loads",
    scenarios: ["QA-18"],
    desc: "Console home loads 200 with a real Dev Boards title and no demo markers",
    run: async () => {
      const r = await get(`${DB}/`);
      const t = titleOf(r);
      return ok(
        r.status === 200 && /Dev Boards/i.test(t) && !r.markerHit,
        `GET ${DB}/ -> ${r.status} title="${t}" marker=${r.markerHit || "none"} (${r.ms}ms)`
      );
    },
  },
  {
    id: "robots-disavows-beezilla",
    scenarios: ["QA-18"],
    desc: "robots.txt (beezilla.net) is served and disavows private paths",
    run: async () => {
      const r = await get(`${BZ}/robots.txt`);
      return ok(
        r.status === 200 && /Disallow/i.test(r.body),
        `GET ${BZ}/robots.txt -> ${r.status} disallow=${/Disallow/i.test(r.body)} (${r.ms}ms)`
      );
    },
  },
  {
    id: "robots-disavows-console",
    scenarios: ["QA-18"],
    desc: "robots.txt (console) is served and disavows private paths",
    run: async () => {
      const r = await get(`${DB}/robots.txt`);
      return ok(
        r.status === 200 && /Disallow/i.test(r.body),
        `GET ${DB}/robots.txt -> ${r.status} disallow=${/Disallow/i.test(r.body)} (${r.ms}ms)`
      );
    },
  },

  /* ---- QA-19: live advertising surface health (demo-free) ---- */
  {
    id: "capabilities-healthy",
    scenarios: ["QA-19"],
    desc: "GET /api/buzzy/capabilities responds ok with a well-formed capabilities+tools payload",
    run: async () => {
      const r = await get(`${BZ}/api/buzzy/capabilities`);
      const caps = Array.isArray(r.json?.capabilities) ? r.json.capabilities : [];
      const tools = Array.isArray(r.json?.tools) ? r.json.tools : [];
      const failing = caps.filter((c) => c?.ok === false).length;
      return ok(
        r.status === 200 &&
          r.json?.ok === true &&
          caps.length >= 1 &&
          tools.length >= 1 &&
          !r.markerHit,
        `GET ${BZ}/api/buzzy/capabilities -> ${r.status} ok=${r.json?.ok} capabilities=${caps.length} (ok:false=${failing}) tools=${tools.length} generatedAt=${r.json?.generatedAt} (${r.ms}ms)`
      );
    },
  },
  {
    id: "models-healthy",
    scenarios: ["QA-19"],
    desc: "GET /api/buzzy/models responds with a non-empty models array",
    run: async () => {
      const r = await get(`${BZ}/api/buzzy/models`);
      const models = Array.isArray(r.json?.models) ? r.json.models : [];
      return ok(
        r.status === 200 && models.length >= 1 && !r.markerHit,
        `GET ${BZ}/api/buzzy/models -> ${r.status} models=${models.length} (${r.ms}ms)`
      );
    },
  },
  {
    id: "no-demo-markers",
    scenarios: ["QA-19"],
    desc: "No demo/mock/placeholder markers on any fetched production surface",
    run: async () => {
      const hits = [...cache.values()].filter((r) => r.markerHit);
      return ok(
        cache.size > 0 && hits.length === 0,
        hits.length === 0
          ? `scanned ${cache.size} fetched surfaces — no demo/mock/placeholder markers`
          : `markers found: ${hits.map((h) => `${h.url}="${h.markerHit}"`).join("; ")}`
      );
    },
  },
];

/* ------------------------------------------------------------------ */
/* Runner                                                              */
/* ------------------------------------------------------------------ */

async function runChecks() {
  const results = [];
  for (const check of CHECKS) {
    let res;
    try {
      res = await check.run();
    } catch (err) {
      res = { ok: false, detail: `check error after retries: ${err.message}` };
    }
    results.push({
      id: check.id,
      scenarios: check.scenarios,
      desc: check.desc,
      status: res.ok ? "pass" : "fail",
      detail: res.detail,
      timestamp: nowIso(),
    });
    await sleep(200); // politeness delay between production requests
  }
  return results;
}

export function checksFor(scenarioId, checkResults) {
  return checkResults.filter((r) => r.scenarios.includes(scenarioId));
}

export function computeScenario(scenario, checkResults) {
  const mine = checksFor(scenario.id, checkResults);
  const failed = mine.filter((r) => r.status === "fail");
  const passed = mine.filter((r) => r.status === "pass");

  if (failed.length) {
    return {
      status: "FAIL",
      evidence: failed.map((f) => `FAILED ${f.id}: ${f.detail}`),
      evidenceSummary: `FAILED: ${failed.map((f) => f.id).join(", ")} — see JSON report`,
      automated: `${passed.length}/${mine.length} automated checks passed`,
    };
  }

  if (scenario.automation === "auto") {
    if (mine.length === 0) {
      return {
        status: "SKIP",
        evidence: ["harness bug: auto scenario with no registered checks"],
        evidenceSummary: "no checks registered (harness bug)",
        automated: "0/0",
      };
    }
    return {
      status: "PASS",
      evidence: mine.map((m) => `${m.id}: ${m.detail}`),
      evidenceSummary: `${passed.length}/${mine.length} automated checks passed (scope: unauthenticated read-only surface)`,
      automated: `${passed.length}/${mine.length} automated checks passed`,
    };
  }

  // partial or manual -> honest SKIP (full acceptance needs human evidence)
  const evidence = [];
  if (mine.length) {
    evidence.push(
      `automated surface checks passed: ${passed.length}/${mine.length} (${mine.map((m) => m.id).join(", ")})`
    );
  }
  if (scenario.supportingNote) evidence.push(scenario.supportingNote);
  evidence.push(`DEFERRED — human evidence required: ${scenario.humanEvidence}`);
  const summary = mine.length
    ? `${passed.length}/${mine.length} automated checks passed; human evidence required`
    : "no safe read-only check; human evidence required";
  return { status: "SKIP", evidence, evidenceSummary: summary, automated: mine.length ? `${passed.length}/${mine.length}` : "—" };
}

function renderMarkdown(report) {
  const lines = [];
  lines.push("# QA-01..QA-20 Acceptance Harness Report");
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}  `);
  lines.push(
    `Mode: READ-ONLY — unauthenticated HTTPS GET only (no writes, no spend, no ops keys, no credentials)  `
  );
  lines.push(`Hosts: ${BZ}, ${DB}  `);
  lines.push(`Owner: ${OWNER} (coordinator: ${COORDINATOR}) — issue #210 / BZ-P04 release gate`);
  lines.push("");
  lines.push("| ID | Automation | Status | Title | Evidence |");
  lines.push("|----|------------|--------|-------|----------|");
  for (const s of report.scenarios) {
    const title = s.title.replace(/\|/g, "\\|");
    const ev = s.evidenceSummary.replace(/\|/g, "\\|").replace(/\n/g, " ");
    lines.push(`| ${s.id} | ${s.automation} | **${s.status}** | ${title} | ${ev} |`);
  }
  lines.push("");
  lines.push(
    `Summary: ${report.summary.pass} PASS, ${report.summary.fail} FAIL, ${report.summary.skip} SKIP — exit ${report.summary.exitCode}`
  );
  lines.push("");
  lines.push(
    "_PASS means every automated check inside the scenario's mechanically-checkable scope passed; out-of-scope clauses are listed as deferred human evidence in the JSON report. A fabricated PASS is a fireable offence; an honest SKIP is the point._"
  );
  return lines.join("\n");
}

function printList() {
  console.log("# QA-01..QA-20 acceptance scenarios (issue #210 / BZ-P04)");
  console.log("");
  console.log(`Owner: ${OWNER} (coordinator: ${COORDINATOR})`);
  console.log("Automation classes: auto = fully checked read-only | partial = surface checked, human evidence deferred | manual = human/auth journey only");
  console.log("");
  console.log("| ID | Automation | Title | What it checks |");
  console.log("|----|------------|-------|----------------|");
  for (const s of SCENARIOS) {
    console.log(`| ${s.id} | ${s.automation} | ${s.title} | ${s.checksWhat} |`);
  }
  console.log("");
  console.log(`${SCENARIOS.length} scenarios registered. Run nothing with --list; execute the safe subset with --run.`);
}

function usage() {
  console.error("Usage: node tests/acceptance/qa-harness.mjs --list | --run [--json]");
  console.error("  --list  print the 20 scenarios, run nothing");
  console.error("  --run   execute the read-only safe subset against production");
  console.error("  --json  emit the JSON report on stdout (in addition to the markdown table)");
}

export function buildReport(checkResults, { generatedAt = nowIso() } = {}) {
  const scenarios = SCENARIOS.map((s) => {
    const computed = computeScenario(s, checkResults);
    return {
      id: s.id,
      title: s.title,
      owner: OWNER,
      automation: s.automation,
      checksWhat: s.checksWhat,
      status: computed.status,
      evidence: computed.evidence,
      evidenceSummary: computed.evidenceSummary,
      deferred: s.deferred || null,
      humanEvidence: s.humanEvidence || null,
      timestamp: generatedAt,
    };
  });

  const pass = scenarios.filter((s) => s.status === "PASS").length;
  const fail = scenarios.filter((s) => s.status === "FAIL").length;
  const skip = scenarios.filter((s) => s.status === "SKIP").length;
  const exitCode = fail > 0 ? 1 : 0;

  const report = {
    generatedAt,
    issue: "https://github.com/GumbyEnder/agent-relay/issues/210",
    mode: "read-only (unauthenticated HTTPS GET only — no writes, no spend, no ops keys, no credentials)",
    hosts: [BZ, DB],
    owner: OWNER,
    coordinator: COORDINATOR,
    summary: { total: scenarios.length, pass, fail, skip, exitCode },
    scenarios,
    checks: checkResults,
  };
  return { report, exitCode };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--list")) {
    printList();
    return 0;
  }
  if (!args.includes("--run")) {
    usage();
    return 2;
  }

  const checkResults = await runChecks();
  const { report, exitCode } = buildReport(checkResults);

  const markdown = renderMarkdown(report);
  console.log(markdown);

  const jsonText = JSON.stringify(report, null, 2);
  writeFileSync(REPORT_PATH, jsonText + "\n", "utf8");
  console.error(`\nJSON report written to: ${REPORT_PATH.pathname}`);
  if (args.includes("--json")) {
    console.log("\n```json");
    console.log(jsonText);
    console.log("```");
  }

  return exitCode;
}

/* Only execute when run directly as a script (node tests/acceptance/qa-harness.mjs).
 * Importing this module for its pure grading/report functions must never touch
 * the network or write qa-report.json. */
const isMainModule =
  typeof process.argv[1] === "string" &&
  fileURLToPath(import.meta.url) === pathResolve(process.argv[1]);

if (isMainModule) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`harness fatal error: ${err.stack || err.message}`);
      process.exit(1);
    }
  );
}