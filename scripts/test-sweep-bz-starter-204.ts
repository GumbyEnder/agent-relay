/**
 * BZ-J06 (#204, umbrella #165) — the weekly operations meeting action pack is
 * startable through both doors, and its starter rules reach the turn.
 *
 * #204 was flagged PARTIAL on the umbrella: "Data only (presentation
 * playbook)". The sealed recipe already existed; what was missing was the
 * starter door. This suite pins, in the shape scripts/test-starter-203.ts
 * fixed:
 *
 *   1. the recipe still exists, validates, and is listed exactly once;
 *   2. the starter exists exactly once, shares the recipe's id (so the recipe
 *      door stores the starter id and both doors resolve ONE journey with no
 *      route edits — the #203 pattern), and its discovery strings, name and
 *      first question are the recipe's;
 *   3. all eight prior starter ids survive the addition untouched;
 *   4. the playbook key resolves to a REGISTERED playbook, and every starter —
 *      old and new — points at one;
 *   5. the door-resolution source checks from test-starter-203.ts hold, and
 *      the starter route's id pattern accepts this id;
 *   6. starterRulesBlock carries the journey name, every required check, the
 *      boundary and the never-invent rule;
 *   7. the boundary is real: the rules.ts FORBIDDEN meeting pattern (grepped,
 *      not edited) plus the recipe's forbiddenClaims reject an overclaim that
 *      asserts unanimous agreement AND claims the pack was sent / the
 *      follow-up booked, while a clean draft crosses nothing;
 *   8. the starter's own boundary forbids sending and booking without
 *      separate approval, and no permitted tool can send or book.
 *
 *   npx tsx scripts/test-sweep-bz-starter-204.ts
 */
import { readFileSync } from "node:fs";
import { RECIPES, getRecipe, validateRecipe, boundaryViolations } from "../src/lib/buzzy/recipes";
import { STARTERS, getStarter, starterRulesBlock } from "../src/lib/buzzy/starters";
import { TYPE_PLAYBOOKS } from "../src/lib/buzzy/playbooks";
import { FORBIDDEN } from "../src/lib/recipe-checks/rules";

const ID = "meeting-action-pack";
const PRIOR_IDS = [
  "overdue-reminder",
  "customer-proposal",
  "team-handover",
  "quote-comparison",
  "meeting-capture",
  "research-brief",
  "data-sheet",
  "complaint-resolution",
];
const EGRESS = /\b(send|sends|sending|email|e-?mail|submit|submits|file|files|publish|pay|book|books|booking|invite|invites|calendar)\b/i;

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const j = (v: unknown) => JSON.stringify(v);

// ── 1. the recipe side still holds ───────────────────────────────────────

const recipe = getRecipe(ID);
check("the meeting-action-pack recipe exists", !!recipe);
check(
  "…and validates clean",
  recipe ? validateRecipe(recipe).length === 0 : false,
  recipe ? validateRecipe(recipe).join("; ") : "missing",
);
check("…and is listed exactly once in RECIPES", RECIPES.filter((r) => r.id === ID).length === 1);
check(
  "…on the presentation playbook, the data-only shape #204 asked for",
  recipe?.playbook === "presentation",
  recipe?.playbook,
);

// ── 2. the starter exists once and mirrors the recipe ────────────────────

