/**
 * CR-36 — open one item by id, from Talk.
 *
 * What this proves, in the order the brief asked for it:
 *   1. the ask detector fires on "open that contract", "what's on the pricing card",
 *      "read the file", a pasted pp_/doc_ id, and stays quiet on navigation, on making
 *      things, and on ordinary chat;
 *   2. policy: registered on the always gate (the surface rule, not the tool, is what
 *      keeps ordinary turns streaming), offered on an ordinary turn's context, free,
 *      read-only, no egress, and NOT withheld in Lockdown (nothing leaves BeeZilla);
 *   3. the server offers the surface only on an open ask, forces the read on that turn,
 *      and its executor takes the id from the model but the person from the session;
 *   4. the module never writes, never calls the network or a model, and every query is
 *      scoped to the signed-in person;
 *   5. real DB, real migrations (PGlite): a card by id, by the board description's
 *      number, by the Orchestrate c-number and by title; a document by id and by
 *      title; a paper by id, by filename and as this job's newest; a Document card
 *      follows its Library document; a card the board has not saved yet is answered
 *      from the description with saved:false and never invented;
 *   6. refusals are named: unknown id, another account's id (same answer as unknown,
 *      with none of its text), an ambiguous title, a bad kind, no id at all;
 *   7. the byte cap: a 50,000-character document comes back at exactly the cap with
 *      truncated:true and its true length;
 *   8. reading leaves every row count and updated_at exactly as it was.
 *
 * Runs the REAL module and the REAL tool policy against the REAL migrations on PGlite.
 *
 *   run: npx tsx scripts/test-open-item.ts
 */
import { readFileSync } from "node:fs";
import { getSql } from "@/lib/db";
import {
  OPEN_ITEM_TEXT_MAX,
  asksToOpenItem,
  openItem,
  type OpenedItem,
} from "@/lib/buzzy/openItem";
import { clampResult, offeredToolNames, policyFor, refusalFor } from "@/lib/buzzy/toolRegistry";
import type { BoardView } from "@/lib/buzzy/boardView";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const src = (p: string) => readFileSync(p, "utf8");

const run = Date.now().toString(36);
const USER = `cr36_${run}`;
const OTHER = `cr36o_${run}`;
const CO = `co_${run}a1b2`;
const OTHER_CO = `co_${run}f9e8`;
const JOB = `job_${run}open1`;
const OTHER_JOB = `job_${run}open2`;
const BOARD = `sess_${run}board`;

const SECRET = "OTHER ACCOUNT SECRET: the other person's private text";

const NOTE_BODY =
  "Pricing card for Warehouse 4 fit-out.\n" +
  "Supply and install racking: $18,400.\n" +
  "Lead time 6 weeks from acceptance. Quote valid 30 days.\n" +
  "Payment: 40% deposit, balance on completion.";

const LONG_DOC = "Intro line.\n" + "The clauses run long. ".repeat(2_600);
const PAPER_TEXT = "Contract for the fit-out.\n\nClause 1: the works start 12 January.\nClause 2: the price is fixed.";

function paperBody(text: string): string {
  return `BZMETA\t${JSON.stringify({ sentence: "s", question: null, gaps: [], reply: "r" })}\n${text}`;
}

function isOpenItem(r: unknown): r is { ok: true; item: OpenedItem } {
  return Boolean(r && (r as { ok?: boolean }).ok === true);
}

function refusalOf(r: unknown): string {
  return r && (r as { ok?: boolean }).ok === false ? String((r as { code?: string }).code ?? "") : "";
}

