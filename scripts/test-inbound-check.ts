/**
 * CR-21 — the inbound check, facts-only v0.
 *
 * What this proves, in the order the review asked for it:
 *   1. two GETs write nothing (row counts AND job.updated_at unchanged);
 *   2. another user's paper is a 404;
 *   3. a locked PDF has no row to check (savePaper refuses it before the INSERT);
 *   4. an unread paper, and a readable paper with nothing confirmed, are both
 *      no_confirmed_fact with the accepted sentence;
 *   5. every finding carries a place — a confirmed line with no place is named
 *      in `uncited` and never quoted;
 *   6. the tool gate: "paper" is on the union, check_paper is free / read-only /
 *      no egress, and it is offered only while a paper is on the job;
 *   7. the tap writes obligation and question cards onto job.data.board, is
 *      idempotent, leaves a moved card where the owner put it, creates the four
 *      columns on a boardless job, and refuses a Sketch canvas by name instead of
 *      overwriting it — and the GET still writes nothing after cards exist;
 *   8. the tap as a TOOL (CR-22): the owner's ask is recognised and a question is
 *      not, the schema has no paper argument, the registry puts it on the paper
 *      gate, the harness picks the paper (newest on this job, this account) while
 *      the model's arguments never can, and the sentence the reply is built from
 *      never claims more than the write returned.
 *
 * Runs the REAL module against the REAL migrations on PGlite, so the SQL and the
 * rules are checked against each other rather than against my memory of them.
 *
 *   run: npx tsx scripts/test-inbound-check.ts
 */
import { readFileSync } from "node:fs";
import { getSql } from "@/lib/db";
import { readPaper, savePaper, updatePaperLine } from "@/lib/buzzy/paper";
import {
  inboundCheck,
  inboundReport,
  inboundCards,
  inboundWriteCards,
  inboundTapLine,
  newestPaperId,
  asksForPaperCards,
  WRITE_PAPER_CARDS_TOOL,
  INBOUND_COLUMNS,
  INBOUND_NO_FACTS,
  INBOUND_NOTE,
  type InboundCard,
  type InboundReport,
} from "@/lib/buzzy/inboundCheck";
import { offeredToolNames, policyFor, refusalFor } from "@/lib/buzzy/toolRegistry";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const run = Date.now().toString(36);
const USER = `cr21_${run}`;
const OTHER = `cr21other_${run}`;
const CO = `co_${run}a1b2c3d4`;

function src(rel: string): string {
  return readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
}

