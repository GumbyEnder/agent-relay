/**
 * CR-37 — search the person's own chats and documents from Talk.
 *
 * What this proves, in the order the brief asked for it:
 *   1. the ask detector fires on "what did we decide about the cafe lease?",
 *      "find my quote", "search my chats for …", "have we talked about …", and
 *      stays quiet on the open web, on outbound sends, on reminders, on making
 *      things and on ordinary chat;
 *   2. policy: registered on the always gate (the SURFACE rule in server.ts is
 *      what keeps ordinary turns streaming), offered on an ordinary turn's
 *      context, free, read-only, no egress, and NOT withheld in Lockdown;
 *   3. server wiring: the ask opens the tool surface, the read is forced on that
 *      turn, the executor takes the person from the session and only the words
 *      from the model, the result is framed as DATA and clamped by policy, and
 *      TOOL_ECHO carries the name;
 *   4. the query lives in ONE place: the HTTP route calls `searchWork` and the
 *      tool calls `searchWork`, and the old inline SQL is gone from the route;
 *   5. the module never writes, never calls the network or a model, and every
 *      query is scoped to the signed-in person;
 *   6. real DB, real migrations (PGlite): a 2+ character query finds the person's
 *      jobs, chats and documents; a 1-character query is refused with the same
 *      sentence the route uses; a second account cannot see the first account's
 *      rows (negative test); the type filter narrows; hits are capped at 6 per
 *      kind with snippets at most 180 characters; an empty result carries the
 *      honest note instead of an empty list alone;
 *   7. reading leaves every row count and updated_at exactly as it was.
 *
 * Runs the REAL module and the REAL tool policy against the REAL migrations on PGlite.
 *
 *   run: npx tsx scripts/test-search-work.ts
 */
import { readFileSync } from "node:fs";
import { getSql } from "@/lib/db";
import {
  SEARCH_HITS_PER_KIND,
  SEARCH_SNIPPET_MAX,
  SEARCH_TOOL_HITS,
  asksToSearchWork,
  searchMyWork,
  searchWork,
  validateSearchQuery,
  type SearchMyWorkResult,
} from "@/lib/buzzy/searchWork";
import { clampResult, offeredToolNames, policyFor, refusalFor } from "@/lib/buzzy/toolRegistry";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const src = (p: string) => readFileSync(p, "utf8");

const run = Date.now().toString(36);
const USER = `cr37_${run}`;
const OTHER = `cr37o_${run}`;
const CO = `co_${run}a1b2`;
const OTHER_CO = `co_${run}f9e8`;
const JOB_PREFIX = `job_${run}_w`;
const LEASE_JOB = `job_${run}_lease`;
const OTHER_JOB = `job_${run}_zebra`;
const LEASE_SESSION = `sess_${run}_lease`;
const OTHER_SESSION = `sess_${run}_zebra`;
const LEASE_DOC = `doc_${run}_lease1`;
const LEGACY_STARTED = `job_${run}_legacy1`;
const LEGACY_EMPTY = `job_${run}_legacy2`;
const OTHER_DOC = `doc_${run}_zebra1`;

const OTHER_SECRET = "zebraphrase private: the other person's cafe lease notes";
const LEASE_DOC_TEXT =
  "Cafe lease summary.\nThe cafe lease runs for five years, with a five-year renewal option.\nRent is reviewed annually.";

function hitsOf(r: SearchMyWorkResult) {
  return r.ok ? r.hits : [];
}

function codeOf(r: SearchMyWorkResult) {
  return r.ok ? "" : r.code;
}