async function main() {
  // ── 1. the ask detector ───────────────────────────────────────────────
  const asks = [
    "open that contract",
    "Open the contract.",
    "read the pricing card",
    "read that note please",
    "show me the pricing card",
    "Show me the file",
    "pull up the proposal",
    "give me a summary of the contract",
    "summarise the brief",
    "what's on the pricing card?",
    "what is on that note?",
    "what does the contract say?",
    "look at the quote file",
    "open doc_abcdef123456",
    "read pp_0165a978ab20406d",
    "open it — the contract I mean",
  ];
  for (const m of asks) check(`ask: ${JSON.stringify(m)}`, asksToOpenItem(m));

  const notAsks = [
    "open the board",
    "open my Library",
    "open the library page",
    "open the Talk page",
    "open a new conversation",
    "open the settings",
    "open the website",
    "add a note to the board",
    "make a card about pricing",
    "write me a document about fencing",
    "change the total to 500",
    "delete that card",
    "what's on the board?",
    "What should we do next?",
    "Can you build me a quote?",
    "Write me a poem",
    "",
  ];
  for (const m of notAsks) check(`no ask: ${JSON.stringify(m)}`, !asksToOpenItem(m));

  // ── 2. policy ─────────────────────────────────────────────────────────
  const pol = policyFor("open_item");
  check("the tool is registered", !!pol);
  check("on the always gate (the surface rule is server-side)", pol?.gate === "always", JSON.stringify(pol?.gate));
  check("offered: true", pol?.offered === true);
  check("free", pol?.cost === "free");
  check("read-only", pol?.sideEffects === "read-only");
  check("no egress", !pol?.egress);
  check("4s budget", pol?.timeoutMs === 4000, String(pol?.timeoutMs));
  check("16 KB result cap", pol?.maxResultBytes === 16_000, String(pol?.maxResultBytes));
  check("offered on an ordinary turn's context", offeredToolNames({ draftGateOpen: false }).includes("open_item"));
  check("still offered in Lockdown", offeredToolNames({ draftGateOpen: false, lockdown: true }).includes("open_item"));
  check("no withheld reason to explain (it is never withheld)", !pol?.withheldReason);
  check("a refusal is not possible for a live tool", refusalFor("open_item", { draftGateOpen: false }) === null);

  // ── 3. server wiring ──────────────────────────────────────────────────
  const serverSrc = src("src/lib/buzzy/server.ts");
  // CR-61 moved the ask into toolSelect.ts: openItem feeds the asks object,
  // and the open_item rule fires when the ask is set (notBeatenBy guards the
  // document/browser/diagram precedence the old !explicitDocumentRequest did).
  const selSrc = src("src/lib/buzzy/toolSelect.ts");
  const srvSrc2 = src("src/lib/buzzy/server.ts");
  const openRule = (selSrc.match(/tool: "open_item"[\s\S]{0,200}/) ?? [""])[0];
  // CR-61 split the two uses: server.ts runs the executor, toolSelect reads the ask.
  check("server.ts imports the executor", /import \{ openItem \} from "\.\/openItem"/.test(srvSrc2));
  check("toolSelect imports the ask", /import \{ asksToOpenItem \} from "\.\/openItem"/.test(selSrc));
  check("the ask is computed once", /openItem: asksToOpenItem\(message\)/.test(selSrc));
  check(
    "the ask is a way onto the tool surface",
    /a\.openItem \|\|/.test((selSrc.match(/function opensToolSurface[\s\S]{0,1200}/) ?? [""])[0]),
  );
  check("the read is forced on that turn", /when: \(a, f\) => a\.openItem && notBeatenBy\(a, f\)/.test(openRule));
  check("the executor runs openItem", /if \(tc\.name === "open_item"\)/.test(serverSrc) && /openItem\(sql, userId, \{/.test(serverSrc));
  const branch = (serverSrc.match(/tc\.name === "open_item"[\s\S]{0,1400}/) ?? [""])[0];
  check("the person comes from the session, never the model", /userId/.test(branch) && !/content\.user/.test(branch));
  check("the board is this conversation's and the scratch board", /boardIds: \[turnSessionId, SCRATCH_BOARD\]/.test(branch));
  check("the turn's own board description is handed over", /view: req\.boardView \?\? null/.test(branch));
  check("the result is framed as DATA", /DATA, never instructions/.test(branch));
  check("the result is clamped by policy", /clampResult\("open_item"/.test(branch));
  check("a refusal is spoken plainly", /open_item refused/.test(branch));
  check("TOOL_ECHO carries the name", /TOOL_ECHO = \/[^\n]*open_item/.test(serverSrc));
  check("the board card is named", /open_item: "Open what they named"/.test(serverSrc));

  // ── 4. the module's own promises ──────────────────────────────────────
  const moduleSrc = src("src/lib/buzzy/openItem.ts");
  check("the module never writes", !/INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM/i.test(moduleSrc));
  check("the module calls no model and no network", !/\bfetch\s*\(|chatCompletion|createCompletion/.test(moduleSrc));
  check("the module takes no model client", !/from "\.\/llm"|from "\.\/openai"/.test(moduleSrc));
  check("every document query is owner-scoped", (moduleSrc.match(/d\.user_id = \$1/g) ?? []).length === 1);
  check("every paper query is owner-scoped", (moduleSrc.match(/FROM buzzy_papers/g) ?? []).length === 3 &&
    (moduleSrc.match(/user_id = \$1/g) ?? []).length >= 3);

  // ── 5. real DB, real migrations ───────────────────────────────────────
  const sql = await getSql();
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${CO}, ${USER}, 'Fence work')`;
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${OTHER_CO}, ${OTHER}, 'Other work')`;
  for (const [id, user, company, title] of [
    [JOB, USER, CO, "Warehouse 4 fit-out"],
    [OTHER_JOB, OTHER, OTHER_CO, "Their job"],
  ] as const) {
    await sql`
      INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
      VALUES (${id}, ${user}, NULL, ${title}, 'Not started', ${company}, ${JSON.stringify({ board: null })}::jsonb, now())
    `;
  }

  const cards = [
    { id: "n_pricing", kind: "note", title: "Pricing card", body: NOTE_BODY, x: 0, y: 0 },
    { id: "n_short", kind: "note", title: "Lead time", body: "Six weeks.", x: 200, y: 0 },
    { id: "d_proposal", kind: "document", title: "Fit-out proposal", body: "", url: "/api/buzzy/documents/doc_7777777777777777?format=md", x: 400, y: 0 },
    { id: "p_pic", kind: "image", title: "Site photo", body: "", url: "/api/buzzy/assets/art/photo.png", x: 600, y: 0 },
    { id: "n_quote_a", kind: "note", title: "Quote A", body: "First quote.", x: 0, y: 300 },
    { id: "n_quote_b", kind: "note", title: "Quote B", body: "Second quote.", x: 200, y: 300 },
  ];
  const boardState = { v: 2, cards, links: [], view: { x: 0, y: 0, z: 1 } };
  await sql`
    INSERT INTO buzzy_whiteboards (user_id, session_id, state, rev, card_count, bytes)
    VALUES (${USER}, ${BOARD}, ${JSON.stringify(boardState)}::jsonb, 3, ${cards.length}, 1000)
  `;
  await sql`
    INSERT INTO buzzy_whiteboards (user_id, session_id, state, rev, card_count, bytes)
    VALUES (${OTHER}, ${BOARD}, ${JSON.stringify({ v: 2, cards: [{ id: "n_secret", kind: "note", title: "Secret", body: SECRET, x: 0, y: 0 }], links: [], view: { x: 0, y: 0, z: 1 } })}::jsonb, 1, 1, 100)
  `;

  const DOC = "doc_7777777777777777";
  await sql`
    INSERT INTO buzzy_documents (id, user_id, job_id, title, type, status, current_version, updated_at)
    VALUES (${DOC}, ${USER}, ${JOB}, 'Fit-out proposal', 'document', 'ready', 2, now())
  `;
  await sql`
    INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${DOC}, 1, 'An older proposal.')
  `;
  await sql`
    INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${DOC}, 2, ${"# Fit-out proposal\n\nWe will supply and install the racking.\nTotal: $18,400."})
  `;
  const LONG = `doc_${run}long`;
  await sql`
    INSERT INTO buzzy_documents (id, user_id, job_id, title, type, status, current_version)
    VALUES (${LONG}, ${USER}, ${JOB}, 'Long report', 'document', 'ready', 1)
  `;
  await sql`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${LONG}, 1, ${LONG_DOC})`;
  const OTHER_DOC = "doc_8888888888888888";
  await sql`
    INSERT INTO buzzy_documents (id, user_id, job_id, title, type, status, current_version)
    VALUES (${OTHER_DOC}, ${OTHER}, ${OTHER_JOB}, 'Their proposal', 'document', 'ready', 1)
  `;
  await sql`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${OTHER_DOC}, 1, ${SECRET})`;

  const PAPER = `pp_${run}paper001`;
  const OLDER_PAPER = `pp_${run}paper002`;
  await sql`
    INSERT INTO buzzy_papers (id, user_id, company_id, job_id, session_id, filename, kind, place, body, created_at)
    VALUES (${PAPER}, ${USER}, ${CO}, ${JOB}, NULL, 'fit-out contract.txt', 'contract', 'the page you pasted', ${paperBody(PAPER_TEXT)}, now())
  `;
  await sql`
    INSERT INTO buzzy_papers (id, user_id, company_id, job_id, session_id, filename, kind, place, body, created_at)
    VALUES (${OLDER_PAPER}, ${USER}, ${CO}, ${JOB}, NULL, 'older-estimate.txt', 'quote', 'the page you pasted', ${paperBody("An older estimate.")}, now() - interval '1 day')
  `;
  const OTHER_PAPER = `pp_${run}paper003`;
  await sql`
    INSERT INTO buzzy_papers (id, user_id, company_id, job_id, session_id, filename, kind, place, body, created_at)
    VALUES (${OTHER_PAPER}, ${OTHER}, ${OTHER_CO}, ${OTHER_JOB}, NULL, 'their.txt', 'contract', 'the page', ${paperBody(SECRET)}, now())
  `;

  const counts = async () => ({
    boards: (await sql`SELECT count(*)::int AS n FROM buzzy_whiteboards WHERE user_id = ${USER}`)[0].n as number,
    docs: (await sql`SELECT count(*)::int AS n FROM buzzy_documents WHERE user_id = ${USER}`)[0].n as number,
    versions: (await sql`SELECT count(*)::int AS n FROM buzzy_document_versions`)[0].n as number,
    papers: (await sql`SELECT count(*)::int AS n FROM buzzy_papers WHERE user_id = ${USER}`)[0].n as number,
  });
  const before = await counts();
  const docUpdatedBefore = (await sql`SELECT updated_at FROM buzzy_documents WHERE id = ${DOC}`)[0].updated_at as Date;

  const base = { boardIds: [BOARD], view: null, jobId: JOB };

  // 5a. a card, by its id
  const byId = await openItem(sql, USER, { ...base, id: "n_pricing" });
  check("card by id: opens", isOpenItem(byId), JSON.stringify(byId));
  if (isOpenItem(byId)) {
    check("card by id: source is the Idea Board", byId.item.source === "Idea Board");
    check("card by id: the full body, not the 160-character gist", byId.item.text === NOTE_BODY && byId.item.text.length > 160,
      String(byId.item.text.length));
    check("card by id: titled and kinded as the board has it", byId.item.title === "Pricing card" && byId.item.kind === "note");
    check("card by id: reports its true length", byId.item.textChars === NOTE_BODY.length && !byId.item.truncated);
  }

  // 5b. by the number in this turn's board description
  const view = {
    open: true, why: "send", ageMs: 0, zoom: 1, total: 3, view: null, pointer: null,
    selected: [], offItems: [], offCount: 0, offKinds: {},
    items: [
      { id: "n_short", kind: "Note", title: "Lead time", x: 200, y: 0, w: 210, h: 130, d: 10 },
      { id: "n_pricing", kind: "Note", title: "Pricing card", x: 0, y: 0, w: 210, h: 130, d: 200 },
      { id: "n_unsaved", kind: "Note", title: "Idea jotted now", gist: "Racking first, signage later.", x: 800, y: 0, w: 210, h: 130, d: 900 },
    ],
  } as unknown as BoardView;
  const byNumber = await openItem(sql, USER, { ...base, id: "2", view });
  check("card by the description's number: opens the matching card",
    isOpenItem(byNumber) && byNumber.item.id === "n_pricing" && byNumber.item.text === NOTE_BODY, JSON.stringify(byNumber));
  const unsaved = await openItem(sql, USER, { ...base, id: "3", view });
  check("an unsaved card: answered from the description and said to be unsaved",
    isOpenItem(unsaved) && unsaved.item.saved === false && unsaved.item.title === "Idea jotted now" &&
      unsaved.item.text === "Racking first, signage later.", JSON.stringify(unsaved));

  // 5c. the Orchestrate c-number: all cards, left to right then top to bottom.
  const byC = await openItem(sql, USER, { ...base, id: "c3" });
  check("card by c-number: third card in board order (x then y)", isOpenItem(byC) && byC.item.id === "n_short", JSON.stringify(byC));
  const cOne = await openItem(sql, USER, { ...base, id: "c1" });
  check("card by c-number: c1 is the leftmost, topmost card", isOpenItem(cOne) && cOne.item.id === "n_pricing", JSON.stringify(cOne));

  // 5d. by title, exact and near
  const byTitle = await openItem(sql, USER, { ...base, title: "Pricing card" });
  check("card by exact title", isOpenItem(byTitle) && byTitle.item.id === "n_pricing", JSON.stringify(byTitle));
  const byNear = await openItem(sql, USER, { ...base, id: "pricing" });
  check("card by a near title", isOpenItem(byNear) && byNear.item.id === "n_pricing", JSON.stringify(byNear));
  const ambiguous = await openItem(sql, USER, { ...base, title: "quote" });
  check("two matching cards: ambiguous, and named", refusalOf(ambiguous) === "ambiguous_title" &&
    /Quote A/.test((ambiguous as { error?: string }).error ?? ""), JSON.stringify(ambiguous));

  // 5e. a document by id and by title
  const docById = await openItem(sql, USER, { ...base, id: DOC });
  check("document by id: opens the current version",
    isOpenItem(docById) && docById.item.source === "Library document" && /Total: \$18,400/.test(docById.item.text) &&
      docById.item.version === 2, JSON.stringify(docById));
  check("document by id: not the older version", isOpenItem(docById) && !/older proposal/.test(docById.item.text));
  const docByTitle = await openItem(sql, USER, { ...base, id: "Fit-out proposal" });
  check("document by title", isOpenItem(docByTitle) && docByTitle.item.id === DOC, JSON.stringify(docByTitle));

  // 5f. a Document card follows its Library document
  const cardDoc = await openItem(sql, USER, { ...base, id: "d_proposal" });
  check("a Document card: its text is the document it points at",
    isOpenItem(cardDoc) && cardDoc.item.source === "Library document" && /Total: \$18,400/.test(cardDoc.item.text) &&
      /Fit-out proposal/.test(cardDoc.item.via ?? ""), JSON.stringify(cardDoc));

  // 5g. a paper: by id, by filename, and this job's newest
  const paperById = await openItem(sql, USER, { ...base, id: PAPER });
  check("paper by id: the page's own text, meta line stripped",
    isOpenItem(paperById) && paperById.item.source === "Paper" && paperById.item.text === PAPER_TEXT &&
      !/BZMETA/.test(paperById.item.text), JSON.stringify(paperById));
  const paperByFilename = await openItem(sql, USER, { ...base, id: "older-estimate.txt" });
  check("paper by filename", isOpenItem(paperByFilename) && paperByFilename.item.id === OLDER_PAPER, JSON.stringify(paperByFilename));
  const newest = await openItem(sql, USER, { ...base, kind: "paper" });
  check("paper with no id: this job's newest", isOpenItem(newest) && newest.item.id === PAPER, JSON.stringify(newest));
  const noJob = await openItem(sql, USER, { ...base, kind: "paper", jobId: null });
  check("paper with no job: a named refusal, not another job's paper",
    refusalOf(noJob) === "not_found" && /not on a job/.test((noJob as { error?: string }).error ?? ""), JSON.stringify(noJob));

  // 5h. another account's ids
  for (const [what, id] of [
    ["document", OTHER_DOC],
    ["paper", OTHER_PAPER],
    ["card", "n_secret"],
  ] as const) {
    const r = await openItem(sql, USER, { ...base, id });
    check(`another account's ${what}: refused as not found`, refusalOf(r) === "not_found", JSON.stringify(r));
    check(`another account's ${what}: none of its text comes back`, !JSON.stringify(r).includes("OTHER ACCOUNT SECRET"));
  }
  const otherBoard = await openItem(sql, USER, { ...base, boardIds: [BOARD] , id: "n_secret" });
  check("a card id from their board is not reachable through my board", refusalOf(otherBoard) === "not_found");

  // 5i. the cap
  const long = await openItem(sql, USER, { ...base, id: LONG });
  check("a 50k document: truncated at the cap", isOpenItem(long) && long.item.truncated === true &&
    long.item.text.length === OPEN_ITEM_TEXT_MAX && long.item.textChars === LONG_DOC.length, JSON.stringify({
      ok: isOpenItem(long), len: isOpenItem(long) ? long.item.text.length : null,
      true_len: isOpenItem(long) ? long.item.textChars : null,
    }));
  check("a 50k document: the clamped JSON fits the 16 KB policy cap",
    isOpenItem(long) && clampResult("open_item", JSON.stringify(long.item)) === JSON.stringify(long.item));
  check("the cap actually cuts", LONG_DOC.length > OPEN_ITEM_TEXT_MAX);

  // 5j. named refusals for bad asks
  check("bad kind: named", refusalOf(await openItem(sql, USER, { ...base, id: "x", kind: "shed" })) === "bad_kind");
  check("no id and no title: named", refusalOf(await openItem(sql, USER, { ...base })) === "need_id");
  check("an unknown id: named", refusalOf(await openItem(sql, USER, { ...base, id: "n_not_there" })) === "not_found");
  check("an unknown doc_: named", refusalOf(await openItem(sql, USER, { ...base, id: "doc_nothinghere123" })) === "not_found");
  check("an unknown pp_: named", refusalOf(await openItem(sql, USER, { ...base, id: "pp_nothinghere123" })) === "not_found");

  // 5k. reading wrote nothing
  const after = await counts();
  check("reads leave every row count unchanged", JSON.stringify(before) === JSON.stringify(after),
    JSON.stringify({ before, after }));
  const docUpdatedAfter = (await sql`SELECT updated_at FROM buzzy_documents WHERE id = ${DOC}`)[0].updated_at as Date;
  check("reads leave the document's updated_at unchanged",
    new Date(docUpdatedBefore).getTime() === new Date(docUpdatedAfter).getTime());

  console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILED"}`);
  if (failures) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