async function main() {
  const sql = await getSql();

  // ── 1. the report, from confirmed rows only (pure) ─────────────────────
  const full = inboundReport({
    paperId: `pp_${run}full0001`,
    jobId: `job_${run}full`,
    kind: "invoice",
    filename: "invoice-118.pdf",
    place: "the file invoice-118.pdf",
    facts: [
      { fact_key: "parties", label: "Who it's between", value: "From Northwind Ltd to Shane", place: "the file invoice-118.pdf" },
      { fact_key: "date", label: "The date", value: "2026-11-02", place: "the file invoice-118.pdf" },
      { fact_key: "amount", label: "The amount", value: "$1,250.00", place: "the file invoice-118.pdf" },
      { fact_key: "asked", label: "What's being asked", value: "Pay the November retainer", place: "page 1 of the file invoice-118.pdf" },
      { fact_key: "due", label: "The due date", value: "2026-12-01", place: "the file invoice-118.pdf" },
    ],
  });
  check("five confirmed lines → five findings", full.findings.length === 5, JSON.stringify(full.findings.map((f) => f.key)));
  check("every finding has a place", full.findings.every((f) => f.place.trim().length > 0), JSON.stringify(full.findings));
  check("every finding quotes the value exactly", full.findings.every((f) => f.sentence.includes(f.value)), JSON.stringify(full.findings));
  check("amount/asked/due are obligations, parties/date are facts",
    full.findings.filter((f) => f.kind === "obligation").map((f) => f.key).join() === "amount,asked,due");
  check("nothing confirmed is missing → no gaps", full.gaps.length === 0);
  check("no arithmetic verdict in v0", full.arithmetic === null);
  check("the note says what it does not do", full.note === INBOUND_NOTE && /no arithmetic verdict/.test(full.note));
  check("the reply quotes each place", full.findings.every((f) => full.reply.includes(f.place)));
  check("nothing claims to be sent or filed", /Nothing is sent or filed from this\./.test(full.reply));

  // A gap stays a gap, and says so without claiming anything about the prose.
  const gapped = inboundReport({
    paperId: `pp_${run}gap00001`,
    jobId: null,
    kind: "letter",
    filename: "",
    place: "the letter you pasted",
    facts: [
      { fact_key: "asked", label: "What's being asked", value: "Fix the fence by Friday", place: "the letter you pasted" },
      { fact_key: "due", label: "The due date", value: "", place: "the letter you pasted" }, // proposed/blank: the DB filter excludes it, the pure fn must too
    ],
  });
  check("a blank value is not a finding", gapped.findings.length === 1 && gapped.findings[0].key === "asked");
  check("blank value → the key is a gap, not a finding", gapped.gaps.map((g) => g.key).includes("due"));
  check("the gap sentence is about the confirmation, not the page",
    gapped.gaps.find((g) => g.key === "due")?.sentence === "No due date is confirmed on this paper.");
  check("questions are capped at three", gapped.questions.length <= 3, String(gapped.questions.length));
  check("each question stands on a confirmed line with a place",
    gapped.questions.every((q) => q.fact !== null && q.fact.place.trim().length > 0), JSON.stringify(gapped.questions));
  check("each question is about a missing key",
    gapped.questions.every((q) => gapped.gaps.some((g) => g.key === q.about)), JSON.stringify(gapped.questions));

  // A line kind we do not know is not quoted, and a confirmed line with no place
  // is named in `uncited` — never a finding without a place.
  const odd = inboundReport({
    paperId: `pp_${run}odd00001`,
    jobId: null,
    kind: "paper",
    filename: "",
    place: "the letter you pasted",
    facts: [
      { fact_key: "amount", label: "The amount", value: "$40.00", place: "" },
      { fact_key: "notes", label: "Notes", value: "call first", place: "the letter you pasted" },
      { fact_key: "asked", label: "What's being asked", value: "Book the van", place: "the letter you pasted" },
    ],
  });
  check("an unknown key is never quoted", odd.findings.every((f) => f.key !== "notes"));
  check("a confirmed line with no place is not a finding", odd.findings.length === 1 && odd.findings[0].key === "asked");
  check("…it is named in uncited", odd.uncited.length === 1 && odd.uncited[0].key === "amount");
  check("…and it is not also called a gap (that would be false)", !odd.gaps.some((g) => g.key === "amount"));

  // Cards: built here, written by the tap. An OBLIGATION waits; a fact
  // (parties, date) is not work and makes no card; a question needs you; a gap
  // is no card at all.
  const cards = inboundCards(gapped);
  check("cards use the four board columns", cards.every((c) => (INBOUND_COLUMNS as readonly string[]).includes(c.column)));
  check("a confirmed obligation waits", cards.some((c) => c.column === "Waiting"));
  check("a question needs you", cards.filter((c) => c.column === "Needs you").length === gapped.questions.length);
  check("a gap makes no card", cards.length === gapped.findings.length + gapped.questions.length);
  check("card ids are deterministic", JSON.stringify(inboundCards(gapped)) === JSON.stringify(cards));

  // The case the first head missed (10628): a five-line report. amount, asked and
  // due are the obligations; parties and date are facts about the paper.
  const fiveCards = inboundCards(full);
  check("a five-line report makes three Waiting cards", fiveCards.length === 3 && fiveCards.every((c) => c.column === "Waiting"),
    JSON.stringify(fiveCards.map((c) => c.id)));
  check("…amount, asked and due only", fiveCards.map((c) => c.id.split(":").pop()).join() === "amount,asked,due");
  check("…no card for parties or date", !fiveCards.some((c) => /:(parties|date)$/.test(c.id)));

  // ── 2. the real queries, on the real schema ────────────────────────────
  await sql`
    INSERT INTO buzzy_companies (id, user_id, name) VALUES (${CO}, ${USER}, 'Fence work')
  `;
  const jobId = `job_${run}check1`;
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${jobId}, ${USER}, NULL, 'Invoice you dropped', 'Not started', ${CO}, ${JSON.stringify({
      board: { Waiting: [], Working: [], "Needs you": [], Done: [] },
    })}::jsonb, now())
  `;
  const paperId = `pp_${run}real0001`;
  const storedBody = 'BZMETA\t{"sentence":"s","question":null,"gaps":[],"reply":"r"}\n' +
    "Invoice from Northwind Ltd. Total due $1,250.00 by 2026-12-01. Line item prose that is NOT a confirmed fact.";
  await sql`
    INSERT INTO buzzy_papers (id, user_id, company_id, job_id, session_id, filename, kind, place, body)
    VALUES (${paperId}, ${USER}, ${CO}, ${jobId}, NULL, 'invoice-118.pdf', 'invoice',
            'the file invoice-118.pdf', ${storedBody})
  `;
  await sql`
    INSERT INTO buzzy_paper_facts (id, paper_id, user_id, company_id, job_id, fact_key, label, value, status, place, original_value)
    VALUES
      (${`pf_${run}a1`}, ${paperId}, ${USER}, ${CO}, ${jobId}, 'parties', 'Who it''s between', 'From Northwind Ltd to Shane', 'confirmed', 'the file invoice-118.pdf', 'From Northwind Ltd to Shane'),
      (${`pf_${run}a2`}, ${paperId}, ${USER}, ${CO}, ${jobId}, 'amount',  'The amount', '$1,250.00', 'confirmed', 'the file invoice-118.pdf', '$1,250.00'),
      (${`pf_${run}a3`}, ${paperId}, ${USER}, ${CO}, ${jobId}, 'asked',   'What''s being asked', 'Pay the November retainer', 'confirmed', 'the file invoice-118.pdf', 'Pay the November retainer'),
      (${`pf_${run}a4`}, ${paperId}, ${USER}, ${CO}, ${jobId}, 'due',     'The due date', '2026-12-01', 'proposed', 'the file invoice-118.pdf', '2026-12-01'),
      (${`pf_${run}a5`}, ${paperId}, ${USER}, ${CO}, ${jobId}, 'date',    'The date', '', 'unknown', 'the file invoice-118.pdf', '')
  `;

  const before = {
    papers: (await sql`SELECT count(*)::int AS n FROM buzzy_papers WHERE user_id = ${USER}`)[0].n,
    facts: (await sql`SELECT count(*)::int AS n FROM buzzy_paper_facts WHERE user_id = ${USER}`)[0].n,
    jobs: (await sql`SELECT count(*)::int AS n FROM buzzy_jobs WHERE user_id = ${USER}`)[0].n,
    jobUpdated: (await sql`SELECT updated_at::text AS t FROM buzzy_jobs WHERE id = ${jobId}`)[0].t,
    jobData: (await sql`SELECT data::text AS d FROM buzzy_jobs WHERE id = ${jobId}`)[0].d,
  };

  const first = await inboundCheck(sql, USER, paperId);
  const second = await inboundCheck(sql, USER, paperId);

  const after = {
    papers: (await sql`SELECT count(*)::int AS n FROM buzzy_papers WHERE user_id = ${USER}`)[0].n,
    facts: (await sql`SELECT count(*)::int AS n FROM buzzy_paper_facts WHERE user_id = ${USER}`)[0].n,
    jobs: (await sql`SELECT count(*)::int AS n FROM buzzy_jobs WHERE user_id = ${USER}`)[0].n,
    jobUpdated: (await sql`SELECT updated_at::text AS t FROM buzzy_jobs WHERE id = ${jobId}`)[0].t,
    jobData: (await sql`SELECT data::text AS d FROM buzzy_jobs WHERE id = ${jobId}`)[0].d,
  };

  check("the check answers", first.ok === true, JSON.stringify(first));
  const report = (first.ok ? first.check : null) as InboundReport | null;
  check("two GETs write nothing (rows)", JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
  check("two GETs return the same report", JSON.stringify(first) === JSON.stringify(second));
  check("only confirmed lines are quoted (3)", report?.confirmed === 3, JSON.stringify(report?.findings.map((f) => f.key)));
  check("the proposed due date is a gap, not a finding",
    !!report && !report.findings.some((f) => f.key === "due") && report.gaps.some((g) => g.key === "due"));
  check("the unknown (blank) date is a gap too", !!report && report.gaps.some((g) => g.key === "date"));
  // CR-23: the page's prose may be quoted only as a clause (an exact stored
  // span), never as a confirmed finding. The fact list is still facts-only.
  check("no clause becomes a confirmed finding",
    !!report && !report.findings.some((f) => f.sentence.includes("Line item prose")));
  check("every clause quote is an exact substring of the stored body",
    !!report && report.clauses.every((c) => storedBody.includes(c.text)) && report.clauses.length > 0,
    JSON.stringify(report?.clauses));
  check("every finding has a place", !!report && report.findings.every((f) => f.place.trim().length > 0));
  check("the amount's place is the file it came from",
    !!report && report.findings.find((f) => f.key === "amount")?.place === "the file invoice-118.pdf");
  check("no arithmetic verdict", !!report && report.arithmetic === null);

  // ── 3. another account, a missing paper, a malformed id ────────────────
  const otherUser = await inboundCheck(sql, OTHER, paperId);
  check("another user's paper is 404", otherUser.ok === false && otherUser.status === 404, JSON.stringify(otherUser));
  const missing = await inboundCheck(sql, USER, `pp_${run}missing1`);
  check("a paper that does not exist is 404", missing.ok === false && missing.status === 404);
  const malformed = await inboundCheck(sql, USER, "pp_not-a-real-id");
  check("a malformed id is 404", malformed.ok === false && malformed.status === 404);
  const afterOther = (await sql`SELECT count(*)::int AS n FROM buzzy_paper_facts WHERE user_id = ${USER}`)[0].n;
  check("a refused read writes nothing either", afterOther === before.facts);

  // ── 4. unread: a saved paper with nothing confirmed ────────────────────
  const unreadId = `pp_${run}unread01`;
  const unreadRead = readPaper({ text: "", filename: "scan.pdf", fileKind: "photo" });
  await sql`
    INSERT INTO buzzy_papers (id, user_id, company_id, job_id, session_id, filename, kind, place, body)
    VALUES (${unreadId}, ${USER}, ${CO}, ${jobId}, NULL, 'scan.pdf', 'photo', ${unreadRead.place},
            ${'BZMETA\t{"sentence":"s","question":null,"gaps":[],"reply":"r"}\n'})
  `;
  // paper.ts's unread sentence is the one the owner sees; the check adds none of its own.
  check("the unread sentence is the full line", /^I couldn't read the words on this\. The lines stay unknown until you fill them in\.$/.test(unreadRead.sentence), unreadRead.sentence);
  await sql`
    INSERT INTO buzzy_paper_facts (id, paper_id, user_id, company_id, job_id, fact_key, label, value, status, place, original_value)
    VALUES (${`pf_${run}b1`}, ${unreadId}, ${USER}, ${CO}, ${jobId}, 'amount', 'The amount', '', 'unknown', ${unreadRead.place}, '')
  `;
  const unread = await inboundCheck(sql, USER, unreadId);
  check("an unread paper is no_confirmed_fact", unread.ok === false && unread.code === "no_confirmed_fact", JSON.stringify(unread));
  check("…with the accepted sentence", unread.ok === false && unread.error === INBOUND_NO_FACTS);
  check("…and it is not a crash (200)", unread.ok === false && unread.status === 200);

  // A blank line cannot be confirmed at all — so a confirmed line always has words.
  const blankConfirm = await updatePaperLine(sql, USER, unreadId, `pf_${run}b1`, "confirm");
  check("a blank line cannot be confirmed", blankConfirm.ok === false && /still blank/i.test(blankConfirm.error ?? ""), JSON.stringify(blankConfirm));
  const stillUnknown = await sql`SELECT status FROM buzzy_paper_facts WHERE id = ${`pf_${run}b1`}`;
  check("…its status stays unknown", String(stillUnknown[0].status) === "unknown");

  // ── 5. a locked PDF has no row to check ────────────────────────────────
  const lockedBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Page >>\n2 0 obj << /Encrypt 3 0 R >>\ntrailer << /Root 1 0 R /Encrypt 3 0 R >>\n%%EOF\n");
  const locked = await savePaper(sql, USER, {
    companyId: CO,
    jobId,
    sessionId: null,
    filename: "locked.pdf",
    text: "",
    fileKind: "pdf",
    pdfBytes: lockedBytes,
  });
  check("savePaper refuses a locked PDF by name", locked.ok === false && locked.code === "locked_pdf" && locked.status === 422, JSON.stringify(locked));
  const lockedRows = await sql`SELECT id FROM buzzy_papers WHERE user_id = ${USER} AND filename = 'locked.pdf'`;
  check("…and writes no row", lockedRows.length === 0);
  const lockedCheck = await inboundCheck(sql, USER, `pp_${run}locked01`);
  check("a locked PDF has nothing to check → 404", lockedCheck.ok === false && lockedCheck.status === 404);

  // ── 6. the tool gate ───────────────────────────────────────────────────
  const pol = policyFor("check_paper");
  check("check_paper is registered on the paper gate", pol?.gate === "paper", JSON.stringify(pol));
  check("check_paper is free", pol?.cost === "free");
  check("check_paper is read-only", pol?.sideEffects === "read-only");
  check("check_paper has no egress (Lockdown does not withhold it)", !pol?.egress);
  check("withheld without a paper", !offeredToolNames({ draftGateOpen: true }).includes("check_paper"));
  check("offered while a paper is on the job", offeredToolNames({ draftGateOpen: true, paper: true }).includes("check_paper"));
  check("still offered in Lockdown (nothing leaves BeeZilla)",
    offeredToolNames({ draftGateOpen: true, paper: true, lockdown: true }).includes("check_paper"));
  check("it explains itself when withheld", /no paper on this job/.test(refusalFor("check_paper", { draftGateOpen: true }) ?? ""));

  // The tool the model calls resolves the job's paper itself, and the route reads
  // the same module — no second copy of the rules.
  const serverSrc = src("src/lib/buzzy/server.ts");
  // Both paper tools read the paper through newestPaperId (the newest row on this
  // job, this account), so the read and the write can never disagree about which
  // paper they are about — and the id is never an argument the model supplies.
  check("server.ts runs the same module for the tool", /if \(tc\.name === "check_paper"\)/.test(serverSrc) && /inboundCheck\(sql, userId, paperId\)/.test(serverSrc) && /newestPaperId\(sql, userId, jobId\)/.test(serverSrc));
  check("the tool is offered only when a paper exists on the job", /paper: paperOnJob/.test(serverSrc) && /SELECT 1 FROM buzzy_papers WHERE job_id = \$\{jobId\}/.test(serverSrc));

  // ── 7. the route, and the two files that must stay as they were ────────
  const routeSrc = src("src/lib/buzzy/chat.nitro.ts");
  check("chat.nitro.ts imports inboundCheck", /import \{ inboundCheck \} from "\.\/inboundCheck"/.test(routeSrc) ||
    /import \{ inboundCheck, inboundWriteCards \} from "\.\/inboundCheck"/.test(routeSrc));
  check("GET /api/buzzy/papers/:id/check is wired", /method === "GET" && paperCheck/.test(routeSrc));
  check("the check route sits before the unmatched-route 404",
    routeSrc.indexOf('method === "GET" && paperCheck') > 0 &&
      routeSrc.indexOf('method === "GET" && paperCheck') < routeSrc.indexOf("unmatched /api/buzzy route"));
  // The tap: POST /api/buzzy/papers/:id/check/cards, signed in, after the lines
  // route (whose anchored regex cannot swallow /check/cards) and before the 404.
  check("POST /api/buzzy/papers/:id/check/cards is wired", /method === "POST" && paperCheckCards/.test(routeSrc));
  check("the tap route is ordered after the lines route and before the 404",
    routeSrc.indexOf('method === "POST" && paperCheckCards') > routeSrc.indexOf('method === "POST" && paperLine') &&
      routeSrc.indexOf('method === "POST" && paperCheckCards') < routeSrc.indexOf("unmatched /api/buzzy route"));
  const tapRegion = routeSrc.slice(routeSrc.indexOf("const paperCheckCards"), routeSrc.indexOf("POST /api/buzzy/review"));
  check("the tap refuses a signed-out caller before it writes",
    /getSessionUserFromHeaders/.test(tapRegion) && tapRegion.indexOf("getSessionUserFromHeaders") < tapRegion.indexOf("inboundWriteCards"));
  check("the GET /check route does not write", !/inboundWriteCards/.test(
    routeSrc.slice(routeSrc.indexOf('const paperCheck = path.match'), routeSrc.indexOf('const paperCheckCards'))));

  const moduleSrc = src("src/lib/buzzy/inboundCheck.ts");
  // The read is still write-free; the tap is the one write, and it comes after
  // the read functions in the file.
  check("the module's only write is the tap", (moduleSrc.match(/UPDATE buzzy_jobs/g) ?? []).length === 1 &&
    moduleSrc.indexOf("UPDATE buzzy_jobs") > moduleSrc.indexOf("export async function inboundWriteCards"));
  check("the module never inserts or deletes", !/\b(INSERT\s+INTO|DELETE\s+FROM)\b/i.test(moduleSrc));
  check("the tap does not open an execution board", !/ensureExecutionBoard|buzzy_missions|honey_drops|honeyDrops/.test(moduleSrc));
  check("the module never selects the paper body", !/\bbody\b/.test(moduleSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")));
  check("the module imports no arithmetic checker", !/from "\.\/review"|from "\.\/calc"/.test(moduleSrc));

  const reviewSrc = src("src/lib/buzzy/review.ts");
  check("review.ts is still the outbound checker", /export function checkArithmetic/.test(reviewSrc) && /itemCents\.length < 2 \|\| totalCents == null/.test(reviewSrc));
  check("review.ts was not touched by this CR", !/inboundCheck/.test(reviewSrc));

  const registrySrc = src("src/lib/buzzy/toolRegistry.ts");
  // Parsed, not pinned: this test was written when "paper" was the only gate #429 had not
  // yet added. The union that lands carries both (#429's "diagram" and this CR's "paper"),
  // and a literal-string assertion would call that correct union a failure. The agents' Hive
  // (#365) adds its own gate, "hive". Compared as a SET (sorted), because the order the gates
  // are declared in carries no meaning — only which gates exist does.
  const gateUnion = ((registrySrc.match(/export type ToolGate = ([^;]+);/)?.[1] ?? "").match(/"([a-z]+)"/g) ?? [])
    .map((s) => s.slice(1, -1))
    .sort();
  // Code Monkey's workshop (#372) adds "code" and the agents' Hive (#365) adds "hive":
  // this landing carries every gate, so the assertion is the whole union, sorted.
  // The schedule tool's own gate (#13641) adds "schedule": a write tool rides the
  // ask, never the surface. calendar-dates (stamped, room 15326) adds "calendar"
  // for the same reason: staging .ics files rides the ask, never the surface.
  check(
    'the gate union is always/browser/calendar/code/diagram/draft/hive/paper/schedule',
    gateUnion.join(",") === "always,browser,calendar,code,diagram,draft,hive,paper,schedule",
    gateUnion.join(","),
  );
  check("ToolContext carries paper", /paper\?: boolean/.test(registrySrc));
  check("ToolContext carries schedule (#13641)", /schedule\?: boolean/.test(registrySrc));
  check("ToolContext carries calendar (room 15326)", /calendar\?: boolean/.test(registrySrc));
  check("ToolContext still carries diagram (#429)", /diagram\?: boolean/.test(registrySrc));

  // ── 8. the tap: cards onto job.data.board, and nowhere else ────────────
  const canon = (v: unknown): string => {
    if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + canon(o[k])).join(",") + "}";
    }
    return JSON.stringify(v);
  };
  const jobData = async (id: string) =>
    JSON.parse((await sql`SELECT data::text AS d FROM buzzy_jobs WHERE id = ${id}`)[0].d as string) as Record<string, unknown>;
  const boardOf = (d: Record<string, unknown>) => (d.board ?? null) as Record<string, unknown[]> | null;
  const cardIds = (b: Record<string, unknown[]> | null) =>
    b ? INBOUND_COLUMNS.flatMap((c) => (b[c] ?? []).map((x) => String((x as { id?: unknown })?.id ?? ""))) : [];
  const paperOn = async (job: string | null, id: string, confirmed: Array<[string, string, string]>) => {
    await sql`
      INSERT INTO buzzy_papers (id, user_id, company_id, job_id, session_id, filename, kind, place, body)
      VALUES (${id}, ${USER}, ${CO}, ${job}, NULL, 'note.pdf', 'letter', 'the file note.pdf',
              ${'BZMETA\t{"sentence":"s","question":null,"gaps":[],"reply":"r"}\nprose that is NOT a confirmed fact'})
    `;
    for (const [key, label, value] of confirmed) {
      await sql`
        INSERT INTO buzzy_paper_facts (id, paper_id, user_id, company_id, job_id, fact_key, label, value, status, place, original_value)
        VALUES (${`pf_${run}_${id.slice(-8)}_${key}`}, ${id}, ${USER}, ${CO}, ${job}, ${key}, ${label}, ${value}, 'confirmed', 'the file note.pdf', ${value})
      `;
    }
  };

  const emptyBoard = { Waiting: [], Working: [], "Needs you": [], Done: [] };
  check("the job starts on an empty Talk board",
    canon(boardOf(await jobData(jobId))) === canon(emptyBoard), JSON.stringify(boardOf(await jobData(jobId))));

  // The GET, twice, on the job this is about: no write at all.
  const preTap = await jobData(jobId);
  await inboundCheck(sql, USER, paperId);
  await inboundCheck(sql, USER, paperId);
  check("two GETs still write nothing with the tap in the file",
    canon(await jobData(jobId)) === canon(preTap));

  // POST 1: parties/amount/asked confirmed → 2 obligation cards + 2 questions.
  const tap1 = await inboundWriteCards(sql, USER, paperId);
  const afterTap1 = await jobData(jobId);
  check("POST writes the cards", tap1.ok === true, JSON.stringify(tap1));
  check("…onto job.data.board", canon(boardOf(afterTap1)) === canon(tap1.ok ? tap1.board : null),
    `${JSON.stringify(boardOf(afterTap1))} vs ${JSON.stringify(tap1.ok ? tap1.board : null)}`);
  check("…the obligations wait (amount, asked)", cardIds(boardOf(afterTap1)).filter((i) => i.startsWith(`inbound:${paperId}:`) && !/:q\d+$/.test(i)).join() === `inbound:${paperId}:amount,inbound:${paperId}:asked`,
    cardIds(boardOf(afterTap1)).join());
  check("…the questions need you", (boardOf(afterTap1)?.["Needs you"] ?? []).length === 2,
    JSON.stringify(boardOf(afterTap1)?.["Needs you"]));
  check("…no card for the parties fact", !cardIds(boardOf(afterTap1)).some((i) => /:(parties|date)$/.test(i)));
  check("…the tap reports four new cards", tap1.ok && tap1.written === 4 && tap1.kept === 0 && tap1.createdBoard === false);

  // POST 2: the same paper again. Same ids, no duplicates, no second write — and
  // not even an updated_at bump, because nothing on the board actually changed.
  const updatedBeforeTap2 = (await sql`SELECT updated_at::text AS t FROM buzzy_jobs WHERE id = ${jobId}`)[0].t;
  const tap2 = await inboundWriteCards(sql, USER, paperId);
  const afterTap2 = await jobData(jobId);
  const updatedAfterTap2 = (await sql`SELECT updated_at::text AS t FROM buzzy_jobs WHERE id = ${jobId}`)[0].t;
  check("a second POST is idempotent (writes 0)", tap2.ok && tap2.written === 0 && tap2.kept === 4, JSON.stringify(tap2));
  check("…the board is unchanged", canon(afterTap2) === canon(afterTap1));
  check("…and job.updated_at is not bumped for no change", updatedBeforeTap2 === updatedAfterTap2,
    `${updatedBeforeTap2} vs ${updatedAfterTap2}`);
  const ids = cardIds(boardOf(afterTap2));
  check("…no duplicate card ids", ids.length === new Set(ids).size, ids.join());

  // GET after the write: the read still touches nothing (board or updated_at).
  await inboundCheck(sql, USER, paperId);
  check("GET /check writes nothing after cards exist", canon(await jobData(jobId)) === canon(afterTap2));

  // Another account: 404, board untouched.
  const otherTap = await inboundWriteCards(sql, OTHER, paperId);
  check("another user's paper is 404 and writes nothing",
    otherTap.ok === false && otherTap.status === 404 && canon(await jobData(jobId)) === canon(afterTap2), JSON.stringify(otherTap));

  // A paper with nothing confirmed: the read's sentence, and no write.
  const unreadTap = await inboundWriteCards(sql, USER, unreadId);
  check("no_confirmed_fact writes nothing (200)", unreadTap.ok === false && unreadTap.status === 200 &&
    unreadTap.code === "no_confirmed_fact" && unreadTap.error === INBOUND_NO_FACTS, JSON.stringify(unreadTap));
  check("…the job is untouched", canon(await jobData(jobId)) === canon(afterTap2));

  // A job with no board at all: the four columns are created, beside its own keys.
  const jobFresh = `job_${run}noboard`;
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${jobFresh}, ${USER}, NULL, 'Fresh job', 'Not started', ${CO},
            ${JSON.stringify({ title: "Fresh job", status: "Not started" })}::jsonb, now())
  `;
  const paperFresh = `pp_${run}fresh001`;
  await paperOn(jobFresh, paperFresh, [["amount", "The amount", "$80.00"]]);
  const tapFresh = await inboundWriteCards(sql, USER, paperFresh);
  const freshData = await jobData(jobFresh);
  check("a job with no board gets the four columns", tapFresh.ok && tapFresh.createdBoard === true &&
    INBOUND_COLUMNS.every((c) => Array.isArray(boardOf(freshData)?.[c])), JSON.stringify(tapFresh));
  check("…and the cards", tapFresh.ok && cardIds(boardOf(freshData)).includes(`inbound:${paperFresh}:amount`), JSON.stringify(boardOf(freshData)));
  check("…and the job's own keys survive", freshData.title === "Fresh job" && freshData.status === "Not started");
  check("…it does not open an execution, mission or spend surface",
    !Object.keys(freshData).some((k) => /^(execution|mission|missions|spend)$/i.test(k)) &&
      !Object.keys(afterTap2).some((k) => /^(execution|mission|missions|spend)$/i.test(k)),
    Object.keys(freshData).join());

  // A Sketch canvas keeps job.data.board for its own document. The tap refuses
  // by name and leaves it byte-identical rather than overwrite it.
  const jobCanvas = `job_${run}canvas1`;
  const canvas = { w: 1, h: 1, bg: "#141414", raster: null, strokes: [], images: [], order: [] };
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${jobCanvas}, ${USER}, NULL, 'Sketch job', 'Not started', ${CO},
            ${JSON.stringify({ title: "Sketch job", board: canvas })}::jsonb, now())
  `;
  const paperCanvas = `pp_${run}canvas01`;
  await paperOn(jobCanvas, paperCanvas, [["amount", "The amount", "$15.00"]]);
  const tapCanvas = await inboundWriteCards(sql, USER, paperCanvas);
  check("a canvas-style board is refused by name", tapCanvas.ok === false && tapCanvas.status === 409 &&
    tapCanvas.code === "board_not_talk", JSON.stringify(tapCanvas));
  check("…and left untouched", canon(boardOf(await jobData(jobCanvas))) === canon(canvas));

  // A paper that is on no job: nowhere to put cards, refused by name.
  const paperNoJob = `pp_${run}nojob001`;
  const jobsBefore = (await sql`SELECT count(*)::int AS n FROM buzzy_jobs WHERE user_id = ${USER}`)[0].n;
  await paperOn(null, paperNoJob, [["asked", "What's being asked", "Sign the form"]]);
  const tapNoJob = await inboundWriteCards(sql, USER, paperNoJob);
  const jobsAfter = (await sql`SELECT count(*)::int AS n FROM buzzy_jobs WHERE user_id = ${USER}`)[0].n;
  check("a paper with no job is refused by name", tapNoJob.ok === false && tapNoJob.code === "no_job" && tapNoJob.status === 409, JSON.stringify(tapNoJob));
  check("…and no job is created", jobsAfter === jobsBefore);

  // A card the owner already moved out of Waiting stays where they put it.
  const moved = boardOf(afterTap2)!;
  const working = moved.Waiting.splice(0, 1);
  moved.Working.push(...working);
  await sql`UPDATE buzzy_jobs SET data = jsonb_set(data, '{board}', ${JSON.stringify(moved)}::jsonb, true) WHERE id = ${jobId}`;
  const tapMoved = await inboundWriteCards(sql, USER, paperId);
  const movedData = boardOf(await jobData(jobId))!;
  check("the tap does not move a card the owner moved", tapMoved.ok && tapMoved.written === 0 &&
    movedData.Working.some((c) => String((c as { id?: unknown }).id) === String((working[0] as { id?: unknown }).id)) &&
    movedData.Waiting.length === 1, JSON.stringify(movedData));

  // ── 9. the tap as a tool (CR-22): asked for, gated, aimed by the harness ──
  // §8 proved the tap writes correctly. This section is about the one thing a tool
  // adds to a button: the MODEL chooses to call it. So the harness — never the
  // model's arguments — must decide which paper, a plain chat turn must keep
  // streaming unless the owner actually asked for cards, and the sentence the
  // reply is built from must never claim more than the write returned.
  const oneCard: InboundCard = { id: "inbound:x:amount", title: "The amount", note: "n", place: "p", column: "Waiting" };
  const needCard: InboundCard = { id: "inbound:x:q1", title: "What is the due date?", note: "n", place: null, column: "Needs you" };

  check("a new card is reported as put on the board",
    inboundTapLine({ written: 1, kept: 0, cards: [oneCard] }) === "Put one card on the board.",
    inboundTapLine({ written: 1, kept: 0, cards: [oneCard] }));
  check("two new cards are counted",
    /^Put 2 cards on the board\.$/.test(inboundTapLine({ written: 2, kept: 0, cards: [oneCard, needCard] })),
    inboundTapLine({ written: 2, kept: 0, cards: [oneCard, needCard] }));
  check("a second call says the board is unchanged, not that it failed",
    /already on the board/.test(inboundTapLine({ written: 0, kept: 2, cards: [oneCard, needCard] })) &&
      !/fail|error/i.test(inboundTapLine({ written: 0, kept: 2, cards: [oneCard, needCard] })),
    inboundTapLine({ written: 0, kept: 2, cards: [oneCard, needCard] }));
  check("a partial write names both numbers",
    /Put one card on the board\. The other card was already on the board/.test(inboundTapLine({ written: 1, kept: 1, cards: [oneCard, needCard] })),
    inboundTapLine({ written: 1, kept: 1, cards: [oneCard, needCard] }));
  check("a paper with nothing to place says so",
    /nothing to place/i.test(inboundTapLine({ written: 0, kept: 0, cards: [] })) &&
      !/Put 0|0 cards/i.test(inboundTapLine({ written: 0, kept: 0, cards: [] })),
    inboundTapLine({ written: 0, kept: 0, cards: [] }));

  // The ask. A false positive only costs a buffered turn (the write is gated by a
  // paper being on the job); a false negative would leave the owner's request
  // answered by prose, which is the bug this tool exists to end.
  const asked = [
    "put those tickets on the board",
    "add the cards to my board",
    "can you put them on the board?",
    "Put the obligations on the Waiting column",
    "stick this on the board as tasks",
  ];
  const notAsked = [
    "how do I put cards on the board?",
    "what's on the board",
    "put the file in the Library",
    "does this look right to you?",
    "",
  ];
  check("an ask for the cards on the board is recognised",
    asked.every((m) => asksForPaperCards(m)), asked.filter((m) => !asksForPaperCards(m)).join(" | "));
  check("a question about the board, or an unrelated ask, is not",
    notAsked.every((m) => !asksForPaperCards(m)), notAsked.filter((m) => asksForPaperCards(m)).join(" | "));

  // The schema: no arguments, so nothing the model writes can pick the paper.
  const writeSchema = WRITE_PAPER_CARDS_TOOL.function;
  check("the tool is named write_paper_cards", writeSchema.name === "write_paper_cards", writeSchema.name);
  check("it takes no arguments — the paper is never the model's to choose",
    Object.keys(writeSchema.parameters.properties).length === 0 &&
      writeSchema.parameters.required.length === 0 &&
      writeSchema.parameters.additionalProperties === false,
    JSON.stringify(writeSchema.parameters));
  check("it says what it will not do",
    /no mission, no plan, no spend/.test(writeSchema.description) && /Safe to call twice/.test(writeSchema.description));

  // The registry: same gate as the read, free, no egress, and honest about writing.
  const writePolicy = policyFor("write_paper_cards");
  check("the tap is registered on the paper gate",
    !!writePolicy && writePolicy.gate === "paper" && writePolicy.offered === true,
    JSON.stringify(writePolicy));
  check("…free, no egress, and marked as writing the owner's account",
    writePolicy?.cost === "free" && !writePolicy?.egress && writePolicy?.sideEffects === "writes-account",
    JSON.stringify(writePolicy));
  check("…with a wall clock and a byte cap",
    (writePolicy?.timeoutMs ?? 0) > 0 && (writePolicy?.maxResultBytes ?? 0) > 0);
  const paperTurn = offeredToolNames({ draftGateOpen: false, paper: true });
  check("a paper turn is offered both the read and the tap",
    paperTurn.includes("check_paper") && paperTurn.includes("write_paper_cards"), paperTurn.join(","));
  const noPaperTurn = offeredToolNames({ draftGateOpen: true });
  check("a turn with no paper is offered neither",
    !noPaperTurn.includes("check_paper") && !noPaperTurn.includes("write_paper_cards"), noPaperTurn.join(","));
  check("withheld, the tap says why",
    /no paper/.test(refusalFor("write_paper_cards", { draftGateOpen: false }) ?? ""),
    String(refusalFor("write_paper_cards", { draftGateOpen: false })));

  // The harness sends exactly one paper, and the model never names it.
  const jobNewest = `job_${run}newest1`;
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${jobNewest}, ${USER}, NULL, 'Two papers', 'Not started', ${CO},
            ${JSON.stringify({ title: "Two papers" })}::jsonb, now())
  `;
  const paperOlder = `pp_${run}older001`;
  const paperNewer = `pp_${run}newer001`;
  await paperOn(jobNewest, paperOlder, [["date", "The date", "2026-11-01"]]);
  // Two papers can land in the same millisecond, so the test states which is
  // older rather than hoping the clock separates them.
  await sql`UPDATE buzzy_papers SET created_at = now() - interval '1 hour' WHERE id = ${paperOlder}`;
  await paperOn(jobNewest, paperNewer, [["due", "The due date", "2026-12-01"]]);
  check("the harness picks the newest paper on the job",
    (await newestPaperId(sql, USER, jobNewest)) === paperNewer, String(await newestPaperId(sql, USER, jobNewest)));
  check("…none when the job has no paper",
    (await newestPaperId(sql, USER, `job_${run}none0001`)) === null);
  check("…and never another account's paper",
    (await newestPaperId(sql, OTHER, jobNewest)) === null);

  // And the wiring in the loop: an executor exists, it calls the tap with the
  // harness's paper, and an explicit ask forces the call while nothing else does.
  const serverSrc22 = src("src/lib/buzzy/server.ts");
  const branch = (serverSrc22.match(/tc\.name === "write_paper_cards"[\s\S]{0,1400}/) ?? [""])[0];
  check("the loop has an executor for the tap", branch.length > 0);
  check("…it calls inboundWriteCards with the paper the harness chose",
    /newestPaperId\(sql, userId, jobId\)/.test(branch) && /inboundWriteCards\(sql, userId, paperId\)/.test(branch),
    branch.slice(0, 220));
  check("…and never with anything the model wrote",
    !/content\.paper|content\.id|String\(content\./.test(branch), branch.slice(0, 220));
  check("an explicit ask forces the call, on a paper turn only",
    // CR-61 moved the tool-choice chain into toolSelect.ts; the forcing rule
    // lives there now: asksForPaperCards(message) feeds it, and the
    // write_paper_cards rule fires only when paperOnJob && paperWrite.
    (() => {
      const sel = src("src/lib/buzzy/toolSelect.ts");
      const srv = src("src/lib/buzzy/server.ts");
      const rule = (sel.match(/tool: "write_paper_cards"[\s\S]{0,200}/) ?? [""])[0];
      return /paperWrite: asksForPaperCards\(message\)/.test(sel) &&
        /when: \(a, f\) => Boolean\(f\.paperOnJob\) && a\.paperWrite/.test(rule) &&
        /paperOnJob/.test(srv);
    })(),
    "");
  // The echo guard names every tool; the two paper tools must both be in it. Asserted
  // by name rather than by adjacency, so an added tool cannot turn this red.
  const echoLine = (serverSrc22.match(/const TOOL_ECHO = [^\n]*/) ?? [""])[0];
  check("a tool echo is caught, and the board card is named",
    /\bcheck_paper\b/.test(echoLine) &&
      /\bwrite_paper_cards\b/.test(echoLine) &&
      /write_paper_cards: "Put the tickets on the board"/.test(serverSrc22));

  console.log(`\n${failures === 0 ? "all checks passed" : failures + " FAILED"}`);
  if (failures) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
