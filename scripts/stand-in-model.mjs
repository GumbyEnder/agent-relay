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
const AFTER_TOOL = /^(ask_bzilla answered|ask_agent answered|make_agent made |tool_refused \()/;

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
const TABLE_RESULT = /^read_table result \(/;
const TABLE_REFUSED = /^read_table refused \(([a-z_]+)\):\s*([\s\S]*?)(?:\.\s+Say |$)/;
const isTableMessage = (m) =>
  m?.role === "user" && (TABLE_RESULT.test(contentOf(m).trim()) || TABLE_REFUSED.test(contentOf(m).trim()));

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

function replyTo(messages, tools, toolChoice) {
  const list = messages || [];
  const lastUser = [...list].reverse().find((m) => m?.role === "user");
  const ask = contentOf(lastUser).trim().slice(0, 300);
  const names = (tools || []).map((t) => String(t?.function?.name || ""));
  // A table result already landed this turn: answer from its cells, or repeat its refusal.
  const tableMsgs = [...list].reverse().filter(isTableMessage);
  if (tableMsgs.length) {
    const newest = contentOf(tableMsgs[0]).trim();
    const refusal = newest.match(TABLE_REFUSED);
    // Say WHY in the reader's own words (the code alone tells a person nothing), and never
    // a figure: a refused read is answered with the refusal.
    if (refusal) return { content: `I could not read that table. ${refusal[2].trim()}` };
    const question = [...list].reverse().find((m) => m?.role === "user" && !isTableMessage(m));
    const payload = tablePayload(newest);
    if (payload) return { content: answerFromTable(payload, contentOf(question)) };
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
  const afterTool = list.some((m) => m?.role === "user" && AFTER_TOOL.test(contentOf(m).trim()));
  if (afterTool) return { content: `Fake model reply: ${ask || "done"}` };
  // The nested completion inside a delegation is one party asking the other: answer it in words.
  if (/ asks you: /.test(ask)) return { content: `Fake model reply: ${ask.slice(0, 160)}` };
  if (names.includes("ask_bzilla") && /\bask\s+beezilla\b/i.test(ask)) {
    const question = ask.replace(/^.*?\bask\s+beezilla\b[\s,:—-]*/i, "").trim() || ask;
    return { toolCalls: [{ name: "ask_bzilla", args: { question } }] };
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
  // The tool names the turn was offered: a probe that asserts "the table was read" needs
  // to see that read_table was on the table, not guess it from the wording.
  const toolNames = (tools || []).map((t) => String(t?.function?.name || ""));
  seen.push({ at: Date.now(), system, user: user.slice(0, 300), tools: toolNames });
  if (seen.length > 50) seen.splice(0, seen.length - 50);
}

const server = createServer((req, res) => {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "stand-in", object: "model" }] }));
    return;
  }
  if (req.method === "GET" && /\/last$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(seen));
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