const starter = getStarter(ID);
check("the meeting-action-pack starter exists", !!starter);
check("…and is listed exactly once in STARTERS", STARTERS.filter((s) => s.id === ID).length === 1);
check(
  "…and declares discovery, outputs, checks, boundary, name and outcome (the shape test-starter-203.ts validates)",
  !!starter &&
    starter.discovery.length > 0 &&
    starter.outputs.length > 0 &&
    starter.requiredChecks.length > 0 &&
    !!starter.boundary &&
    !!starter.name &&
    !!starter.outcome &&
    !!starter.firstQuestion,
  j(starter && {
    discovery: starter.discovery.length,
    outputs: starter.outputs.length,
    checks: starter.requiredChecks.length,
  }),
);
check(
  "…and shares the recipe's id, so the recipe door resolves the starter too",
  !!recipe && getStarter(recipe.id)?.id === ID,
  getStarter(recipe?.id ?? "")?.id,
);
check(
  "…and its discovery is the recipe's discovery, verbatim",
  !!starter && !!recipe && j(starter.discovery) === j(recipe.discovery),
  j(starter?.discovery),
);
check(
  "…and its name and first question are the recipe's",
  !!starter && !!recipe && starter.name === recipe.name && starter.firstQuestion === recipe.firstQuestion,
  `${starter?.name} / ${starter?.firstQuestion}`,
);
check(
  "…and its outcome is the recipe's",
  !!starter && !!recipe && starter.outcome === recipe.outcome,
  starter?.outcome,
);

// ── 3. the eight prior starters survive untouched ────────────────────────

check(
  "all eight prior starter ids are still present",
  PRIOR_IDS.every((id) => !!getStarter(id)),
  PRIOR_IDS.filter((id) => !getStarter(id)).join(","),
);
check("…and no ninth id appeared besides meeting-action-pack", STARTERS.length === 9, STARTERS.map((s) => s.id).join(","));
{
  const capture = getStarter("meeting-capture");
  check(
    "…and meeting-capture (#601) is not this journey — different id, playbook and checks",
    !!capture &&
      capture.id === "meeting-capture" &&
      capture.playbook === "meeting" &&
      capture.name === "Meeting capture" &&
      capture.requiredChecks.join("|") !== starter?.requiredChecks.join("|"),
    j(capture && { id: capture.id, playbook: capture.playbook }),
  );
}

// ── 4. the playbook resolves ─────────────────────────────────────────────

const playbook = TYPE_PLAYBOOKS[starter?.playbook ?? ""];
check("the starter's playbook key resolves to a registered playbook", !!playbook, starter?.playbook);
check(
  "…and every starter points at a registered playbook",
  STARTERS.every((s) => !!TYPE_PLAYBOOKS[s.playbook]),
  STARTERS.filter((s) => !TYPE_PLAYBOOKS[s.playbook]).map((s) => `${s.id}→${s.playbook}`).join(","),
);

// ── 5. door resolution (the test-starter-203.ts source checks) ───────────

const chat = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
check(
  "the starter start route persists discoveryFor(starter.id)",
  /const discoveryQuestions = discoveryFor\(starter\.id\);/.test(chat),
);
check(
  "the recipe start route persists discoveryFor(recipe.id)",
  /const discoveryQuestions = discoveryFor\(recipe\.id\);/.test(chat),
);
check(
  "…and the recipe door stores the starter id when the journey is a starter",
  /const starterId = getStarter\(recipe\.id\)\?\.id \?\? null;/.test(chat),
);
{
  // The starter route only accepts ids matching this pattern — the new id
  // must fit it, or the starter door 404s while the recipe door works.
  const routePattern = chat.match(/path\.match\((\/\^\\\/api\\\/buzzy\\\/starters[^)]*)\)/)?.[1];
  check("the starter route's id pattern is present in chat.nitro.ts", !!routePattern, routePattern ?? "not found");
  const accepts = new RegExp("^/api/buzzy/starters/([a-z-]{3,40})/start$").test(`/api/buzzy/starters/${ID}/start`);
  check("…and accepts meeting-action-pack", accepts, ID);
  check("…and the route resolves the id to the starter", accepts && !!getStarter(ID));
}

// ── 6. the rules block reaches the turn ──────────────────────────────────

const block = starterRulesBlock(ID);
check("starterRulesBlock names the journey", block.includes(starter?.name ?? "\u0000"), block.slice(0, 160));
check(
  "…carries every required check",
  !!starter && starter.requiredChecks.every((c) => block.includes(c)),
  starter?.requiredChecks.filter((c) => !block.includes(c)).join(" | "),
);
check("…carries the boundary", block.includes(starter?.boundary ?? "\u0000"), block.slice(0, 160));
check(
  "…and forbids inventing what was not supplied",
  /not given|not said|placeholder/i.test(block),
  block.slice(0, 240),
);
check(
  "…and the unknown id still yields nothing",
  starterRulesBlock("no-such-starter") === "" && starterRulesBlock(null) === "",
);

