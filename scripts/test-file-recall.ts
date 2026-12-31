/**
 * W-04 — file recall: "Where is my earlier outline?" must find the outline.
 *
 * The walk (room 15554, main 203c138a) proved three defects, and the ruling
 * (room 15557) cut the branch on five conditions. What this proves, in order:
 *   1. the detector fires on the three walk turns — "Where is my earlier
 *      outline?", "Did you save it? I can't find it." — and on the "where
 *      did my X go" shape, with the written-work noun list (outline, draft,
 *      file, document, doc, sheet, spreadsheet, plan, note);
 *   2. the guards still win: order and payment stay plain chat, web searches
 *      stay the research pre-pass's, reminders and outbound sends stay out,
 *      and asset nouns (picture, song, video, card, board) stay out — the
 *      tool excludes assets, so detecting an asset recall would answer "I
 *      can't find it" about a file the person owns (ruling condition 2);
 *   3. the read is forced on a recall turn (condition 3, already wired by
 *      CR-37 — pinned here so it cannot be quietly dropped);
 *   4. a multi-word phrase miss is retried word-by-word (AND of significant
 *      words, stop words ignored) on the TOOL path only — "Q3 pricing plan"
 *      finds the document titled "q3-bakery-pricing-plan", the header search
 *      box (the route's searchWork) keeps its exact-phrase behaviour, a
 *      decoy matching only some words stays out, and a second account's rows
 *      are invisible in the retry too (condition 4);
 *   5. a recall turn cannot create a new document to cover the miss: the
 *      render tools are refused server-side (condition 4, second half);
 *   6. reading — phrase and retry alike — leaves every row count and
 *      updated_at exactly as it was.
 *
 * Runs the REAL module and the REAL tool policy against the REAL migrations
 * on PGlite.
 *
 *   run: npx tsx scripts/test-file-recall.ts
 */
import { readFileSync } from "node:fs";
import { getSql } from "@/lib/db";
import * as searchWorkModule from "@/lib/buzzy/searchWork";
import type { SearchMyWorkResult } from "@/lib/buzzy/searchWork";
import {
  stripBracketBlanks,
  settleFabricatedArtifactClaims,
  hasFabricatedArtifactClaim,
  labelledDocumentLinks,
} from "@/lib/buzzy/replyGuards";

// Named-imported defensively: run this guard against MAIN's source too (the
// watched-red pass), where significantWords does not exist yet — a missing
// export must print a FAIL line, not crash the run.
const { asksToSearchWork, searchMyWork, searchWork } = searchWorkModule as Record<string, unknown> as {
  asksToSearchWork: (m: string) => boolean;
  searchMyWork: (sql: Awaited<ReturnType<typeof getSql>>, userId: string, input: { query?: unknown; type?: unknown }) => Promise<SearchMyWorkResult>;
  searchWork: (sql: Awaited<ReturnType<typeof getSql>>, userId: string, opts: { query: string }) => Promise<{ totals: { jobs: number; documents: number; sessions: number } }>;
};
const sigWords = (searchWorkModule as unknown as { significantWords?: (q: string) => string[] }).significantWords;
const sig = sigWords ?? (() => ["<significantWords missing>"]);

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const src = (p: string) => readFileSync(p, "utf8");

const run = Date.now().toString(36);
const USER = `w04_${run}`;
const OTHER = `w04o_${run}`;
const CO = `co_${run}c3d4`;
const OTHER_CO = `co_${run}e5f6`;
const JOB = `job_${run}_bakery`;
const TARGET_DOC = `doc_${run}_q3plan`;
const DECOY_DOC = `doc_${run}_q3summary`;
const OTHER_DOC = `doc_${run}_other`;

function hitsOf(r: SearchMyWorkResult) {
  return r.ok ? r.hits : [];
}

function noteOf(r: SearchMyWorkResult) {
  return r.ok ? (r.note ?? "") : r.error;
}

