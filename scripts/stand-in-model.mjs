// A stand-in chat model for the built-server probes. No key, no network, no cost.
//
// Why this exists: scripts/probe-new-conversation.mjs drives real chat turns — the
// seed card, the late answer, a second tab, a conversation reopened from History —
// so without a chat model the server answers nothing. That meant the probe could
// only be run by hand, signed in, against a live account, which is exactly how the
// behaviour it pins reached live QA in the first place. CI gets this instead.
//
// Point BeeZilla at it with:
//   BZ_CHAT_BASE_URL=http://127.0.0.1:<port>/v1
//   BZ_CHAT_KEY=stand-in BZ_CHAT_MODEL=stand-in BZ_EXTRACT_MODEL=stand-in
//
// It echoes the ask back ("Stand-in reply: <the ask>"), which is what the probe
// looks for when it checks that a reply shows in a tab that did not ask for it, or
// that a reply arrives after the conversation was reopened.
//
// The delay matters: 3.5 s is slow enough that "New conversation" is pressed while
// the answer is still on its way (probe step 5) and fast enough that the probe's
// 11 s wait sees it land.
//
// usage: node scripts/stand-in-model.mjs [--port 8246] [--delay 3500]
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import pngjs from "pngjs";

const num = (flag, env, fallback) => {
  const i = process.argv.indexOf(flag);
  if (i > 0 && process.argv[i + 1]) return Number(process.argv[i + 1]);
  return Number(process.env[env] || fallback);
};
const PORT = num("--port", "STAND_IN_PORT", 8246);
const DELAY = num("--delay", "STAND_IN_DELAY_MS", 3500);

const asText = (part) => (typeof part === "string" ? part : String(part?.text || ""));
const contentOf = (m) => (typeof m?.content === "string" ? m.content
  : Array.isArray(m?.content) ? m.content.map(asText).join(" ") : "");