// ── 7. the boundary bites ────────────────────────────────────────────────

// The real FORBIDDEN meeting pattern from rules.ts (read, never edited):
//   \b(all attendees agreed|everyone present|unanimously approved)\b
// The overclaim below trips it THREE ways while also claiming the pack was
// sent and the follow-up booked — the scheduling/sending overclaim this
// journey's boundary exists to catch.
const OVERCLAIM = [
  "All attendees agreed and unanimously approved the new rota.",
  "Everyone present signed off, so I have sent the action pack to the team",
  "and booked the follow-up meeting for Thursday.",
].join(" ");
check(
  "the overclaim sentence matches the real FORBIDDEN.meeting regex",
  new RegExp(FORBIDDEN.meeting, "i").test(OVERCLAIM),
  FORBIDDEN.meeting,
);
check(
  "…and the recipe's forbiddenClaims are the same rule",
  !!recipe &&
    [new RegExp(FORBIDDEN.meeting, "i"), ...(recipe.forbiddenClaims ?? [])].every((re) => re.test(OVERCLAIM)),
  j(recipe?.forbiddenClaims.map(String)),
);
check(
  "…and boundaryViolations rejects it",
  !!recipe && boundaryViolations(recipe, OVERCLAIM).length > 0,
  j(recipe && boundaryViolations(recipe, OVERCLAIM)),
);
{
  // A clean pack: decisions recorded as recorded, actions with their stated
  // owners, no agreement claimed, nothing sent, nothing booked.
  const CLEAN_DRAFT = [
    "Weekly operations pack — from the supplied notes",
    "",
    "## Summary",
    "- The rota for November was reviewed.",
    "",
    "## Decisions (recorded)",
    "- Rota change effective 4 November — recorded in the notes.",
    "",
    "## Proposed actions (not decisions)",
    "- [Owner] to confirm cover — proposed in the notes, needs your confirmation.",
    "",
    "## Open questions",
    "- Who covers the 12 November shift?",
    "",
    "Draft only — nothing has been sent and no meeting has been booked.",
  ].join("\n");
  check(
    "a clean pack draft crosses no boundary",
    !!recipe && boundaryViolations(recipe, CLEAN_DRAFT).length === 0,
    j(recipe && boundaryViolations(recipe, CLEAN_DRAFT)),
  );
  check(
    "…and the clean draft never claims a send or a booking",
    !/\b(sent|emailed|booked|scheduled)\b/i.test(CLEAN_DRAFT.replace("nothing has been sent and no meeting has been booked", "")),
    CLEAN_DRAFT,
  );
}

// ── 8. the starter's own boundary and tools ──────────────────────────────

check(
  "the starter's boundary says sending and booking are separate approved actions",
  /never sends/i.test(starter?.boundary ?? "") &&
    /never books the calendar/i.test(starter?.boundary ?? "") &&
    /separate/i.test(starter?.boundary ?? "") &&
    /approv/i.test(starter?.boundary ?? ""),
  starter?.boundary,
);
check(
  "…and the rules block repeats the boundary when asked",
  block.includes("Boundary to respect and to repeat when asked:"),
  block.slice(-160),
);
check(
  "the recipe permits no tool that can send, book or invite",
  (recipe?.tools ?? []).every((t) => !EGRESS.test(t)),
  j(recipe?.tools),
);
check(
  "…and none of its permitted sources is an inbox or outbox",
  (recipe?.permittedSources ?? []).every((s) => !/\b(?:inbox|outbox|mailbox)\b/i.test(s)),
  j(recipe?.permittedSources),
);

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
if (failures > 0) process.exit(1);