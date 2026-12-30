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
 *   6. search that is not configured says so and invents nothing: the tool
 *      fails by name, an empty read-set strips every URL, and the server
 *      wiring is pinned so those two can never drift apart.
 *
 *   npx tsx scripts/test-research-brief.ts
 */
import { RECIPES, validateRecipe } from "../src/lib/buzzy/recipes";
import { STARTERS } from "../src/lib/buzzy/starters";
import { TYPE_PLAYBOOKS } from "../src/lib/buzzy/playbooks";
import { RESEARCH_DISCOVERY, RESEARCH_RULE, researchShapeCheck } from "../src/lib/buzzy/researchBrief";
import { discoveryFor } from "../src/lib/buzzy/starters";
import { stripUnreadCitations } from "../src/lib/buzzy/replyGuards";
import { readFileSync } from "node:fs";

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

// 6 — search unavailable: say so, invent nothing (#598 acceptance) ----------
// The honesty contract for when Brave is not configured: the tool fails by
// name, an empty read-set strips every URL, and server.ts's wiring pins the
// two together. No live Brave call happens here — the key is removed and
// fetch is stubbed to throw, so a network attempt fails the test loudly.
{
  const keyName = "BZ_BRAVE_" + "KEY";
  const savedKey = process.env[keyName];
  delete process.env[keyName];
  let fetchCalls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    fetchCalls++;
    throw new Error("network attempted with search unconfigured");
  }) as typeof fetch;
  try {
    // search.ts reads BZ_BRAVE_KEY once at module load, so a query-string
    // import guarantees the keyless instance is the one under test.
    const specifier = `../src/lib/buzzy/search.ts?cr44-nokey=${Date.now()}`;
    const search = (await import(specifier)) as {
      searchAvailable(): boolean;
      webSearch(query: string): Promise<{ ok: boolean; error?: string; results: unknown[] }>;
    };
    check("with no BZ_BRAVE_KEY, search reports unavailable", search.searchAvailable() === false);
    const found = await search.webSearch("anything");
    check("…and a search fails by name, not silently", found.ok === false && found.error === "search is not configured", JSON.stringify(found));
    check("…with zero results and zero network attempts", found.results.length === 0 && fetchCalls === 0, `${found.results.length} result(s), ${fetchCalls} fetch call(s)`);
  } finally {
    globalThis.fetch = realFetch;
    if (savedKey !== undefined) process.env[keyName] = savedKey;
  }
}

// The reply-side half of the same contract: when no web tool ran this turn,
// server.ts hands stripUnreadCitations an EMPTY allow-list, so every URL in
// the draft is "unread" and must go while the prose stays.
const noReadSet = stripUnreadCitations(
  [
    "The rate rose to 4% in the year to March.",
    "",
    "Sources:",
    "- https://www.bbc.co.uk/news/business-123",
    "- https://invented.example.org/made-up-page",
  ].join("\n"),
  [],
);
check("with an empty read-set, every source line is stripped", !/https?:\/\//.test(noReadSet), noReadSet.split("\n").slice(-3).join(" | "));
check("…while the prose the owner asked for survives", noReadSet.includes("The rate rose to 4%"), noReadSet.split("\n").slice(-3).join(" | "));

// The wiring pin: server.ts must keep passing the empty allow-list when the
// gate says no web tool ran, and must keep telling the model not to invent
// sources when search fails. Source-text pinning (the test-agent-talk.ts
// pattern) — booting the server here would drag in the whole model path.
const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
check("server.ts gates the allow-list on webToolsRanThisTurn", serverSrc.includes("const webRanThisTurn = webToolsRanThisTurn({ webCitation, readPages, searchedWithSources });"));
check("…and falls back to an empty allow-list when it says no", /webRanThisTurn \? \[[\s\S]*?\] : \[\]\);/.test(serverSrc));
check("a failed search tells the model not to invent sources", serverSrc.includes("Say you couldn't search — do not invent sources."));
check("an empty result set forbids a substituted source", serverSrc.includes("do not substitute a guessed source."));
check("the research rule promises: unavailable search means say so, cite nothing", RESEARCH_RULE.includes("If search is unavailable, say so in the first line and cite nothing."));

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
if (failures > 0) process.exit(1);