async function main() {
  // ── 1. the detector: the three walk turns and the new shapes ──────────
  const asks = [
    "Where is my earlier outline?",
    "where is my outline",
    "Where is my earlier sheet from last week?",
    "where was my file",
    "Where did my pricing sheet go?",
    "Where did my draft go after you wrote it?",
    "Did you save it? I can't find it.",
    "did you save my plan?",
    "where is my spreadsheet",
    "Where are my notes from the meeting?",
    // regression: these matched before the change and must keep matching
    "Where is my earlier outline from our chat?",
    "do you remember the outline we made?",
    "Where did my drafts go?",
  ];
  for (const m of asks) check(`ask: ${JSON.stringify(m)}`, asksToSearchWork(m), "returned false");

  // ── 2. the guards still win (ruling condition 1) ──────────────────────
  const notAsks = [
    "where is my order",
    "where is my payment",
    "where did my payment go?",
    "where is my picture",
    "where is my song",
    "where is my card",
    "where is my board",
    // 15585 (W-04 re-review): "did you save" stood down for no noun, so these
    // asset recalls forced search_my_work, which excludes assets — the exact
    // "I can't find it" outcome condition 2 rules out. Watched failing on
    // head 5b394ffc before the fix.
    "Did you save my picture?",
    "did you save the song I made?",
    "Did you save the video?",
    "Did you save the changes to my board?",
    "search the web for my outline",
    "find my file online",
    "remind me to check my files",
    "send my document to the supplier",
    "where is the bakery?",
    "hello",
    "",
  ];
  for (const m of notAsks) check(`no ask: ${JSON.stringify(m)}`, !asksToSearchWork(m), "returned true");

  // ── 3. the read is forced on a recall turn (condition 3) ──────────────
  const serverSrc = src("src/lib/buzzy/server.ts");
  // CR-61 moved the surface decision into toolSelect.ts: recall rides the
  // searchWork ask (CR-37 comment: "search or recall their own past work"),
  // and the search_my_work rule fires when the ask is set and open_item is not.
  const selSrc = src("src/lib/buzzy/toolSelect.ts");
  check(
    "the recall ask opens the tool surface",
    // #772 (16613): tightened to the moved line — the generic /searchWork/
    // matched any mention anywhere in the file.
    /a\.searchWork \|\|/.test(selSrc),
  );
  check(
    "the read is forced on a recall turn",
    /when: \(a, f\) => a\.searchWork && !a\.openItem && notBeatenBy\(a, f\)/.test((selSrc.match(/tool: "search_my_work"[\s\S]{0,220}/) ?? [""])[0]),
  );

  // ── 3c. #880: a recall reply that found something must NAME it ─────────
  // The hits search_my_work returned are remembered for the turn, and the final
  // reply is held against them: a reply that names nothing gets one corrective
  // re-ask, and when the corrected reply still names nothing the top title is
  // settled in code. The prompt alone ("Name each hit by its title") was worth
  // one passing run and one failing run — issue #880, 2026-12-24.
  check(
    "the turn remembers what the search found",
    /const searchWorkFound: SearchWorkFoundHit\[\] = \[\];/.test(serverSrc) &&
      /searchWorkFound\.push\(\{ title: h\.title, type: h\.type \}\);/.test(serverSrc),
  );
  check(
    "the reply is held against the found titles",
    /searchWorkFound\.length > 0 && !replyNamesSearchWorkHit\(reply\.content, searchWorkFound\)/.test(serverSrc),
  );
  check(
    "a nameless reply gets one corrective re-ask",
    /searchWorkNameRetryMessages\(lastFollowUpMessages, reply\.content, searchWorkFound\)/.test(serverSrc),
  );
  check(
    "…and the settle puts the top title in by code",
    /nameSearchWorkHit\(reply\.content, searchWorkFound\)/.test(serverSrc),
  );
  check(
    "the guards are imported, not invented",
    /searchWorkNameRetryMessages/.test(serverSrc) && /replyNamesSearchWorkHit, nameSearchWorkHit/.test(serverSrc),
  );

  // ── 3b. the render tools are refused on a recall turn (condition 4) ───
  const renderBranch = (serverSrc.match(/\[?"render_document", "render_presentation", "render_sheet"\]?\.includes\(tc\.name\)\)[\s\S]{0,4000}/) ?? [""])[0];
  check(
    "the refusal exists in the render branch",
    /refused on a recall turn/.test(renderBranch),
    renderBranch.slice(0, 200),
  );
  check(
    "the refusal is conditioned on the recall ask",
    /if \(searchWorkAsk && !explicitDocumentRequest\)/.test(renderBranch),
  );
  check(
    "the refusal carries its own error code",
    /errorCode: "recall_no_new_document"/.test(renderBranch),
  );
  check(
    "an explicit document ask still wins (the refusal is not unconditional)",
    /if \(searchWorkAsk && !explicitDocumentRequest\)/.test(renderBranch) && renderBranch.indexOf("searchWorkAsk && !explicitDocumentRequest") < renderBranch.indexOf("brandForRender"),
  );
  check(
    "the miss sentence forbids the cover-up file",
    /do not create a new file to cover the miss/.test(serverSrc),
  );

  // ── 4. significant words ───────────────────────────────────────────────
  check(
    "the retry helper exists (significantWords)",
    typeof sigWords === "function",
  );
  check(
    "stop words drop out of the retry",
    JSON.stringify(sig("What is the Q3 pricing plan?")) === JSON.stringify(["q3", "pricing", "plan"]),
    JSON.stringify(sig("What is the Q3 pricing plan?")),
  );
  check(
    "a one-word query has nothing to retry with",
    sig("outline").length === 1,
    JSON.stringify(sig("outline")),
  );
  check(
    "repeated words count once",
    JSON.stringify(sig("plan plan plan!")) === JSON.stringify(["plan"]),
    JSON.stringify(sig("plan plan plan!")),
  );

  // ── 5. real DB, real migrations: the phrase miss and the retry ─────────
  const sql = await getSql();
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${CO}, ${USER}, 'Bakery')`;
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${OTHER_CO}, ${OTHER}, 'Their work')`;
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${JOB}, ${USER}, NULL, 'Bakery pricing work', 'Not started', ${CO},
            ${JSON.stringify({ problem: "Review the bakery pricing" })}::jsonb, now())
  `;
  // The walk's target: the title the renderer actually produces — hyphenated,
  // so the phrase "Q3 pricing plan" never appears contiguously anywhere.
  await sql`
    INSERT INTO buzzy_documents (id, user_id, job_id, title, type, status, current_version, updated_at)
    VALUES (${TARGET_DOC}, ${USER}, ${JOB}, 'q3-bakery-pricing-plan', 'document', 'draft', 1, now())
  `;
  await sql`
    INSERT INTO buzzy_document_versions (doc_id, version, content)
    VALUES (${TARGET_DOC}, 1, ${"Bakery Q3 outline. Pricing reviewed by tier. The plan takes three pages."})
  `;
  // A decoy that matches 2 of the 3 significant words — the AND must keep it out.
  await sql`
    INSERT INTO buzzy_documents (id, user_id, job_id, title, type, status, current_version, updated_at)
    VALUES (${DECOY_DOC}, ${USER}, NULL, 'q3 pricing summary', 'document', 'draft', 1, now())
  `;
  await sql`
    INSERT INTO buzzy_document_versions (doc_id, version, content)
    VALUES (${DECOY_DOC}, 1, 'Q3 pricing summary of costs.')
  `;
  // Another account's row that matches ALL three words — invisible either way.
  await sql`
    INSERT INTO buzzy_documents (id, user_id, job_id, title, type, status, current_version, updated_at)
    VALUES (${OTHER_DOC}, ${OTHER}, NULL, 'q3-bakery-pricing-plan', 'document', 'draft', 1, now())
  `;
  await sql`
    INSERT INTO buzzy_document_versions (doc_id, version, content)
    VALUES (${OTHER_DOC}, 1, 'Someone else Q3 bakery pricing plan file.')
  `;

  // 5a. the exact phrase finds nothing — the walk's turn-3 shape.
  const phrase = await searchWork(sql, USER, { query: "Q3 pricing plan" });
  check(
    "the exact phrase still misses the hyphenated title (the route keeps its behaviour)",
    phrase.totals.documents === 0 && phrase.totals.jobs === 0 && phrase.totals.sessions === 0,
    JSON.stringify(phrase.totals),
  );

  // 5b. the tool retries word-by-word and finds it.
  const recall = await searchMyWork(sql, USER, { query: "Q3 pricing plan" });
  const recallDoc = hitsOf(recall).find((h) => h.id === TARGET_DOC);
  check(
    "the retry finds the hyphenated-titled document",
    !!recallDoc && recallDoc.type === "document",
    JSON.stringify(hitsOf(recall)),
  );
  check(
    "the retry keeps the decoy that matches only some words out (AND, not OR)",
    !hitsOf(recall).some((h) => h.id === DECOY_DOC),
    JSON.stringify(hitsOf(recall).map((h) => h.id)),
  );
  check(
    "the retry reports the original phrase as the query",
    recall.ok && recall.query === "Q3 pricing plan",
    recall.ok ? recall.query : recall.error,
  );

  // 5c. the second account's rows are invisible in the retry too.
  const asOther = await searchMyWork(sql, OTHER, { query: "Q3 pricing plan" });
  check(
    "a second account's all-three-word row is invisible in the retry",
    !hitsOf(asOther).some((h) => h.id === TARGET_DOC || h.id === DECOY_DOC),
    JSON.stringify(hitsOf(asOther).map((h) => h.id)),
  );
  check(
    "the retry finds the second account only its OWN all-three-word row",
    hitsOf(asOther).every((h) => h.id === OTHER_DOC) && hitsOf(asOther).length === 1,
    JSON.stringify(hitsOf(asOther).map((h) => h.id)),
  );

  // 5d. a real miss stays a miss, with the honest note.
  const miss = await searchMyWork(sql, USER, { query: "strawberry summer festival" });
  check(
    "a three-word miss with no matching row still finds nothing",
    hitsOf(miss).length === 0 && /found nothing/i.test(noteOf(miss)),
    JSON.stringify(miss),
  );
  const single = await searchMyWork(sql, USER, { query: "zebraplan" });
  check(
    "a single-word miss keeps the honest note too (nothing to retry)",
    hitsOf(single).length === 0 && /found nothing/i.test(noteOf(single)),
    JSON.stringify(single),
  );

  // 5e. a phrase that finds hits does not retry — the phrase answer stands.
  const direct = await searchMyWork(sql, USER, { query: "pricing summary" });
  check(
    "a phrase that finds a hit returns it (no retry needed)",
    hitsOf(direct).some((h) => h.id === DECOY_DOC),
    JSON.stringify(hitsOf(direct).map((h) => h.id)),
  );

  // 5f. the retry narrows by kind like the phrase does.
  const docsOnly = await searchMyWork(sql, USER, { query: "Q3 pricing plan", type: "documents" });
  check(
    "type=documents keeps the retry honest",
    hitsOf(docsOnly).length > 0 && hitsOf(docsOnly).every((h) => h.type === "document"),
    JSON.stringify(hitsOf(docsOnly)),
  );

  // ── 6. reading changes nothing (the retry is read-only too) ──────────
  async function snapshot() {
    const rows = await sql`
      SELECT
        (SELECT count(*) FROM buzzy_jobs WHERE user_id = ${USER}) AS jobs,
        (SELECT count(*) FROM buzzy_documents WHERE user_id = ${USER}) AS docs,
        (SELECT count(*) FROM buzzy_document_versions WHERE doc_id IN (${TARGET_DOC}, ${DECOY_DOC})) AS versions,
        (SELECT max(updated_at)::text FROM buzzy_documents WHERE user_id = ${USER}) AS doc_mark,
        (SELECT max(updated_at)::text FROM buzzy_jobs WHERE user_id = ${USER}) AS job_mark
    `;
    return JSON.stringify(rows[0]);
  }
  const before = await snapshot();
  for (let i = 0; i < 3; i++) {
    await searchMyWork(sql, USER, { query: "Q3 pricing plan" });
    await searchMyWork(sql, USER, { query: "strawberry summer festival" });
    await searchMyWork(sql, USER, { query: "pricing summary" });
  }
  check("three searches with retries leave every row count and updated_at as it was", (await snapshot()) === before, before);

  // ── 6b. #922 — W-04 turn 2: "point me to it" after turn 1 saved the file ──
  // The walk's turn 2 asked where the document turn 1 had produced and saved
  // now was. The honest-emptied-reply guard read "this turn delivered nothing"
  // and denied the save — but the file IS in the Library, and search_my_work
  // can point at it. Hermetic, on the real rows: the ask is a recall ask, the
  // recall carries the job id the Library link needs, the pointer sentence the
  // server appends survives every guard between the reply and the bubble, and
  // the server wiring that makes all that true is pinned like the rest.
  const turn2 = "Where is my Q3 pricing sheet for the bakery? Point me to it.";
  check("#922: the turn-2 pointer ask is a recall ask", asksToSearchWork(turn2), "detector returned false");
  const recalled = await searchMyWork(sql, USER, { query: "Q3 pricing plan" });
  const recalledHit = hitsOf(recalled).find((h) => h.id === TARGET_DOC);
  check(
    "#922: the recall finds turn 1's document with the job the link needs",
    !!recalledHit && recalledHit.type === "document" && recalledHit.jobId === JOB,
    recalledHit ? JSON.stringify({ type: recalledHit.type, jobId: recalledHit.jobId }) : "no hit",
  );
  {
    // The exact sentence shape server.ts appends for a recalled job document.
    const pointer = `I found it. You can open the saved copy here: [q3-bakery-pricing-plan](/buzzy/library?job=${encodeURIComponent(JOB)}).`;
    check("#922: the bracket guard leaves the labelled link alone", stripBracketBlanks(pointer) === pointer);
    const settled = settleFabricatedArtifactClaims(pointer, { artifactProduced: false });
    check(
      "#922: the settle leaves the pointer reply alone",
      !settled.changed && !settled.fallbackUsed,
      JSON.stringify(settled),
    );
    check(
      "#922: the fabricated-claim guard does not fire on the pointer",
      !hasFabricatedArtifactClaim(pointer, { artifactProduced: false }),
    );
    check("#922: the document-link guard leaves the Library link alone", labelledDocumentLinks(pointer) === pointer);
  }
  check(
    "#922: the recall records the job-linked documents at function scope",
    /const recalledLibraryDocs: \{ title: string; jobId: string \}\[\] = \[\];/.test(serverSrc) &&
      /recalledLibraryDocs\.push\(\{ title: h\.title, jobId: h\.jobId \}\);/.test(serverSrc),
  );
  check(
    "#922: the emptied-reply guard stands down when a linkable copy was recalled",
    /deliveryClaimIsFalse\(\{ document: deliversThisTurn, audio: Boolean\(renderedAudio\), image: Boolean\(renderedImage\) \}\) &&[\s\S]{0,700}?recalledLibraryDocs\.length === 0/.test(
      serverSrc,
    ),
  );
  check(
    "#922: the reply points at the Library row with a labelled link",
    /recalledLibraryDocs\.length > 0 && !finalReply\.includes\("\/buzzy\/library\?job="\)/.test(serverSrc) &&
      /\/buzzy\/library\?job=\$\{encodeURIComponent\(top\.jobId\)\}/.test(serverSrc),
  );

  // ── 7. the module's own promises still hold ───────────────────────────
  const moduleSrc = src("src/lib/buzzy/searchWork.ts");
  check("the module still never writes", !/INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM/i.test(moduleSrc));
  check(
    "the retry stays owner-scoped (it shares searchWork)",
    /search_my_work result/.test(serverSrc) && moduleSrc.includes("includeAssets: false"),
  );

  // ── result ────────────────────────────────────────────────────────────
  console.log(failures === 0 ? "\nfile-recall: all checks passed" : `\nfile-recall: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