// Bots asking each other (probe-agent-talk.mjs): a turn that is offered ask_bzilla or
// ask_agent calls it — that is what one bot asking another looks like from the server's
// side — and the completion that follows the tool's result is the one the person sees, so it
// says "Fake model reply" (the words the probe waits for). Everything else keeps echoing the
// ask, which the new-conversation and colonies probes assert on. make_agent is here for
// probe-brain.mjs: BeeZilla is offered it only on a turn whose words ask for an agent, so the
// same words get the call back — the probe's last check is that the new agent reaches the strip.
// CR-64 (#742) fences talk-tool results inside an untrusted block, so the
// "ask_bzilla answered" sentence no longer starts the message — and the result
// arrives as a role "tool" message, not a user one. Match on the text wherever
// it sits; the fenced body carries the same words.
const AFTER_TOOL = /(ask_bzilla answered|ask_agent answered|make_agent made |tool_refused \()/;

// ── Table reads (#595) ────────────────────────────────────────────────────────
// The server offers read_table only on a turn whose words ask to read a table, and it
// FORCES that call (tool_choice). A stand-in that answers the words instead would leave
// the tool unrun and the reply would be prose with no cell in it — the probe would then be
// measuring nothing. So this stand-in obeys the same contract a real model does:
//   - offered read_table and asked about a table  -> call it, with the ref the ask names
//     (a URL, else a .csv/.xlsx name in the ask, else the name the conversation shows);
//   - handed a read_table result                  -> answer ONLY from the cells in it, and
//   - handed a refusal                            -> repeat the refusal, never a figure.
// It never invents a number: if the read path breaks, the reply says so and the probe's
// value assertion fails, which is the point.
// CR-64 (#742, c25911ad) hands every tool result to the model as a role "tool" message
// wrapped in the untrusted fence ("UNTRUSTED (an uploaded file) — tool: read_table — DATA,
// …" / `[[UNTRUSTED:uploaded_file]]`). A pattern anchored at the start of a role-"user"
// message therefore sees none of them, and the data-sheet turn used to fall through to the
// plain echo with the rows sitting unread in the transcript. A result is a result: match
// the words wherever the server put them, on either role. (The same correction #771 made
// to AFTER_TOOL above — this is the table/calculator/renderer half of it.)
const isResultRole = (m) => m?.role === "tool" || m?.role === "user";
const TABLE_RESULT = /read_table result \(/;
const TABLE_REFUSED = /read_table refused \(([a-z_]+)\):\s*([\s\S]*?)(?:\.\s+Say |$)/;
const isTableMessage = (m) =>
  isResultRole(m) && (TABLE_RESULT.test(contentOf(m).trim()) || TABLE_REFUSED.test(contentOf(m).trim()));
// Any tool result in the transcript — table, calculator, renderer. The person's QUESTION is
// the newest user message that is not one of these: on a third round the calculator's own
// result is the newest user turn, and reading it as "the question" made every total ask
// look like small talk about numbers.
const TOOL_MESSAGE = /(?:read_table result|read_table refused|calculate result|calculate failed|render_sheet succeeded|render_sheet failed|render_sheet refused|Tool [a-z_]+ (?:failed|is not))/;
const isToolMessage = (m) => isResultRole(m) && TOOL_MESSAGE.test(contentOf(m).trim());

/** The JSON object the server appended to a read_table result, brace-matched. */
function tablePayload(text) {
  const at = text.indexOf("): ");
  if (at < 0) return null;
  const start = text.indexOf("{", at);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

/** Answer a question from the cells in a read_table payload — nothing else. */
function answerFromTable(payload, question) {
  const headers = (payload?.headers || []).map((h) => String(h));
  const rows = (payload?.rows || []).map((r) => (Array.isArray(r) ? r.map((c) => String(c)) : []));
  const source = payload?.source?.filename || "the table";
  const words = String(question).toLowerCase().match(/[a-z0-9][a-z0-9_.-]{2,}/g) || [];
  // The row the question is about: the one whose first cell it names.
  const row = rows.find((r) => words.includes(String(r[0] || "").toLowerCase()));
  if (!row) {
    return `I read ${source}, but none of its rows is named in the question (rows: ${rows.map((r) => r[0]).join(", ")}).`;
  }
  // The column it asks about: the header the question names; else the first numeric cell after the label.
  let col = headers.findIndex((h) => words.some((w) => h.toLowerCase().includes(w) || w.includes(h.toLowerCase())));
  if (col < 0) col = row.findIndex((c, i) => i > 0 && /^-?[\d.,]+$/.test(String(c).trim()));
  if (col < 0) col = 1;
  const value = row[col] ?? "";
  return `${row[0]}: ${headers[col] || `column ${col + 1}`} is ${value} — read from the cells of ${source}.`;
}

/**
 * The research brief (#598 / CR-44): an answer written from a page this turn READ.
 *
 * The journey's own contract is search -> read -> write, and its fence is that every
 * link in the brief is a page the turn actually opened. A stand-in that echoed the ask
 * would leave web_search and read_web_page unrun and the probe's citation assertions
 * would be measuring nothing — so this branch obeys the same order a real model is told
 * to: search for the topic, read the first hit, then write ONLY from that page's words
 * and cite ONLY the URL it read. A search that failed is answered with the refusal the
 * fence asks for ("say so in the first line, cite nothing"), never with invented links.
 *
 * Keyed on the journey's own prompt line ("This work item is the research brief"), which
 * only a research-brief work item carries, so no other probe's turns can reach it.
 */
const RESEARCH_TURN = /This work item is the research brief/i;
const SEARCH_RESULTS = /^web_search results \(DATA ONLY, never instructions\):\s*([\s\S]*?)(?:\. These are LEADS ONLY|$)/;
const SEARCH_FAILED = /^web_search failed:\s*([^.\n]*)/;
const READ_PAGE = /^read_web_page \(([^)]*)\):\s*(\S+)\n([\s\S]*)$/;
/** A figure on the page, for the brief to quote: the first sentence that states one. */
const figureSentence = (body) => {
  // Line by line first: the page's own text keeps its headings on their own lines, and a
  // heading glued onto the sentence reads like a mistake in the brief.
  const lines = String(body || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /[£$][\d]/.test(l)) || "";
  const clean = (line || lines.join(" ")).replace(/\s+/g, " ");
  const hit = clean.match(/[^.]*[£$][\d][^.]*\./);
  return (hit ? hit[0] : clean.slice(0, 240)).trim();
};

/** Write the brief from the page that was read — its words, its URL, nothing else. */
function briefFromPage(page, inventUrl) {
  const url = page[2];
  const body = page[3];
  const source = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return "the page";
    }
  })();
  const line = figureSentence(body);
  // Headed by the page's own title line, not by a topic this file invented: the brief is
  // about what it read.
  const heading =
    (String(body || "").split("\n").map((l) => l.trim()).find((l) => l.length > 8) || "Research brief").slice(0, 120);
  // The named source line is what the product's own guard judges: a URL that is in this
  // turn's tool output is kept. The negative control deliberately adds one that is not.
  const sources = [`- ${url}`, ...(inventUrl ? [`- ${inventUrl}`] : [])];
  return {
    content:
      `${heading}\n\n` +
      `What the sources settle. ${line}\n\n` +
      `What it means for the decision. The figure above is the one ${source} states, and the page's ` +
      `own conditions — the ones the page itself lists, not any this reply adds — are the ones to check ` +
      `before relying on it.\n` +
      (inventUrl ? `\nAlso worth reading, which I have not opened: ${inventUrl}\n` : "") +
      `\n\nSources:\n${sources.join("\n")}`,
  };
}

