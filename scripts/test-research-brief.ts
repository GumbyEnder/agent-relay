/**
 * CR-44 (#598) — the research brief's deterministic checks.
 *
 * What is pinned here, and why each one matters:
 *
 *   1. the recipe and the starter validate, so the journey can actually start
 *      through both doors (Talk and browse);
 *   2. the playbook exists and its check runs — a playbook key that nothing
 *      resolves is a journey that silently loses its checks;
 *   3. a long brief with nothing to click WARNS, a short answer does not (a
 *      two-line "I could not search" is honest, not a failure);
 *   4. a placeholder host WARNS and names the host — that is the shape of an
 *      invented source;
 *   5. the read-set rule strips an unread citation and keeps a read one. This is
 *      the CR's core claim, and it is enforced by the one implementation in
 *      replyGuards.ts, not by a second copy here.
 *
 *   npx tsx scripts/test-research-brief.ts
 */
import { RECIPES, validateRecipe } from "../src/lib/buzzy/recipes";
import { STARTERS } from "../src/lib/buzzy/starters";
import { TYPE_PLAYBOOKS } from "../src/lib/buzzy/playbooks";
import { RESEARCH_DISCOVERY, researchShapeCheck } from "../src/lib/buzzy/researchBrief";
import { discoveryFor } from "../src/lib/buzzy/starters";
import { stripUnreadCitations } from "../src/lib/buzzy/replyGuards";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

// 1 — both doors validate ---------------------------------------------------
const recipe = RECIPES.find((r) => r.id === "research-brief");
check("the research-brief recipe exists", !!recipe);
check("…and validates clean", recipe ? validateRecipe(recipe).length === 0 : false, recipe ? validateRecipe(recipe).join("; ") : "missing");
check(
  "…and permits search and read, never a send",
  !!recipe && recipe.tools.includes("web_search") && recipe.tools.includes("read_web_page") && !recipe.tools.some((t) => /send|email|publish/i.test(t)),
  recipe ? recipe.tools.join(",") : "",
);

const starter = STARTERS.find((s) => s.id === "research-brief");
check("the research-brief starter exists", !!starter);
check("…and points at the research playbook", starter?.playbook === "research", starter?.playbook);

// 2 — discovery is stable and unique ---------------------------------------
const ids = RESEARCH_DISCOVERY.map((q) => q.id);
check("discovery asks four things", ids.length === 4, ids.join(","));
check("…with unique ids", new Set(ids).size === ids.length, ids.join(","));
check("…and the recipe persists them under those ids", (recipe?.discoveryIds ?? []).join(",") === ids.join(","), (recipe?.discoveryIds ?? []).join(","));
// The lookup both doors share. It had no research-brief case at all, so the
// journey asked nothing while its recipe declared four ids (#598, shipped #697).
const viaLookup = discoveryFor("research-brief").map((q) => q.id);
check("…and discoveryFor() returns them for this id", viaLookup.join(",") === ids.join(","), viaLookup.join(","));
const starterPrompts = (starter?.discovery ?? []).join("|");
const recipePrompts = RESEARCH_DISCOVERY.map((q) => q.prompt).join("|");
check("…and the starter asks the same questions in the same order", starterPrompts === recipePrompts, starterPrompts.slice(0, 80));
check("…and an unconfigured id still returns nothing", discoveryFor("not-a-journey").length === 0);

// 3 — the playbook resolves, and its check runs ----------------------------
const playbook = TYPE_PLAYBOOKS.research;
check("the research playbook is registered", !!playbook);
check("…with the discovery attached", (playbook?.extraQuestions ?? []).length === 4, String(playbook?.extraQuestions?.length));
const shape = playbook?.checks?.find((c) => c.id === "brief_shape");
check("…and carries the brief-shape check", !!shape);
const ran = shape?.run("A short answer with no links at all.", "");
check("…which runs against a draft", !!ran && typeof ran.detail === "string", JSON.stringify(ran));

// 4 — the shape rules ------------------------------------------------------
const shortNoLinks = researchShapeCheck("I could not search — no sources for this one.");
check("a short answer with no links is 'stated', not a warning", shortNoLinks.verdict === "stated", shortNoLinks.verdict);

const longNoLinks = researchShapeCheck(Array.from({ length: 140 }, (_, i) => `word${i}`).join(" ") + ".");
check("a long brief with no links warns", longNoLinks.verdict === "warning", JSON.stringify(longNoLinks));
check("…and says why in plain words", /source/i.test(longNoLinks.detail), longNoLinks.detail);

const fake = researchShapeCheck("As shown at https://example.com/prices, the rate is 4%.");
check("a placeholder host warns", fake.verdict === "warning", JSON.stringify(fake));
check("…and names the host it caught", fake.detail.includes("example.com"), fake.detail);

const real = researchShapeCheck("Read at https://www.bbc.co.uk/news/business-123 and https://www.gov.uk/guidance/x — the rate is 4%.");
check("a brief citing real pages is verified", real.verdict === "verified", JSON.stringify(real));

// 5 — the read-set rule (the CR's core claim) ------------------------------
const draft = [
  "The rate rose to 4% in the year to March.",
  "",
  "Sources:",
  "- https://www.bbc.co.uk/news/business-123",
  "- https://invented.example.org/made-up-page",
].join("\n");
const cleaned = stripUnreadCitations(draft, ["https://www.bbc.co.uk/news/business-123"]);
check("a source line naming an unread page is stripped", !cleaned.includes("invented.example.org"), cleaned.split("\n").slice(-3).join(" | "));
check("…and the page that was read is kept", cleaned.includes("bbc.co.uk/news/business-123"), cleaned.split("\n").slice(-3).join(" | "));
check("…and the body of the brief is untouched", cleaned.includes("The rate rose to 4%"));

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
if (failures > 0) process.exit(1);