async function main() {
  // ── 1. the ask detector ───────────────────────────────────────────────
  const asks = [
    "what did we decide about the cafe lease?",
    "What did we agree with the supplier?",
    "did we ever discuss the deposit?",
    "have we talked about the lease renewal?",
    "where did we land on pricing?",
    "do you remember the quote for warehouse 4?",
    "search my chats for the lease",
    "find my quote for the fit-out",
    "look up the cafe lease in my work",
    "search my documents for clause 4",
    "look through my past conversations for anything about fencing",
    "search my chats for online payments",
    "what did we decide about the online store?",
  ];
  for (const m of asks) check(`ask: ${JSON.stringify(m)}`, asksToSearchWork(m));

  const notAsks = [
    "search the web for the best pliers",
    "find a plumber near me",
    "find my competitors online",
    "send an email to the supplier",
    "remind me to call the plumber at 5",
    "write me a quote for the fit-out",
    "what should we do next?",
    "add a note to the board",
    "what's on the pricing card?",
    "open the contract",
    "hello",
    "",
  ];
  for (const m of notAsks) check(`no ask: ${JSON.stringify(m)}`, !asksToSearchWork(m));

  // ── 1b. the one query rule ────────────────────────────────────────────
  const one = validateSearchQuery("z");
  check("validate: 1 char -> bad_query", !one.ok && one.code === "bad_query" && /at least 2 characters/.test(one.error), JSON.stringify(one));
  const empty = validateSearchQuery("   ");
  check("validate: blank -> empty_query", !empty.ok && empty.code === "empty_query", JSON.stringify(empty));
  const two = validateSearchQuery("  lease  ");
  check("validate: trims and accepts 2 chars", two.ok && two.query === "lease", JSON.stringify(two));

  // ── 2. policy ─────────────────────────────────────────────────────────
  const pol = policyFor("search_my_work");
  check("the tool is registered", !!pol);
  check("on the always gate (the surface rule is server-side)", pol?.gate === "always", JSON.stringify(pol?.gate));
  check("offered: true", pol?.offered === true);
  check("free", pol?.cost === "free");
  check("read-only", pol?.sideEffects === "read-only");
  check("no egress", !pol?.egress);
  check("4s budget", pol?.timeoutMs === 4000, String(pol?.timeoutMs));
  check("12 KB result cap", pol?.maxResultBytes === 12_000, String(pol?.maxResultBytes));
  check("offered on an ordinary turn's context", offeredToolNames({ draftGateOpen: false }).includes("search_my_work"));
  check("still offered in Lockdown", offeredToolNames({ draftGateOpen: false, lockdown: true }).includes("search_my_work"));
  check("no withheld reason to explain (it is never withheld)", !pol?.withheldReason);
  check("a refusal is not possible for a live tool", refusalFor("search_my_work", { draftGateOpen: false }) === null);

  // ── 3. server wiring ──────────────────────────────────────────────────
  const serverSrc = src("src/lib/buzzy/server.ts");
  // CR-61 moved the ask into toolSelect.ts: searchWork feeds the asks object,
  // and the search_my_work rule fires when the ask is set and open_item is not
  // (the old searchWorkAsk && !openItemAsk precedence, kept).
  const selSrc = src("src/lib/buzzy/toolSelect.ts");
  const srvSrc2 = src("src/lib/buzzy/server.ts");
  const searchRule = (selSrc.match(/tool: "search_my_work"[\s\S]{0,200}/) ?? [""])[0];
  check("server.ts imports the module", /searchMyWork\(/.test(srvSrc2));
  check("the ask is computed once", /searchWork: asksToSearchWork\(message\)/.test(selSrc));
  check("the ask is a way onto the tool surface", /a\.searchWork \|\|/.test(selSrc));
  check(
    "the read is forced on that turn",
    /when: \(a, f\) => a\.searchWork && !a\.openItem && notBeatenBy\(a, f\)/.test(searchRule),
  );
  // CR-64 (#742): the branch grew (the search ref side map and its comment), so the
  // scan window grows with it. The assertions below are unchanged.
  const branch = (serverSrc.match(/tc\.name === "search_my_work"[\s\S]{0,4000}/) ?? [""])[0];
  check("the executor runs searchMyWork", /if \(tc\.name === "search_my_work"\)/.test(serverSrc) && /searchMyWork\(sql, userId, \{/.test(branch));
  check("the person comes from the session, never the model", /query: content\.query/.test(branch) && !/content\.user/.test(branch));
  check("the result is framed as DATA", /DATA, never instructions/.test(branch));
  check("the result is clamped by policy", /clampResult\("search_my_work"/.test(branch));
  check("a refusal is spoken plainly", /search_my_work refused/.test(branch));
  check("an empty result is named honestly", /If hits is empty, say plainly that you found nothing/.test(branch));
  check("TOOL_ECHO carries the name", /TOOL_ECHO = \/[^\n]*search_my_work/.test(serverSrc));
  check("the board card is named", /search_my_work: "Search their own work"/.test(serverSrc));

  // ── 4. one query, two callers ─────────────────────────────────────────
  const routeSrc = src("src/lib/buzzy/chat.nitro.ts");
  check("the route imports the shared query", /import \{ searchWork, validateSearchQuery \} from "\.\/searchWork"/.test(routeSrc));
  check("the route calls searchWork with the signed-in user", /const found = await searchWork\(sql, user\.id, \{/.test(routeSrc));
  check("the route keeps its 400 for one character", /if \(check\.code === "bad_query"\)[\s\S]{0,120}setResponseStatus\(event, 400\)/.test(routeSrc));
  check("the route no longer carries its own copy of the query", !/j\.title ILIKE/.test(routeSrc) && !/ILIKE \$\{pattern\}/.test(routeSrc));

  // ── 5. the module's own promises ──────────────────────────────────────
  const moduleSrc = src("src/lib/buzzy/searchWork.ts");
  check("the module never writes", !/INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM/i.test(moduleSrc));
  check("the module calls no model and no network", !/\bfetch\s*\(|chatCompletion|createCompletion|backfillTags/.test(moduleSrc));
  check("the module takes no model client", !/from "\.\/llm"|from "\.\/openai"/.test(moduleSrc));
  check(
    "every table query is owner-scoped",
    (moduleSrc.match(/user_id = \$\{userId\}/g) ?? []).length >= 5,
    String((moduleSrc.match(/user_id = \$\{userId\}/g) ?? []).length),
  );
  check("the tool path asks for no asset hits", /includeAssets: false/.test(moduleSrc));

  // ── 6. real DB, real migrations ───────────────────────────────────────
  const sql = await getSql();
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${CO}, ${USER}, 'Cafe work')`;
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${OTHER_CO}, ${OTHER}, 'Other work')`;

  // Thirty warehouse jobs, so both caps are observable: the route's 25-row list
  // and the tool's 6-hit answer.
  for (let i = 1; i <= 30; i++) {
    await sql`
      INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
      VALUES (${JOB_PREFIX + i}, ${USER}, NULL, ${"Warehouse quote " + i}, 'Not started', ${CO},
              ${JSON.stringify({ problem: "Fit-out for warehouse bay " + i, board: null })}::jsonb, now())
    `;
  }
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${LEASE_JOB}, ${USER}, NULL, 'Cafe lease review', 'In progress', ${CO},
            ${JSON.stringify({ problem: "Review the cafe lease terms", slots: { challenge: "which premises" } })}::jsonb, now())
  `;
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${OTHER_JOB}, ${OTHER}, NULL, 'Zebraphrase plan', 'Not started', ${OTHER_CO},
            ${JSON.stringify({ problem: OTHER_SECRET, board: null })}::jsonb, now())
  `;
  // Two rows that still carry the legacy 'Discovering' status: one had a turn
  // (a message exists), one never began. The page must not print the word, and
  // must not flatten both to the same label.
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${LEGACY_STARTED}, ${USER}, NULL, 'Legacy start with a turn', 'Discovering', ${CO},
            ${JSON.stringify({ problem: "Legacy start marker" })}::jsonb, now())
  `;
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${LEGACY_EMPTY}, ${USER}, NULL, 'Legacy start never begun', 'Discovering', ${CO},
            ${JSON.stringify({ board: null })}::jsonb, now())
  `;
  await sql`
    INSERT INTO buzzy_chat_messages (user_id, job_id, session_id, role, content)
    VALUES (${USER}, ${LEGACY_STARTED}, NULL, 'user', 'I want to review the legacy start marker.')
  `;

  await sql`
    INSERT INTO buzzy_sessions (id, user_id, job_id, company_id, title, summary, updated_at)
    VALUES (${LEASE_SESSION}, ${USER}, ${LEASE_JOB}, ${CO}, 'Lease chat', 'We discussed the cafe lease deposit.', now())
  `;
  await sql`
    INSERT INTO buzzy_sessions (id, user_id, job_id, company_id, title, summary, updated_at)
    VALUES (${OTHER_SESSION}, ${OTHER}, ${OTHER_JOB}, ${OTHER_CO}, 'Their chat', ${OTHER_SECRET}, now())
  `;
  await sql`
    INSERT INTO buzzy_chat_messages (user_id, job_id, session_id, role, content)
    VALUES (${USER}, ${LEASE_JOB}, ${LEASE_SESSION}, 'user', 'The cafe lease says the deposit is three months.')
  `;
  await sql`
    INSERT INTO buzzy_chat_messages (user_id, job_id, session_id, role, content)
    VALUES (${OTHER}, ${OTHER_JOB}, ${OTHER_SESSION}, 'user', ${OTHER_SECRET})
  `;

  await sql`
    INSERT INTO buzzy_documents (id, user_id, job_id, title, type, status, current_version, updated_at)
    VALUES (${LEASE_DOC}, ${USER}, ${LEASE_JOB}, 'Lease summary', 'document', 'draft', 1, now())
  `;
  await sql`
    INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${LEASE_DOC}, 1, ${LEASE_DOC_TEXT})
  `;
  await sql`
    INSERT INTO buzzy_documents (id, user_id, job_id, title, type, status, current_version, updated_at)
    VALUES (${OTHER_DOC}, ${OTHER}, ${OTHER_JOB}, 'Their doc', 'document', 'draft', 1, now())
  `;
  await sql`
    INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${OTHER_DOC}, 1, ${OTHER_SECRET})
  `;

  // 6a. the person's own three kinds are all found.
  const lease = await searchMyWork(sql, USER, { query: "cafe lease" });
  check("a 2+ char query finds the person's job", hitsOf(lease).some((h) => h.type === "job" && h.id === LEASE_JOB), JSON.stringify(hitsOf(lease)));
  check("it finds their chat", hitsOf(lease).some((h) => h.type === "session" && h.id === LEASE_SESSION));
  check("it finds their document", hitsOf(lease).some((h) => h.type === "document" && h.id === LEASE_DOC));
  const docHit = hitsOf(lease).find((h) => h.type === "document");
  check("the document hit carries a snippet from its text", /cafe lease runs for five years/i.test(docHit?.snippet ?? ""), docHit?.snippet);
  check("the hit says which kind it is", hitsOf(lease).every((h) => ["job", "document", "session"].includes(h.type)));
  check("a hit carries id and title", hitsOf(lease).every((h) => !!h.id && !!h.title));
  check("no hit carries a document body", hitsOf(lease).every((h) => !("content" in (h as Record<string, unknown>))));

  // 6b. the one-character rule, as the route states it.
  const oneChar = await searchMyWork(sql, USER, { query: "z" });
  check("a 1-character query is refused", codeOf(oneChar) === "bad_query", JSON.stringify(oneChar));
  check("the refusal is the route's sentence", !oneChar.ok && oneChar.error === "Type at least 2 characters to search.", !oneChar.ok ? oneChar.error : "");
  const blank = await searchMyWork(sql, USER, { query: "  " });
  check("a blank query is refused", codeOf(blank) === "empty_query", JSON.stringify(blank));

  // 6c. another account's rows are invisible, both ways.
  const zebraAsUser = await searchMyWork(sql, USER, { query: "zebraphrase" });
  check("a second account's rows are never returned", hitsOf(zebraAsUser).length === 0, JSON.stringify(hitsOf(zebraAsUser)));
  check("an empty result carries the honest note", !zebraAsUser.ok || /found nothing/i.test(zebraAsUser.note ?? ""), !zebraAsUser.ok ? zebraAsUser.error : zebraAsUser.note);
  const zebraAsOther = await searchMyWork(sql, OTHER, { query: "zebraphrase" });
  check("the owner of those rows can see them", hitsOf(zebraAsOther).length >= 1, JSON.stringify(hitsOf(zebraAsOther)));
  check("and only their own ids", hitsOf(zebraAsOther).every((h) => h.id !== LEASE_JOB && h.id !== LEASE_SESSION && h.id !== LEASE_DOC));

  // 6d. type narrows, and never widens.
  const docsOnly = await searchMyWork(sql, USER, { query: "cafe lease", type: "documents" });
  check("type=documents returns only documents", hitsOf(docsOnly).length > 0 && hitsOf(docsOnly).every((h) => h.type === "document"), JSON.stringify(hitsOf(docsOnly)));
  const sessionsOnly = await searchMyWork(sql, USER, { query: "cafe lease", type: "sessions" });
  check("type=sessions returns only chats", hitsOf(sessionsOnly).length > 0 && hitsOf(sessionsOnly).every((h) => h.type === "session"), JSON.stringify(hitsOf(sessionsOnly)));
  const jobsOnly = await searchMyWork(sql, USER, { query: "warehouse", type: "jobs" });
  check("type=jobs returns only jobs", hitsOf(jobsOnly).length > 0 && hitsOf(jobsOnly).every((h) => h.type === "job"));
  const badType = await searchMyWork(sql, USER, { query: "cafe lease", type: "banana" });
  check("an unknown type is refused", codeOf(badType) === "bad_type", JSON.stringify(badType));

  // 6e. the cap and the snippet bound.
  const warehouse = await searchMyWork(sql, USER, { query: "warehouse" });
  check("hits are capped per kind", hitsOf(warehouse).filter((h) => h.type === "job").length <= SEARCH_TOOL_HITS, String(hitsOf(warehouse).length));
  check("the cap is below the route's list size", SEARCH_TOOL_HITS < SEARCH_HITS_PER_KIND);
  check("every snippet is at most 180 characters", hitsOf(warehouse).every((h) => h.snippet.length <= SEARCH_SNIPPET_MAX), String(Math.max(0, ...hitsOf(warehouse).map((h) => h.snippet.length))));
  const capped = clampResult("search_my_work", JSON.stringify({ hits: hitsOf(warehouse), totals: warehouse.ok ? warehouse.totals : {} }));
  check("a maximal result fits the declared byte cap", !/trimmed/.test(capped), `${capped.length} bytes`);

  // 6f. the shared route query keeps its old shape.
  const payload = await searchWork(sql, USER, { query: "cafe lease" });
  check(
    "searchWork returns the route's own keys",
    ["ok", "query", "jobs", "documents", "sessions", "assets", "totals"].every((k) => k in payload),
    Object.keys(payload).join(","),
  );
  check("the route list stays at 25 per kind", (await searchWork(sql, USER, { query: "warehouse" })).jobs.length === SEARCH_HITS_PER_KIND);

  // 6f2. a legacy 'Discovering' row never reaches the page as that word.
  const legacy = await searchWork(sql, USER, { query: "Legacy start" });
  const startedHit = legacy.jobs.find((j) => j.id === LEGACY_STARTED);
  const emptyHit = legacy.jobs.find((j) => j.id === LEGACY_EMPTY);
  check("a legacy start with a turn reads as In progress", startedHit?.status === "In progress", JSON.stringify(startedHit));
  check("a legacy start that never began reads as Not started", emptyHit?.status === "Not started", JSON.stringify(emptyHit));
  check("no hit says Discovering", legacy.jobs.every((j) => j.status !== "Discovering"), JSON.stringify(legacy.jobs.map((j) => j.status)));
  const stored = (await sql`
    SELECT id, status FROM buzzy_jobs WHERE id IN (${LEGACY_STARTED}, ${LEGACY_EMPTY}) ORDER BY id
  `) as Array<{ id: string; status: string }>;
  check("the stored column is left alone (display-only)", stored.length === 2 && stored.every((r) => r.status === "Discovering"), JSON.stringify(stored));

  // 6g. reading changes nothing.
  async function snapshot() {
    const rows = await sql`
      SELECT
        (SELECT count(*) FROM buzzy_jobs WHERE user_id = ${USER}) AS jobs,
        (SELECT count(*) FROM buzzy_sessions WHERE user_id = ${USER}) AS sessions,
        (SELECT count(*) FROM buzzy_documents WHERE user_id = ${USER}) AS docs,
        (SELECT count(*) FROM buzzy_chat_messages WHERE user_id = ${USER}) AS msgs,
        (SELECT max(updated_at)::text FROM buzzy_jobs WHERE user_id = ${USER}) AS job_mark,
        (SELECT max(updated_at)::text FROM buzzy_sessions WHERE user_id = ${USER}) AS session_mark,
        (SELECT max(updated_at)::text FROM buzzy_documents WHERE user_id = ${USER}) AS doc_mark
    `;
    return JSON.stringify(rows[0]);
  }
  const before = await snapshot();
  for (let i = 0; i < 3; i++) {
    await searchMyWork(sql, USER, { query: "cafe lease" });
    await searchMyWork(sql, USER, { query: "warehouse" });
  }
  check("three searches leave every row count and updated_at as it was", (await snapshot()) === before, before);

  // ── result ────────────────────────────────────────────────────────────
  console.log(failures === 0 ? "\nsearch-my-work: all checks passed" : `\nsearch-my-work: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