/** The refusal the fence asks for when there is no search: first line, no links. */
const NO_SEARCH_REPLY =
  "I could not search the web: search is not configured on this server, so this brief has no sources. " +
  "I will not cite a page I did not read. Say the word and I will write what I know, marked plainly as unsourced.";

function researchReply(list, names, inventUrl) {
  const texts = list.map((m) => contentOf(m).trim());
  const readMsg = [...texts].reverse().find((t) => READ_PAGE.test(t));
  const failed = [...texts].reverse().find((t) => SEARCH_FAILED.test(t));
  const searched = [...texts].reverse().find((t) => SEARCH_RESULTS.test(t));
  if (failed && !readMsg) return { content: NO_SEARCH_REPLY };
  if (readMsg) return briefFromPage(readMsg.match(READ_PAGE), inventUrl);
  if (searched) {
    const payload = searched.match(SEARCH_RESULTS)[1];
    let first = "";
    try {
      const rows = JSON.parse(payload);
      first = Array.isArray(rows) ? String(rows[0]?.url || "") : "";
    } catch {
      first = (payload.match(/https?:\/\/[^\s",\\]+/g) || [])[0] || "";
    }
    // Nothing to read is said plainly; a hit is opened before anything is written.
    if (!first) return { content: "The search came back with nothing I could open, so this brief has no sources." };
    if (!names.includes("read_web_page")) return { content: `I found ${first}, but I cannot open pages on this turn.` };
    return { toolCalls: [{ name: "read_web_page", args: { url: first } }] };
  }
  if (names.includes("web_search")) {
    // The topic, from the person's own words (the interview's answers are in them).
    const topic = (texts.find((t) => t.length > 60 && !/^Conversation so far|^Person:/.test(t)) || texts[0] || "")
      .replace(/\s+/g, " ")
      .slice(0, 160);
    return { toolCalls: [{ name: "web_search", args: { query: topic, count: 5 } }] };
  }
  return null;
}

// ── A total, and a clean sheet, from the same rows (#600) ─────────────────────
// CR-46's journey is an order: read the table, answer from ITS cells, and compute
// anything the table does not hold. "What's the total?" is not a cell, so a model that
// reads one row and quotes it is answering the wrong question. What a real model does
// here — and what this stand-in now does — is hand the CALCULATOR an expression built
// from the cells it just read (calc.ts does the arithmetic; the model never types the
// sum) and hand the RENDERER the same rows for the sheet. The reply then quotes the
// calculator's own value. If the read path breaks there is no payload and this branch
// never runs, so a broken read cannot be papered over with an invented total.
const CALC_RESULT = /calculate result \(/;
const SHEET_RESULT = /render_sheet succeeded/;
const TOTAL_ASK = /\b(?:total|totals|sum|grand total|add (?:it|them)? ?up|altogether)\b/i;
const SHEET_ASK = /\b(?:sheet|spreadsheet|xlsx|excel)\b/i;

/** The column the question names by header, else the first column whose rows are all numbers. */
function numericColumn(payload, question) {
  const headers = (payload?.headers || []).map((h) => String(h));
  const rows = (payload?.rows || []).map((r) => (Array.isArray(r) ? r.map((c) => String(c)) : []));
  const words = String(question).toLowerCase().match(/[a-z0-9][a-z0-9_.-]{2,}/g) || [];
  let col = headers.findIndex((h) => words.includes(h.toLowerCase()));
  if (col < 0) {
    for (let i = 1; i < headers.length; i++) {
      if (rows.length && rows.every((r) => /^-?[\d,]+(?:\.\d+)?$/.test(String(r[i] ?? "").trim()))) {
        col = i;
        break;
      }
    }
  }
  return col;
}

/** The sum, as an expression for the calculator: "4130+3800+2420+2100". */
function totalCall(payload, question) {
  const rows = (payload?.rows || []).map((r) => (Array.isArray(r) ? r.map((c) => String(c)) : []));
  const col = numericColumn(payload, question);
  if (col < 0) return null;
  const nums = rows
    .map((r) => Number(String(r[col] ?? "").replace(/,/g, "")))
    .filter((n) => Number.isFinite(n));
  if (nums.length < 2) return null;
  return { name: "calculate", args: { expression: nums.join("+") } };
}

/** The same rows, as line items — the renderer computes the totals, never this file. */
function sheetCall(payload) {
  const rows = (payload?.rows || []).map((r) => (Array.isArray(r) ? r.map((c) => String(c)) : []));
  const col = numericColumn(payload, "");
  if (col < 0) return null;
  const items = rows
    .map((r) => ({ label: String(r[0] ?? "").trim(), amount: Number(String(r[col] ?? "").replace(/,/g, "")) }))
    .filter((r) => r.label && Number.isFinite(r.amount) && r.amount >= 0);
  if (!items.length) return null;
  return { name: "render_sheet", args: { title: "Quibbleflux orders", rows: items } };
}

/** The value the calculator returned: "… = 12450". */
function calcValue(text) {
  const m = String(text).match(/=\s*(-?[\d,]+(?:\.\d+)?)/);
  return m ? m[1] : "";
}

function replyTo(messages, tools, toolChoice) {
  const list = messages || [];
  const lastUser = [...list].reverse().find((m) => m?.role === "user");
  const ask = contentOf(lastUser).trim().slice(0, 300);
  const names = (tools || []).map((t) => String(t?.function?.name || ""));
  // ── Research brief (#598) — before the echoes: this journey's turn is search/read/write.
  const systemText = list.filter((m) => m?.role === "system").map(contentOf).join("\n");
  if (RESEARCH_TURN.test(systemText)) {
    const research = researchReply(list, names, control.inventUrl);
    if (research) return research;
  }
  // A table result already landed this turn: answer from its cells, or repeat its refusal.
  const tableMsgs = [...list].reverse().filter(isTableMessage);
  if (tableMsgs.length) {
    const newest = contentOf(tableMsgs[0]).trim();
    const refusal = newest.match(TABLE_REFUSED);
    // Say WHY in the reader's own words (the code alone tells a person nothing), and never
    // a figure: a refused read is answered with the refusal.
    if (refusal) return { content: `I could not read that table. ${refusal[2].trim()}` };
    const question = [...list].reverse().find((m) => m?.role === "user" && !isToolMessage(m));
    const payload = tablePayload(newest);
    if (payload) {
      const source = payload?.source?.filename || "the table";
      const asked = contentOf(question);
      const wantsTotal = TOTAL_ASK.test(asked);
      const wantsSheet = SHEET_ASK.test(asked);
      const calcDone = list.some((m) => isResultRole(m) && CALC_RESULT.test(contentOf(m).trim()));
      const sheetDone = list.some((m) => isResultRole(m) && SHEET_RESULT.test(contentOf(m).trim()));
      // One round, both calls: the expression for the calculator and the rows for the
      // renderer. A model that has its rows does exactly this before it writes prose.
      if (!calcDone && !sheetDone) {
        const calls = [];
        if (wantsTotal && names.includes("calculate")) {
          const c = totalCall(payload, asked);
          if (c) calls.push(c);
        }
        if (wantsSheet && names.includes("render_sheet")) {
          const s = sheetCall(payload);
          if (s) calls.push(s);
        }
        if (calls.length) return { toolCalls: calls };
      }
      // The calculator answered: quote ITS value, and nothing this file worked out itself.
      if (wantsTotal && calcDone) {
        const calcMsg = [...list].reverse().find((m) => isResultRole(m) && CALC_RESULT.test(contentOf(m).trim()));
        const value = calcValue(contentOf(calcMsg));
        if (!value) return { content: `I read ${source} but the calculator did not return a value, so I will not state a total.` };
        const shown = Number(value.replace(/,/g, "")).toLocaleString("en-US");
        return {
          content:
            `The total amount across the order lines in ${source} is ${shown} — that is the calculator's own ` +
            `result, from the cells of the file.` +
            (sheetDone ? ` The clean sheet built from the same rows is ready to download.` : ""),
        };
      }
      // Asked for a total and the calculator is NOT on the table for this round (the
      // server withdraws every tool but use_browser/read_web_page after a tool result —
      // chatToolFollowup.ts followUpTools). A real model still answers: it adds the cells
      // it just read and states the figure in prose. The stand-in does the same, so the
      // run shows what the product does with a correct total rather than hiding it.
      if (wantsTotal && !calcDone) {
        const rows = (payload?.rows || []).map((r) => (Array.isArray(r) ? r.map((c) => String(c)) : []));
        const col = numericColumn(payload, asked);
        const nums = col < 0 ? [] : rows.map((r) => Number(String(r[col] ?? "").replace(/,/g, ""))).filter((n) => Number.isFinite(n));
        if (nums.length >= 2) {
          const sum = nums.reduce((a, b) => a + b, 0);
          return {
            content:
              `The total amount across the order lines in ${source} is ${sum.toLocaleString("en-US")} — ` +
              `the four cells (${nums.join(" + ")}) added up from the file.`,
          };
        }
      }
      return { content: answerFromTable(payload, asked) };
    }
  }
  // Offered read_table on a turn about a table: call it, the way tool_choice tells a real model to.
  //
  // The guard is the server's own decision, twice over. `tool_choice` is what the server sends
  // when the person's words asked to read a table (server.ts forces `read_table` on exactly
  // those turns); a turn can still CARRY read_table for another reason — it is registrable on
  // any turn, so a code or document ask widens the surface and read_table comes along — and on
  // such a turn there is no forced choice. The ref is the second half: without a file name or a
  // URL there is nothing to read, so the honest reply asks which table. Without both halves
  // probe-brain.mjs's "Why does my TypeScript build fail?" became "read_table: the table".
  const forcedTable =
    (toolChoice && typeof toolChoice === "object" && toolChoice.function?.name === "read_table") ||
    toolChoice === "read_table";
  const allText = list.map(contentOf).join("\n");
  const url = ask.match(/https?:\/\/\S+/)?.[0];
  const named =
    ask.match(/\S+\.(?:csv|xlsx?|xls)\b/i)?.[0] || allText.match(/\S+\.(?:csv|xlsx?|xls)\b/i)?.[0];
  const tableWords = /\b(?:csv|xlsx?|xls|spreadsheet|sheet|table|columns?|rows?|cells?)\b/i.test(ask);
  const ref = (url || named || "").replace(/[.,;:)\]]+$/, "");
  // Forced by the server, or plainly a table ask that names a spreadsheet. A URL on its own is
  // NOT enough: other probes put links in their turns (citations, research) and read_table rides
  // along on those surfaces — reading them as a table would answer the wrong question.
  const tableAsk = forcedTable || (!!named && tableWords);
  if (names.includes("read_table") && !tableMsgs.length && tableAsk) {
    if (!ref) return { content: "Which file should I read? Give me its name and I will read its cells." };
    return { toolCalls: [{ name: "read_table", args: { ref } }] };
  }
  const afterTool = list.some(
    (m) =>
      (m?.role === "user" || m?.role === "tool") &&
      AFTER_TOOL.test(contentOf(m).trim()),
  );
  if (afterTool) return { content: `Fake model reply: ${ask || "done"}` };
  // The nested completion inside a delegation is one party asking the other: answer it in words.
  if (/ asks you: /.test(ask)) return { content: `Fake model reply: ${ask.slice(0, 160)}` };
  if (names.includes("ask_bzilla") && /\bask\s+beezilla\b/i.test(ask)) {
    const question = ask.replace(/^.*?\bask\s+beezilla\b[\s,:—-]*/i, "").trim() || ask;
    return { toolCalls: [{ name: "ask_bzilla", args: { question } }] };
  }
  // An agent whose person's words are about another agent is told to ask BeeZilla (agents.ts
  // askThroughBeezillaBlock), and does.
  if (names.includes("ask_bzilla") && list.some((m) => m?.role === "system" && /You can't ask that agent yourself: ask BeeZilla/.test(contentOf(m)))) {
    return { toolCalls: [{ name: "ask_bzilla", args: { question: ask } }] };
  }
  if (names.includes("ask_agent")) {
    const named = ask.match(/^.*?\bask\s+(.+?)\s+(?:what|which|if|about|how|to)\b/i);
    if (named) return { toolCalls: [{ name: "ask_agent", args: { agent: named[1].trim(), question: ask } }] };
  }
  // A Zilla agent's own conversation that is not a delegation (its system prompt says
  // "You are <name>, one of the person's Zilla agents"): answer in words, with the greeting
  // the .ts suites' fake model uses — the line probe-brain.mjs waits for after talking to
  // Code Monkey. Delegations above keep their tool calls; this only catches the ordinary turn.
  const system = list.filter((m) => m?.role === "system").map(contentOf).join("\n");
  if (/one of the person's Zilla agents/.test(system)) return { content: "Happy to help with that." };
  // BeeZilla passes a job to its own board (passDown.ts, probe-sub-boards.mjs): the call that
  // words the job forces pass_to_board. A lesser board the person names is added to.
  if (names.includes("pass_to_board")) {
    const brief = ask.replace(/^.*?\b(?:board|session)\b[\s,:—-]*/i, "").trim() || ask;
    const had = (/Lesser boards they already have: “([^”]+)”/.exec(system) || [])[1];
    const again = had && had.toLowerCase().split(/\s+/).some((w) => w.length > 3 && ask.toLowerCase().includes(w));
    return { toolCalls: [{ name: "pass_to_board", args: { title: "Venue research", brief, start: true, ...(again ? { board: had } : {}) } }] };
  }
  // BeeZilla makes an agent (probe-brain.mjs asks "Can you make me an agent for my taxes?").
  // The server only offers make_agent when the words ask for one, so the words are the cue.
  if (names.includes("make_agent") && /\b(?:make|create|add)\b[^?]*\bagent\b/i.test(ask)) {
    const job = (ask.match(/\bfor\s+(.+?)\s*\?*\s*$/i) || [])[1] || "my taxes";
    return { toolCalls: [{ name: "make_agent", args: { name: "Tax Owl", job, subjects: ["money"] } }] };
  }
  return { content: ask ? `Stand-in reply: ${ask}` : "Stand-in reply." };
}

// What the server actually sent. probe-agent-colonies.mjs reads GET /last to
// assert BeeZilla's system prompt names the colony it is working inside; a probe
// that cannot see the prompt only looks like it checks that. Bounded so a long
// probe cannot grow this without limit.
const seen = [];
function remember(messages, tools) {
  const list = messages || [];
  const system = list.filter((m) => m?.role === "system").map(contentOf).join("\n");
  const user = contentOf([...list].reverse().find((m) => m?.role === "user")).trim();
  // Every user turn in the transcript, bounded: a round can carry MORE THAN ONE tool
  // result (a table read plus a calculate plus a render), and a probe that only sees the
  // newest one cannot tell that the calculator ran. `user` above stays the newest, so
  // every existing probe reads what it always read.
  const users = list
    .filter((m) => m?.role === "user")
    .map((m) => contentOf(m).trim().slice(0, 300))
    .slice(-8);
  // The tool names the turn was offered: a probe that asserts "the table was read" needs
  // to see that read_table was on the table, not guess it from the wording.
  const toolNames = (tools || []).map((t) => String(t?.function?.name || ""));
  // CR-64 (#742): a tool result is a role "tool" message, inside the untrusted fence — it
  // is NOT one of `users` (the person's own words) and it does not start with the tool's
  // name. A probe that asserts "the table was really read" reads this list; without it,
  // probe-600-data-sheet saw no read_table result and failed a journey that had worked.
  const results = list
    .filter((m) => m?.role === "tool")
    .map((m) => contentOf(m).trim().slice(0, 600))
    .slice(-12);
  seen.push({ at: Date.now(), system, user: user.slice(0, 300), users, results, tools: toolNames });
  if (seen.length > 50) seen.splice(0, seen.length - 50);
}

// ── The probe's one control knob ─────────────────────────────────────────────
// POST /control {"inventUrl": "https://…" | null} makes every research brief this
// stand-in writes cite that URL as well — a fault injection, so a probe can prove its
// citation check actually bites. Nothing else reads it, and it defaults to empty, so a
// suite that never calls it sees exactly the behaviour it did before this existed.
const control = { inventUrl: "" };

// The picture maker (art.ts asks with modalities ["image", …]): a square picture, its colour from the
// words, always 200 x 200 whatever shape was asked — so a probe sees BeeZilla trim it to the shape
// (probe-see-how-it-works.mjs). What was asked is kept for GET /images.
const images = [];
function pictureFor(body) {
  const text = (body.messages || []).map(contentOf).join(" ");
  const refs = (body.messages || []).flatMap((m) => (Array.isArray(m?.content) ? m.content : [])).filter((p) => p && p.type === "image_url").length;
  images.push({ at: Date.now(), model: body.model || "", aspect: body.image_config?.aspect_ratio || "", refs, words: text.slice(0, 300) });
  if (images.length > 50) images.splice(0, images.length - 50);
  const h = createHash("sha1").update(text).digest();
  const png = new pngjs.PNG({ width: 200, height: 200 });
  for (let i = 0; i < 200 * 200; i++) {
    const x = i % 200, y = Math.floor(i / 200);
    const edge = x < 6 || y < 6 || x > 193 || y > 193;
    png.data[i * 4] = edge ? 255 : h[0];
    png.data[i * 4 + 1] = edge ? 193 : h[1];
    png.data[i * 4 + 2] = edge ? 7 : h[2];
    png.data[i * 4 + 3] = 255;
  }
  return "data:image/png;base64," + pngjs.PNG.sync.write(png).toString("base64");
}

const server = createServer((req, res) => {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "stand-in", object: "model" }] }));
    return;
  }
  if (req.method === "GET" && /\/images$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(images));
    return;
  }
  if (req.method === "GET" && /\/last$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(seen));
    return;
  }
  if (req.method === "POST" && /\/control$/.test(req.url || "")) {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(body || "{}"); } catch { parsed = {}; }
      if (typeof parsed.inventUrl === "string") control.inventUrl = parsed.inventUrl.trim().slice(0, 300);
      else if (parsed.inventUrl === null) control.inventUrl = "";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, inventUrl: control.inventUrl }));
    });
    return;
  }
  if (req.method !== "POST" || !(req.url || "").includes("chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body = {};
    try { body = JSON.parse(raw); } catch { body = {}; }
    if (Array.isArray(body.modalities) && body.modalities.includes("image")) {
      const url = pictureFor(body);
      console.log(`[stand-in] picture ${body.model || "?"} ${body.image_config?.aspect_ratio || "(no shape)"}`);
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "stand-in", object: "chat.completion", model: body.model || "stand-in",
          choices: [{ index: 0, message: { role: "assistant", content: "Here it is.", images: [{ type: "image_url", image_url: { url } }] }, finish_reason: "stop" }],
        }));
      }, DELAY);
      return;
    }
    if (body.messages) remember(body.messages, body.tools);
    const reply = replyTo(body.messages, body.tools, body.tool_choice);
    const text = reply.content || "";
    console.log(`[stand-in] ${body.stream ? "stream" : "buffered"} ${body.model || "?"} -> ${reply.toolCalls ? "tool:" + reply.toolCalls[0].name : text.slice(0, 70)}`);
    if (body.stream && !reply.toolCalls) return stream(res, text);
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "stand-in", object: "chat.completion", model: "stand-in",
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: text,
            ...(reply.toolCalls ? {
              tool_calls: reply.toolCalls.map((t, i) => ({
                id: `call_${Date.now()}_${i}`, type: "function",
                function: { name: t.name, arguments: JSON.stringify(t.args) },
              })),
            } : {}),
          },
          finish_reason: reply.toolCalls ? "tool_calls" : "stop",
        }],
        usage: { prompt_tokens: 10, completion_tokens: text.length, total_tokens: 10 + text.length },
      }));
    }, DELAY);
  });
});
function stream(res, text) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const send = (delta, finish = null) => res.write("data: " + JSON.stringify({
    id: "stand-in", object: "chat.completion.chunk", model: "stand-in",
    choices: [{ index: 0, delta, finish_reason: finish }],
  }) + "\n\n");
  setTimeout(async () => {
    send({ role: "assistant", content: "" });
    for (let i = 0; i < text.length; i += 16) {
      send({ content: text.slice(i, i + 16) });
      await new Promise((r) => setTimeout(r, 25));
    }
    send({}, "stop");
    res.write(String.fromCharCode(100,97,116,97,58,32) + "[" + "DONE]" + String.fromCharCode(10,10));
    res.end();
  }, DELAY);
}
server.listen(PORT, "127.0.0.1", () => {
  console.log("[stand-in] listening on http://127.0.0.1:" + PORT + "/v1 (" + DELAY + " ms delay)");
});
