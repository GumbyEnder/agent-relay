/**
 * BZ-F010 #161 — expert-suggestion mapping (src/lib/buzzy/questions.ts).
 * Pure offline test: extracts the REAL expert ids from the Experts registry on
 * disk (public/buzzy/experts.html loads public/buzzy/experts-data.js, which
 * holds the canonical id/name list) and asserts every EXPERT_SUGGESTIONS entry
 * points at a real expert with the exact display name, that unmapped job types
 * stay silent, and that expertSuggestionFor gates on allowedExpertIds.
 * Run: npx tsx scripts/test-sweep-bz-expert-suggestions.ts
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPERT_SUGGESTIONS,
  expertSuggestionFor,
  type JobType,
} from "../src/lib/buzzy/questions";

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more === "" ? "" : " — " + String(more).slice(0, 300))); }
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// ── Registry on disk ────────────────────────────────────────────────────────
// experts.html has no inline ids; it renders window.BZ_EXPERTS from the script
// it loads. Follow that reference so the test reads exactly what the page uses.
const html = readFileSync(join(ROOT, "public/buzzy/experts.html"), "utf8");
const dataRef = html.match(/<script src="(\/buzzy\/experts-data\.js)"><\/script>/);
check("experts.html loads experts-data.js", !!dataRef, dataRef?.[0]);
const dataJs = readFileSync(join(ROOT, "public" + (dataRef ? dataRef[1] : "/buzzy/experts-data.js")), "utf8");

const registry = new Map<string, string>(); // id -> display name
for (const m of dataJs.matchAll(/\{\s*id:\s*"([^"]+)"\s*,\s*name:\s*"([^"]+)"/g)) registry.set(m[1], m[2]);
check("registry has experts", registry.size >= 10, registry.size);
console.log("     registry ids: " + [...registry.keys()].join(", "));

// ── Every suggestion maps to a REAL expert ──────────────────────────────────
const JOB_TYPES: JobType[] = ["legal", "creative", "technical", "marketing", "operations", "general"];
for (const [jobType, s] of Object.entries(EXPERT_SUGGESTIONS) as [JobType, NonNullable<(typeof EXPERT_SUGGESTIONS)[JobType]>][]) {
  check(`${jobType} -> id "${s.id}" exists in registry`, registry.has(s.id), [...registry.keys()].join(", "));
  check(`${jobType} -> name "${s.name}" matches registry display name`, registry.get(s.id) === s.name, registry.get(s.id));
  check(`${jobType} -> reason is plain text (no markup)`, typeof s.reason === "string" && s.reason.length > 0 && !/[<`#*_]/.test(s.reason), s.reason);
}

// ── expertSuggestionFor: no opts, unmapped types, allow-list gating ─────────
check("no opts: legal returns its suggestion", expertSuggestionFor("legal")?.id === "legal");
check("no opts: technical returns its suggestion", expertSuggestionFor("technical")?.id === "software");
for (const t of JOB_TYPES.filter((t) => !EXPERT_SUGGESTIONS[t])) {
  check(`no opts: unmapped type "${t}" returns null`, expertSuggestionFor(t) === null);
}
check("allow-list excluding the expert returns null", expertSuggestionFor("legal", { allowedExpertIds: ["software"] }) === null);
check("allow-list including the expert returns the suggestion", expertSuggestionFor("legal", { allowedExpertIds: ["legal", "software"] })?.id === "legal");
check("empty allow-list returns null", expertSuggestionFor("technical", { allowedExpertIds: [] }) === null);
check("undefined allow-list does not gate", expertSuggestionFor("technical", { allowedExpertIds: undefined })?.id === "software");
check("gating never mutates EXPERT_SUGGESTIONS", EXPERT_SUGGESTIONS.legal?.id === "legal" && EXPERT_SUGGESTIONS.technical?.id === "software");

if (failed) { console.error(`\nFAIL ${failed} check(s)`); process.exit(1); }
console.log("\nPASS test-sweep-bz-expert-suggestions");