/** Agent talk in sessions: storage, delegation, gates, chat loop and signed-in routes.
 * Hermetic PGlite and a local stand-in model.
 * Run: npx tsx scripts/test-agent-talk.ts (AGENT_TALK_SHOW=1 prints details).
 */
import http from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { H3 } from "h3";
import JSZip from "jszip";
import * as ag from "../src/lib/buzzy/agents";
import { buildExportBundle, deleteAccountData, DELETION_STATEMENTS } from "../src/lib/buzzy/portability";

// This test must never reach a real database: the in-memory one is what getSql() gives
// when no DATABASE_URL is set, and that is checked before anything else loads.
delete process.env.DATABASE_URL;
// These checks follow one agent at a time from the grey bunny, so the accounts here start with the
// bunny only. Code Monkey, the second starter every account gets by default, is checked in
// scripts/test-brain.ts (with both starters, as a real account has them).
process.env.BZ_STARTER_AGENTS = "bunny";

let pass = 0;
let fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
};
const truthy = (v: unknown, msg = "expected truthy") => { if (!v) throw new Error(msg); };
const eq = (a: unknown, b: unknown, msg = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const SHOW = Boolean(process.env.AGENT_TALK_SHOW);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Characters that must not survive cleaning, built without writing them in the source.
const NUL = String.fromCharCode(0);
const BEL = String.fromCharCode(7);
const HALF_EMOJI = String.fromCharCode(0xd83d);
const REPLACEMENT = String.fromCharCode(0xfffd);

// ── A stand-in model: records every request, and answers by rule ────────────
interface Msg {
  role?: string;
  content?: string;
  /** Set on a `tool` message: the call it answers (CR-64, llm.ts toolResultMessage). */
  tool_call_id?: string;
  /** Set on the assistant message that made calls (CR-64, llm.ts assistantToolCallsMessage). */
  tool_calls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }>;
}
interface Call {
  /** Every system message, joined. */
  system: string;
  /**
   * The last thing the model was handed as a turn: the person's message, or — after a tool
   * call — the result that answered it (CR-64 sends results as role 'tool' messages, so the
   * person's own words are no longer the last word the model reads).
   */
  user: string;
  messages: Msg[];
  /** The names of the tools the request carried. */
  tools: string[];
  stream: boolean;
  maxTokens: number | null;
  model: string;
}
interface Reply {
  content?: string;
  model?: string;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
  /** An HTTP error instead of an answer. */
  status?: number;
  delayMs?: number;
}
interface Rule { when: (c: Call) => boolean; reply: Reply }

const DEFAULT_ANSWER = "Happy to help with that.";
const calls: Call[] = [];
let rules: Rule[] = [];
const say = (content: string, delayMs = 0): Reply => ({ content, delayMs });
const tool = (name: string, args: Record<string, unknown>): Reply => ({ toolCalls: [{ name, args }] });
/** The nested completion of a delegation: one party asks the other. */
const nested = (c: Call) => c.user.includes(" asks you: ");
const nestedBy = (who: string) => (c: Call) => c.user.startsWith(who) && nested(c);
/**
 * The completion that follows a tool call: the call's result is in what the model was handed.
 * CR-64 sends it as the role 'tool' message that answers the call; a provider that refuses the
 * tool role gets the same text folded into the person's message (llm.ts foldToolRoles). Either
 * way the tool's words are what the model reads next, so the prefix is matched in both shapes
 * (and inside a fence, which carries its own header before the tool's sentence).
 */
const resultIn = (prefix: string) => (m: Msg) =>
  (m.role === "user" || m.role === "tool") && String(m.content ?? "").includes(prefix);
const followUp = (prefix: string) => (c: Call) => c.messages.some(resultIn(prefix));
/** Every result message of a request, in the shape CR-64 sends: one role 'tool' per call. */
const toolResults = (c: Call) => c.messages.filter((m) => m.role === "tool");
/** The role 'tool' message whose text carries `prefix` (the one result a test is looking at). */
const resultText = (c: Call, prefix: string) => String(toolResults(c).find(resultIn(prefix))?.content ?? "");
const offers = (name: string) => (c: Call) => c.tools.includes(name);

const model = http.createServer((req, res) => {
  if (req.url === "/v1/models") {
    res.writeHead(200, { "content-type": "application/json" });
    // The turn's own side call (extraction) has a price too, too small to show in cents:
    // a turn with any unpriced call is unpriced as a whole.
    res.end(JSON.stringify({ data: ["stand-in-model", "nested-metered"].map((id) => ({
      id, pricing: { prompt: "0.001", completion: "0.002" },
    })).concat({ id: "google/gemini-3.1-flash-lite", pricing: { prompt: "0.0000001", completion: "0.0000001" } }) }));
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    let parsed: { model?: string; stream?: boolean; max_tokens?: number; messages?: Msg[]; tools?: Array<{ function?: { name?: string } }> } = {};
    try { parsed = JSON.parse(body || "{}"); } catch { /* not JSON */ }
    const messages: Msg[] = Array.isArray(parsed.messages) ? parsed.messages : [];
    // The last turn word the model was handed: the person's message, or the tool result that
    // answered a call (CR-64: role 'tool'). A result is not the person speaking, and a rule that
    // keys on the person's own words must not see it — the same reason the pre-CR-64 shape folded
    // results into person-role messages.
    const handed = messages.filter((m) => m.role === "user" || m.role === "tool");
    const call: Call = {
      system: messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n"),
      user: String(handed[handed.length - 1]?.content ?? ""),
      messages,
      tools: (parsed.tools ?? []).map((t) => String(t.function?.name ?? "")),
      stream: parsed.stream === true,
      maxTokens: typeof parsed.max_tokens === "number" ? parsed.max_tokens : null,
      model: String(parsed.model ?? ""),
    };
    calls.push(call);
    const reply: Reply = rules.find((r) => r.when(call))?.reply ?? { content: DEFAULT_ANSWER };
    if (reply.delayMs) await sleep(reply.delayMs);
    if (reply.status && reply.status >= 400) {
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "stand-in refused" } }));
      return;
    }
    if (call.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const word of String(reply.content ?? DEFAULT_ANSWER).split(" ")) {
        res.write(`data: ${JSON.stringify({ model: "stand-in", choices: [{ index: 0, delta: { content: word + " " } }] })}\n\n`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model: reply.model || parsed.model || "stand-in",
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          content: reply.content ?? "",
          ...(reply.toolCalls ? {
            tool_calls: reply.toolCalls.map((t, i) => ({ id: `call_${i}`, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) } })),
          } : {}),
        },
        finish_reason: reply.toolCalls ? "tool_calls" : "stop",
      }],
      ...(reply.usage === null ? {} : { usage: reply.usage ?? { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
    }));
  });
});

(async () => {
  await new Promise<void>((resolve, reject) => {
    const listen = () => model.listen(40000 + Math.floor(Math.random() * 20001), "127.0.0.1", resolve);
    model.on("error", (err: NodeJS.ErrnoException) => err.code === "EADDRINUSE" ? listen() : reject(err));
    listen();
  });
  process.env.BZ_CHAT_BASE_URL = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  process.env.BZ_CHAT_KEY = "stand-in-key";
  process.env.BZ_CHAT_MODEL = "stand-in-model";

  // Loaded only now: the model client reads its address from the environment as it is first loaded.
  const { getSql, getPglite } = await import("../src/lib/db");
  const sql = await getSql();
  const server = await import("../src/lib/buzzy/server");
  const hv = await import("../src/lib/buzzy/agentTalk");
  // The agents ask each other only through BeeZilla (AGENT_TALK). What a direct ask does is still checked,
  // with the switch at its other value. (Set here, so these checks hold whichever way it is shipped.)
  hv.AGENT_TALK.onlyThroughBeezilla = true;
  const directly = (fn: () => Promise<void> | void) => async () => {
    hv.AGENT_TALK.onlyThroughBeezilla = false;
    try { await fn(); } finally { hv.AGENT_TALK.onlyThroughBeezilla = true; }
  };
  const reg = await import("../src/lib/buzzy/toolRegistry");

  const route = (user: string, method: string, rest: string, body?: unknown) => ag.agentsRoute(sql, user, method, rest, body);
  const count = async (table: string, user: string) =>
    Number(((await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`, [user]))[0] as { n: number }).n);
  const session = async (id: string, user: string, agentId: string | null = null) => {
    await sql.query("INSERT INTO buzzy_sessions (id, user_id, agent_id) VALUES ($1, $2, $3)", [id, user, agentId]);
  };
  /** Every stored line of the person's exchanges, in order. */
  const lines = async (user: string) =>
    sql.query<{ id: number; thread: string; kind: string; from_id: string; to_id: string; from_name: string; to_name: string; body: string; session_id: string | null; created_at: Date }>(
      "SELECT * FROM buzzy_hive_messages WHERE user_id = $1 ORDER BY id ASC", [user]);
  /**
   * The person's agents, each with a job set directly. The first is the starter bunny.
   */
  const team = async (user: string, jobs: string[]): Promise<ag.Agent[]> => {
    const out: ag.Agent[] = [];
    const have = (await route(user, "GET", "")).body.agents as ag.Agent[];
    for (let i = 0; i < jobs.length; i++) {
      const made = have[i] ?? ((await route(user, "POST", "", {})).body.agent as ag.Agent);
      const got = jobs[i] ? ((await route(user, "PATCH", made.id, { role: jobs[i] })).body.agent as ag.Agent) : made;
      out.push(got);
    }
    return out;
  };
  const turn = async (
    user: string,
    sessionId: string,
    message: string,
    extra: Partial<Parameters<typeof server.chatLoop>[0]> = {},
  ) => {
    calls.length = 0;
    return server.chatLoop({ userId: user, jobId: null, sessionId, message, mode: "chat", agent: await ag.agentForSession(sql, user, sessionId), ...extra });
  };
  /** The system prompt of the main completion of a turn (the longest one, as the other tests take it). */
  const mainCall = () => calls.filter((c) => !nested(c) && /You are /.test(c.system)).sort((a, b) => b.system.length - a.system.length)[0]!;
  // One mode, one persona: main replaced personaForMode("chat") with ONE_PERSONA (oneMode.ts),
  // so the words BeeZilla speaks are read from there.
  const { ONE_PERSONA: chat } = await import("../src/lib/buzzy/oneMode");

  // ── The table ─────────────────────────────────────────────────────────────

  console.log("\nThe table\n");

  await ok("the migration made buzzy_hive_messages with its columns, its index, and a kind that is ask, answer or note", async () => {
    const cols = await sql.query<{ column_name: string; is_nullable: string }>(
      "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'buzzy_hive_messages' ORDER BY ordinal_position");
    eq(cols.map((c) => c.column_name), ["id", "user_id", "thread", "kind", "from_id", "to_id", "from_name", "to_name", "body", "session_id", "created_at"]);
    eq(cols.filter((c) => c.is_nullable === "YES").map((c) => c.column_name), ["session_id"], "only the conversation is optional");
    const idx = await sql.query<{ indexdef: string }>("SELECT indexdef FROM pg_indexes WHERE tablename = 'buzzy_hive_messages' AND indexname = 'buzzy_hive_messages_user_idx'");
    truthy(/\(user_id, id\)/.test(idx[0]?.indexdef ?? ""), "an index on (user_id, id)");
    let refused = false;
    try {
      await sql.query("INSERT INTO buzzy_hive_messages (user_id, thread, kind, from_id, to_id, from_name, to_name, body) VALUES ('hx', 't', 'shout', 'a', 'b', 'A', 'B', 'x')");
    } catch { refused = true; }
    truthy(refused, "a kind other than ask, answer or note is refused by the table");
    eq([hv.TALK_BODY_MAX, hv.TALK_QUESTION_MAX, hv.TALK_MAX_PER_TURN, hv.TALK_MAX_TOKENS, hv.TALK_DEADLINE_MS], [4000, 1500, 2, 800, 40000]);
  });

  await ok("the Hive reads the newest lines of every conversation, oldest first, and only the person's own", async () => {
    const X = { id: "ag_x", name: "Xzilla" };
    for (let i = 0; i < 105; i++) await hv.keepExchange(sql, "hive_a", { from: X, to: hv.BEEZILLA, question: `q${i}`, answer: `a${i}`, sessionId: `sess_${i % 3}` });
    await hv.keepExchange(sql, "hive_b", { from: X, to: hv.BEEZILLA, question: "theirs", answer: "theirs", sessionId: "sess_0" });
    const open = await hv.listHive(sql, "hive_a");
    eq([open.length, open[0]!.body, open.at(-1)!.body], [hv.HIVE_LIST_DEFAULT, "q55", "a104"]);
    eq((await hv.listHive(sql, "hive_a", { limit: "9999" })).length, hv.HIVE_LIST_MAX);
    eq((await hv.listHive(sql, "hive_a", { limit: "-1", after: "nonsense" })).length, hv.HIVE_LIST_DEFAULT, "bad numbers are ignored");
    const next = await hv.listHive(sql, "hive_a", { after: String(open.at(-3)!.id) });
    eq(next.map((m) => [m.kind, m.body, m.thread === next[0]!.thread]), [["ask", "q104", true], ["answer", "a104", true]]);
    eq((await hv.listHive(sql, "hive_b")).map((m) => m.body), ["theirs", "theirs"]);
  });

  const A = { id: "ag_bunny", name: "Bunnyzilla", mark: "🐰" };
  await ok("an exchange is kept as two atomic rows with one time and thread", async () => {
    const ex = await hv.keepExchange(sql, "store", { from: A, to: hv.BEEZILLA, question: "When?", answer: "Friday.", sessionId: "sess_store" });
    truthy(ex && /^\d{4}-.*Z$/.test(ex.at), JSON.stringify(ex));
    eq(ex && [ex.from, ex.to, ex.question, ex.answer], [A, hv.BEEZILLA, "When?", "Friday."]);
    const rows = await lines("store");
    eq(rows.map(r => [r.kind, r.from_id, r.to_id, r.session_id, r.thread]), [["ask", A.id, "bzilla", "sess_store", ex!.thread], ["answer", "bzilla", A.id, "sess_store", ex!.thread]]);
    eq(rows.map(r => new Date(r.created_at).toISOString()), [ex!.at, ex!.at]);
  });
  await ok("missing or invalid sessions and empty questions or answers keep nothing", async () => {
    for (const [sessionId, question, answer] of [[null,"q","a"], ["../bad","q","a"], ["sess_store"," ","a"], ["sess_store","q"," "]] as const)
      eq(await hv.keepExchange(sql, "invalid", { from: A, to: hv.BEEZILLA, sessionId, question, answer }), null);
    eq(await count("buzzy_hive_messages", "invalid"), 0);
  });
  await ok("talks are paired by thread, ordered and scoped to the conversation and person", async () => {
    await hv.keepExchange(sql, "store", { from: hv.BEEZILLA, to: A, question: "Second?", answer: "Yes.", sessionId: "sess_store" });
    await hv.keepExchange(sql, "store", { from: A, to: hv.BEEZILLA, question: "Other session", answer: "Yes", sessionId: "sess_other" });
    await hv.keepExchange(sql, "other", { from: A, to: hv.BEEZILLA, question: "Private", answer: "Yes", sessionId: "sess_store" });
    await sql.query("INSERT INTO buzzy_hive_messages (user_id, thread, kind, from_id, to_id, from_name, to_name, body, session_id) VALUES ('store','note','note','a','a','A','A','note','sess_store'), ('store','orphan','ask','a','b','A','B','orphan','sess_orphan')");
    eq((await hv.talksIn(sql, "store", "sess_store")).map(t => t.question), ["When?", "Second?"]);
    eq((await hv.talksIn(sql, "other", "sess_store")).map(t => t.question), ["Private"]);
    eq((await hv.talksIn(sql, "store", "sess_other")).map(t => t.question), ["Other session"]);
  });
  await ok("exchanges attach to the next reply, or the last unanswered user message, without mutation", async () => {
    const [one,two] = await hv.talksIn(sql, "store", "sess_store");
    const t1 = {...one!, at: "2026-01-01T00:00:01.000Z"};
    const t2 = {...two!, at: "2026-01-01T00:00:02.000Z"};
    const messages = [{role:"user", createdAt:"2026-01-01T00:00:00Z"}, {role:"assistant", createdAt:"2026-01-01T00:00:03Z"}];
    const before = JSON.stringify(messages); const attached = hv.attachTalks(messages, [t1,t2]);
    eq(attached[1]!.talks, [t1,t2]); eq(JSON.stringify(messages), before); truthy(attached[0] !== messages[0]);
    eq(hv.attachTalks(messages.slice(0,1), [t1])[0]!.talks, [t1]);
    eq(hv.attachTalks(messages, [{...t1, at:"2026-01-01T00:00:04Z"}])[1]!.talks, undefined);
  });
  await ok("an exchange stays with its own turn: a turn whose reply never came keeps it, and a later turn's reply does not take it", async () => {
    const [one] = await hv.talksIn(sql, "store", "sess_store");
    const failedTurn = {...one!, at: "2026-01-01T00:00:02.000Z"};
    // Turn 1 asked (t=1), its bots talked (t=2) and its reply never came; turn 2 asked (t=5) and was answered (t=7).
    const messages = [
      {role:"user", createdAt:"2026-01-01T00:00:01Z"},
      {role:"user", createdAt:"2026-01-01T00:00:05Z"},
      {role:"assistant", createdAt:"2026-01-01T00:00:07Z"},
    ];
    const got = hv.attachTalks(messages, [failedTurn]);
    eq(got.map(m => (m.talks ?? []).length), [1, 0, 0], "it stays with the person's message of its own turn");
    // The same millisecond, as JavaScript dates round them: the earlier turn's reply, this turn's message
    // and its exchange all at t=10; this turn's reply at t=11. The exchange goes with this turn's reply.
    const tie = {...one!, at: "2026-01-01T00:00:10.000Z"};
    const tied = hv.attachTalks([
      {role:"user", createdAt:"2026-01-01T00:00:09Z"},
      {role:"assistant", createdAt:"2026-01-01T00:00:10Z"},
      {role:"user", createdAt:"2026-01-01T00:00:10Z"},
      {role:"assistant", createdAt:"2026-01-01T00:00:11Z"},
    ], [tie]);
    eq(tied.map(m => (m.talks ?? []).length), [0, 0, 0, 1], "never an earlier turn's reply");
    // An exchange from before the first message read is left out.
    eq(hv.attachTalks(messages, [{...one!, at: "2025-12-31T23:59:59Z"}]).some(m => m.talks), false);
  });
  await ok("a conversation reads its exchanges from its start, as the transcript reads its messages", async () => {
    for (let i = 0; i < hv.TALK_READ_MAX + 3; i++) {
      await hv.keepExchange(sql, "long", { from: A, to: hv.BEEZILLA, question: `Q${i}`, answer: `A${i}`, sessionId: "sess_long" });
    }
    const got = await hv.talksIn(sql, "long", "sess_long");
    eq(got.length, hv.TALK_READ_MAX);
    eq([got[0]!.question, got[got.length - 1]!.question], ["Q0", `Q${hv.TALK_READ_MAX - 1}`]);
  });
  await ok("talkers keep first-speaking order and newest names; faces put the owner first", async () => {
    await hv.keepExchange(sql, "store", {from:{...A,name:"Hopper"}, to:hv.BEEZILLA, question:"Again?", answer:"Yes", sessionId:"sess_store"});
    const map = await hv.talkersIn(sql, "store", ["sess_store", "sess_empty"]);
    eq(map.get("sess_store"), [{id:A.id,name:"Hopper"},{id:"bzilla",name:"BeeZilla"}]);
    eq(map.has("sess_empty"), false); eq((await hv.talkersIn(sql,"other",["sess_other"])).size,0);
    eq(hv.facesFor(hv.BEEZILLA,map.get("sess_store")), [{id:"bzilla",name:"BeeZilla"},{id:A.id,name:"Hopper"}]);
    eq(hv.facesFor(A,[A]), undefined);
  });

  await ok("a session with only an unanswered ask has no talkers", async () => {
    eq((await hv.talkersIn(sql, "store", ["sess_orphan"])).has("sess_orphan"), false);
  });

  // ── Lockdown ──────────────────────────────────────────────────────────────
  // Decided 2026-12-23: in Lockdown nothing goes to the Hive (docs/decisions/the-hive-window-is-back.md).

  console.log("\nLockdown\n");

  const mode = (user: string, m: string) => sql.query(
    "INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode", [user, m]);
  await ok("in Lockdown no turn is offered the asking tools, and outside it nothing changed", () => {
    const ready = [{ id: "ag_1", name: "Bunnyzilla", role: "calendars" }] as unknown as ag.ReadyAgent[];
    const frog = { id: "ag_2", name: "Frogzilla", role: "recipes" };
    for (const agent of [null, frog]) {
      const said = { agent, ready, message: "Ask Bunnyzilla about my calendar" };
      eq(hv.talkOffer({ ...said, lockdown: true }), { askBzilla: false, askAgent: false });
      eq(hv.talkOffer({ ...said, lockdown: false }), { askBzilla: Boolean(agent), askAgent: !agent });
    }
  });
  await ok("in Lockdown no bot asks another, no model is called, and nothing is kept; Advocate and Open ask as before", directly(async () => {
    const [bunny, bull] = await team("lock", ["calendars", "trips"]);
    const asks = () => [
      () => hv.askBzilla(sql, "lock", { agent: bunny!, question: "Free on Friday?", sessionId: "sess_lock" }),
      () => hv.askAgent(sql, "lock", { agentRef: bunny!.name, question: "Free on Friday?", sessionId: "sess_lock" }),
      () => hv.askAgent(sql, "lock", { agentRef: bunny!.name, asker: bull!, question: "Free on Friday?", sessionId: "sess_lock" }),
    ];
    await mode("lock", "lockdown");
    calls.length = 0;
    const heard: string[] = [];
    for (const ask of asks()) {
      const r = await ask();
      truthy(!r.ok && r.code === "lockdown" && /Lockdown is on/.test(r.message) && /Nobody has been asked/.test(r.message), JSON.stringify(r));
    }
    await hv.askBzilla(sql, "lock", { agent: bunny!, question: "Free?", sessionId: "sess_lock", onTalk: (e) => heard.push(e.state) });
    eq([calls.length, heard.length, await count("buzzy_hive_messages", "lock")], [0, 0, 0]);
    eq(await hv.keepExchange(sql, "lock", { from: A, to: hv.BEEZILLA, question: "q", answer: "a", sessionId: "sess_lock" }), null, "the store itself refuses");
    eq(await count("buzzy_hive_messages", "lock"), 0);
    for (const m of ["advocate", "open"]) {
      await mode("lock", m);
      const before = await count("buzzy_hive_messages", "lock");
      for (const ask of asks()) { const r = await ask(); truthy(r.ok && r.talk, `${m}: ${JSON.stringify(r)}`); }
      eq(await count("buzzy_hive_messages", "lock"), before + 6);
    }
  }));
  await ok("Lockdown switched on while a bot is answering: the answer is dropped and nothing is kept", async () => {
    const [bunny] = await team("lock2", ["calendars"]);
    const states: string[] = [];
    let switched: Promise<unknown> = Promise.resolve();
    const r = await hv.askBzilla(sql, "lock2", { agent: bunny!, question: "Free on Friday?", sessionId: "sess_lock2",
      onTalk: (e) => { states.push(e.state); if (e.state === "asking") switched = mode("lock2", "lockdown"); } });
    await switched;
    truthy(!r.ok && r.code === "lockdown", JSON.stringify(r));
    eq([states, await count("buzzy_hive_messages", "lock2")], [["asking", "failed"], 0]);
  });
  await ok("a mode that cannot be read counts as Lockdown", async () => {
    const deaf = (async () => { throw new Error("no answer"); }) as unknown as typeof sql;
    eq(await hv.hiveLocked(deaf, "lock"), true);
    eq([await hv.hiveLocked(sql, "never-chose"), await hv.hiveLocked(sql, "lock2")], [false, true]);
  });

  // ── Who may be asked ──────────────────────────────────────────────────────

  console.log("\nWho may be asked\n");

  // Bunnyzilla (calendars), Bullzilla (trips), Frogzilla (recipes), Blue Frogzilla (hotels), Bunnyzilla 2 (budget),
  // and Red Beezilla, which has no job.
  let crew: ag.Agent[] = [];
  const resolve = async (ref: string) => {
    calls.length = 0;
    return hv.askAgent(sql, "hr", { agentRef: ref, question: "What is on your list?" });
  };
  await ok("set up: five agents with a job, and one without", async () => {
    crew = await team("hr", ["calendars", "trips", "recipes"]);
    crew.push(((await route("hr", "POST", "", { creature: "frog", look: "blue" })).body.agent as ag.Agent));
    crew.push(((await route("hr", "POST", "", { creature: "bunny" })).body.agent as ag.Agent));
    crew.push(((await route("hr", "POST", "", { creature: "bee", look: "red" })).body.agent as ag.Agent));
    await route("hr", "PATCH", crew[3]!.id, { role: "hotels" });
    await route("hr", "PATCH", crew[4]!.id, { role: "budget" });
    eq(crew.map((a) => a.name), ["Bunnyzilla", "Bullzilla", "Frogzilla", "Blue Frogzilla", "Bunnyzilla 2", "Red Beezilla"]);
    eq((await ag.readyAgents(sql, "hr")).map((a) => a.name), ["Bunnyzilla", "Bullzilla", "Frogzilla", "Blue Frogzilla", "Bunnyzilla 2"], "Red Beezilla has no job");
  });
  await ok("an exact name finds it, whatever the case; an exact name beats a longer one that starts the same", async () => {
    for (const ref of ["Bullzilla", "bullzilla", "  BULLZILLA  "]) {
      const r = await resolve(ref);
      truthy(r.ok && r.agentName === "Bullzilla", `${ref}: ${JSON.stringify(r)}`);
    }
    const bunny = await resolve("bunnyzilla");
    truthy(bunny.ok && bunny.agentName === "Bunnyzilla", "Bunnyzilla, not Bunnyzilla 2 (its name is exactly that)");
    const two = await resolve("Bunnyzilla 2");
    truthy(two.ok && two.agentName === "Bunnyzilla 2");
    truthy(calls.some(nested), "and it was asked");
  });
  await ok("the start of a name finds it when only one starts that way; a part of a name when only one holds it", async () => {
    const bull = await resolve("bul");
    truthy(bull.ok && bull.agentName === "Bullzilla", JSON.stringify(bull));
    const blue = await resolve("Blue");
    truthy(blue.ok && blue.agentName === "Blue Frogzilla", "starts with Blue");
    const frog = await resolve("frog");
    truthy(frog.ok && frog.agentName === "Frogzilla", "Frogzilla starts with it; Blue Frogzilla only contains it, and the start comes first");
    const part = await resolve("ue Frog");
    truthy(part.ok && part.agentName === "Blue Frogzilla", "contained in only one name");
    const roll = await resolve("ullzi");
    truthy(roll.ok && roll.agentName === "Bullzilla", "a part of one name");
  });
  await ok("two that fit are refused in words that name them with what each helps with, and nobody is asked or logged", async () => {
    const before = await count("buzzy_hive_messages", "hr");
    for (const ref of ["Bunny", "rogzil"]) {
      const r = await resolve(ref);
      truthy(!r.ok && r.code === "ambiguous", `${ref}: ${JSON.stringify(r)}`);
      if (!r.ok) {
        truthy(/More than one/.test(r.message) && /full name/.test(r.message), r.message);
        truthy(/Nobody has been asked/.test(r.message), "it says so, so the model does not claim otherwise");
      }
    }
    const bunny = await resolve("Bunny");
    if (!bunny.ok) truthy(bunny.message.includes("Bunnyzilla (helps with calendars)") && bunny.message.includes("Bunnyzilla 2 (helps with budget)"), bunny.message);
    const frogs = await resolve("rogzil");
    if (!frogs.ok) truthy(frogs.message.includes("Frogzilla (helps with recipes)") && frogs.message.includes("Blue Frogzilla (helps with hotels)"), frogs.message);
    eq(calls.filter(nested).length, 0, "no model call");
    eq(await count("buzzy_hive_messages", "hr"), before, "nothing kept");
  });
  await ok("two agents with one name are told apart by what they help with", async () => {
    const [x, y] = await team("hr2", ["calendars", "trips"]);
    await route("hr2", "PATCH", y!.id, { name: x!.name });
    calls.length = 0;
    const r = await hv.askAgent(sql, "hr2", { agentRef: x!.name, question: "Hello?" });
    truthy(!r.ok && r.code === "ambiguous" && r.message.includes(`${x!.name} (helps with calendars), ${x!.name} (helps with trips)`), JSON.stringify(r));
    eq(calls.length, 0);
  });
  await ok("no one by that name: the refusal lists the agents that have a job, and never the one that has none", async () => {
    const before = await count("buzzy_hive_messages", "hr");
    const r = await resolve("Zorp");
    truthy(!r.ok && r.code === "not_found", JSON.stringify(r));
    if (!r.ok) {
      truthy(r.message.includes("Bunnyzilla, Bullzilla, Frogzilla, Blue Frogzilla, Bunnyzilla 2"), r.message);
      truthy(!r.message.includes("Red Beezilla"), "an agent with no job is not listed");
      truthy(/Nobody has been asked/.test(r.message), r.message);
    }
    const blank = await resolve("   ");
    truthy(!blank.ok && blank.code === "not_found" && /Say which agent/.test(blank.message), JSON.stringify(blank));
    eq(calls.filter(nested).length, 0);
    eq(await count("buzzy_hive_messages", "hr"), before, "nothing kept");
  });
  await ok("an agent with no job is not found, by its exact name or any part of it", async () => {
    for (const ref of ["Red Beezilla", "red", "beezilla"]) {
      const r = await resolve(ref);
      truthy(!r.ok, `${ref} should not be found: ${JSON.stringify(r)}`);
    }
    await route("hr", "PATCH", crew[5]!.id, { role: "music" });
    const found = await resolve("Red Beezilla");
    truthy(found.ok && found.agentName === "Red Beezilla", "once it has a job it can be asked");
    await route("hr", "PATCH", crew[5]!.id, { role: "" });
    truthy(!(await resolve("Red Beezilla")).ok, "and not once it has none again");
  });
  await ok("a person with no agent that has a job is told there is no one to ask; a blank or missing question is refused", async () => {
    await route("hnone", "GET", ""); // the starter bunny, with no job
    const r = await hv.askAgent(sql, "hnone", { agentRef: "Bunnyzilla", question: "Hello?" });
    truthy(!r.ok && r.code === "no_agents" && /no agents with a job/.test(r.message), JSON.stringify(r));
    const none = await hv.askAgent(sql, "hr", { agentRef: "Bullzilla", question: `  ${BEL} ` });
    truthy(!none.ok && none.code === "no_question", JSON.stringify(none));
    const noBz = await hv.askBzilla(sql, "hr", { agent: crew[0]!, question: "" });
    truthy(!noBz.ok && noBz.code === "no_question", JSON.stringify(noBz));
  });
  await ok("someone else's agent is not there to be asked, even by its exact name", async () => {
    const [mine] = await team("hz1", ["calendars"]);
    await route("hz1", "PATCH", mine!.id, { name: "Zephyr" });
    const [theirs] = await team("hz2", ["trips"]);
    const r = await hv.askAgent(sql, "hz2", { agentRef: "Zephyr", question: "Hello?" });
    truthy(!r.ok && r.code === "not_found" && r.message.includes(`The agents that have a job are: ${theirs!.name}.`) && !r.message.includes("calendars"), JSON.stringify(r));
    const own = await hv.askAgent(sql, "hz1", { agentRef: "zephyr", question: "Hello?" });
    truthy(own.ok && own.agentName === "Zephyr");
  });

  // ── The two delegations ───────────────────────────────────────────────────

  console.log("\nThe two delegations, against a stand-in model\n");

  const BZ_ANSWER = "Friday is free this week, and Bunnyzilla has nothing booked then.";
  const AGENT_ANSWER = "Two things are on the list this week: call the plumber and send the invoice.";
  let dTeam: ag.Agent[] = [];
  let bzPrompt = "";
  let agentPrompt = "";

  await ok("an agent asks BeeZilla: she answers, and the two lines are written (agent to BeeZilla, then BeeZilla to the agent, one thread)", async () => {
    dTeam = await team("hd", ["calendars", "trips", "recipes"]);
    await session("sess_d1", "hd", dTeam[0]!.id);
    rules = [{ when: nestedBy("Bunnyzilla"), reply: say(BZ_ANSWER, 150) }];
    calls.length = 0;
    const r = await hv.askBzilla(sql, "hd", { agent: dTeam[0]!, question: "Which day this week is free?", sessionId: "sess_d1" });
    truthy(r.ok && r.text === BZ_ANSWER, JSON.stringify(r));
    const rows = await lines("hd");
    eq(rows.map((x) => [x.kind, x.from_id, x.to_id, x.from_name, x.to_name, x.body]), [
      ["ask", dTeam[0]!.id, "bzilla", "Bunnyzilla", "BeeZilla", "Which day this week is free?"],
      ["answer", "bzilla", dTeam[0]!.id, "BeeZilla", "Bunnyzilla", BZ_ANSWER],
    ]);
    eq(rows[0]!.thread, rows[1]!.thread, "one thread");
    truthy(/^th_[a-z0-9]{12}$/.test(rows[0]!.thread), rows[0]!.thread);
    eq([rows[0]!.session_id, rows[1]!.session_id], ["sess_d1", "sess_d1"], "both kept the conversation");
    truthy(rows[1]!.id === rows[0]!.id + 1, "written together, one after the other");
    eq(new Date(rows[1]!.created_at).getTime(), new Date(rows[0]!.created_at).getTime(), "both use the database time");
  });
  await ok("the nested call to BeeZilla: her own persona and the agents (names, jobs), the question as the agent's, no tools, a few hundred tokens", async () => {
    const c = calls.filter(nested);
    eq(c.length, 1, "exactly one model call for the delegation");
    const n = c[0]!;
    bzPrompt = n.system;
    truthy(n.system.startsWith("You are BeeZilla."), n.system.slice(0, 60));
    eq(n.system.slice(0, chat.length), chat, "her conversational persona, word for word");
    truthy(n.system.includes("THE PERSON'S ZILLA AGENTS") && n.system.includes("- Bunnyzilla: helps with calendars") && n.system.includes("- Bullzilla: helps with trips"), "she is told who the agents are");
    truthy(/can't do that yet/.test(n.system) && !/ask_agent/.test(n.system), "and that she cannot hand work on: she has no tools here");
    eq(n.user, "Bunnyzilla (who helps with calendars) asks you: Which day this week is free? Answer it as the person's executive assistant, in a few sentences, only from what you know about their agents and this conversation; never claim you did something you did not.");
    eq(n.tools, [], "no tools, so there is no recursion");
    truthy(n.maxTokens !== null && n.maxTokens >= 400 && n.maxTokens <= 1000, `max_tokens ${n.maxTokens}`);
    eq(n.messages.map((m) => m.role), ["system", "user"], "a system prompt and one message");
  });
  await ok("BeeZilla's own prompt names the colonies too, with the person's words quoted as theirs", async () => {
    await route("hd", "POST", "colonies", { name: "Travel and time", purpose: "Plans \"my\" year", agents: [dTeam[1]!.id, dTeam[0]!.id] });
    rules = [{ when: nested, reply: say(BZ_ANSWER) }];
    calls.length = 0;
    const r = await hv.askBzilla(sql, "hd", { agent: dTeam[2]!, question: "Who looks after my hotels?" });
    truthy(r.ok);
    const n = calls.find(nested)!;
    truthy(n.system.includes("Some are grouped into colonies") && n.system.includes("- Colony \"Travel and time\" (purpose: \"Plans 'my' year\"): Bullzilla (helps with trips), Bunnyzilla (helps with calendars)"), n.system.slice(-700));
    truthy(n.system.includes("- Frogzilla: helps with recipes"), "the one on its own");
  });
  await ok("BeeZilla asks an agent: it answers, and the two lines are written (BeeZilla to the agent, then the agent to BeeZilla)", async () => {
    await session("sess_d2", "hd");
    rules = [{ when: nestedBy("BeeZilla"), reply: say(AGENT_ANSWER, 150) }];
    calls.length = 0;
    const r = await hv.askAgent(sql, "hd", { agentRef: "bunny", question: "What is on your list this week?", sessionId: "sess_d2" });
    truthy(r.ok && r.text === AGENT_ANSWER && r.agentName === "Bunnyzilla", JSON.stringify(r));
    const rows = (await lines("hd")).slice(-2);
    eq(rows.map((x) => [x.kind, x.from_id, x.to_id, x.from_name, x.to_name, x.body]), [
      ["ask", "bzilla", dTeam[0]!.id, "BeeZilla", "Bunnyzilla", "What is on your list this week?"],
      ["answer", dTeam[0]!.id, "bzilla", "Bunnyzilla", "BeeZilla", AGENT_ANSWER],
    ]);
    eq(rows[0]!.thread, rows[1]!.thread, "one thread");
    eq(rows[0]!.session_id, "sess_d2");
  });
  await ok("the nested call to an agent: its own persona and job (as in its own conversations), no tools, the question as BeeZilla's", async () => {
    const n = calls.filter(nested)[0]!;
    agentPrompt = n.system;
    eq(calls.filter(nested).length, 1);
    truthy(n.system.startsWith("You are Bunnyzilla, one of the person's Zilla agents (a dedicated helper from the BeeZilla family)."), n.system.slice(0, 120));
    truthy(!/You are BeeZilla/.test(n.system), "it does not speak as BeeZilla");
    truthy(n.system.includes("YOUR JOB AS Bunnyzilla") && n.system.includes("Your job: calendars."), "its job");
    eq(n.system, ag.personaFor(dTeam[0]!, chat) + ag.agentIdentityBlock({ id: dTeam[0]!.id, name: "Bunnyzilla", role: "calendars", instructions: "", face: dTeam[0]!.face }), "exactly the prompt it speaks with: personaFor + agentIdentityBlock");
    truthy(!/ask_bzilla|THE PERSON'S ZILLA AGENTS/.test(n.system), "no mention of a tool it does not have, and no roster");
    eq(n.user, "BeeZilla (the person's executive assistant) asks you: What is on your list this week? Answer in a few sentences, as the agent you are, only from what you know about your job; never claim you did something you did not.");
    eq(n.tools, []);
    truthy(n.maxTokens !== null && n.maxTokens >= 400 && n.maxTokens <= 1000, `max_tokens ${n.maxTokens}`);
    if (SHOW) {
      console.log("\n  --- the nested call to BeeZilla (trimmed) ---\n  system: " + bzPrompt.slice(0, 160).replace(/\n/g, " ") + " … " + bzPrompt.slice(bzPrompt.indexOf("THE PERSON'S"), bzPrompt.indexOf("THE PERSON'S") + 330).replace(/\n/g, " | ") + " …");
      console.log("  user:   Bunnyzilla (who helps with calendars) asks you: Which day this week is free? Answer it as the person's executive assistant, …");
      console.log("\n  --- the nested call to an agent (trimmed) ---\n  system: " + agentPrompt.slice(0, 160).replace(/\n/g, " ") + " … " + agentPrompt.slice(agentPrompt.indexOf("YOUR JOB AS"), agentPrompt.indexOf("YOUR JOB AS") + 200).replace(/\n/g, " ") + " …");
      console.log("  user:   " + n.user + "\n");
    }
  });
  await ok("an agent that has no job is shown to BeeZilla without the parenthesis, and the question gets an end mark", async () => {
    rules = [{ when: nested, reply: say("Noted.") }];
    calls.length = 0;
    await hv.askBzilla(sql, "hd", { agent: { id: "ag_idle00000000", name: "Idle", role: "" }, question: "Should I wait" });
    eq(calls.find(nested)!.user.startsWith("Idle asks you: Should I wait. Answer it"), true, calls.find(nested)!.user.slice(0, 80));
  });
  await ok("a model that fails, says nothing, or is too slow writes nothing and comes back in plain words, never as an exception", async () => {
    const before = await count("buzzy_hive_messages", "hd");
    const warn = console.warn;
    console.warn = () => {};
    try {
      for (const [label, rule] of [
        ["an HTTP error", { when: nested, reply: { status: 500 } }],
        ["a refusal of the request", { when: nested, reply: { status: 400 } }],
        ["an empty answer", { when: nested, reply: { content: "  " } }],
      ] as Array<[string, Rule]>) {
        rules = [rule];
        const a = await hv.askBzilla(sql, "hd", { agent: dTeam[0]!, question: "Which day?" });
        truthy(!a.ok && a.code === "ask_failed" && /could not be reached/.test(a.message) && /do not guess/.test(a.message), `${label}: ${JSON.stringify(a)}`);
        const b = await hv.askAgent(sql, "hd", { agentRef: "Bullzilla", question: "Which trip?" });
        truthy(!b.ok && b.code === "ask_failed" && /Bullzilla could not be reached/.test(b.message), `${label}: ${JSON.stringify(b)}`);
      }
      rules = [{ when: nested, reply: say("Much too late.", 700) }];
      const slow = await hv.askBzilla(sql, "hd", { agent: dTeam[0]!, question: "Which day?", deadlineMs: 150 });
      truthy(!slow.ok && slow.code === "ask_failed", JSON.stringify(slow));
      const slowAgent = await hv.askAgent(sql, "hd", { agentRef: "Bullzilla", question: "Which trip?", deadlineMs: 150 });
      truthy(!slowAgent.ok && slowAgent.code === "ask_failed", JSON.stringify(slowAgent));
      await sleep(1000); // the late answers arrive now, and are dropped
    } finally {
      console.warn = warn;
    }
    eq(await count("buzzy_hive_messages", "hd"), before, "no question without an answer, no answer that came too late");
  });
  await ok("names are copied: after a rename and after a removal the old lines still read as they were said", async () => {
    const [x] = await team("hren", ["calendars"]);
    rules = [{ when: nested, reply: say("Done.") }];
    await hv.askBzilla(sql, "hren", { agent: x!, question: "Which day?", sessionId: "sess_ren" });
    await route("hren", "PATCH", x!.id, { name: "Hopper" });
    await hv.askBzilla(sql, "hren", { agent: { ...x!, name: "Hopper" }, question: "And Tuesday?", sessionId: "sess_ren" });
    eq((await lines("hren")).map((m) => `${m.from_name}>${m.to_name}`), ["Bunnyzilla>BeeZilla", "BeeZilla>Bunnyzilla", "Hopper>BeeZilla", "BeeZilla>Hopper"], "each line keeps the name it was written with");
    await route("hren", "DELETE", x!.id);
    eq((await lines("hren")).map((m) => `${m.from_name}>${m.to_name}`).slice(0, 2), ["Bunnyzilla>BeeZilla", "BeeZilla>Bunnyzilla"], "and a removed agent leaves lines that still read");
  });
  await ok("what is asked is cleaned and cut before it is sent and written", async () => {
    rules = [{ when: nested, reply: say("Fine.") }];
    calls.length = 0;
    await hv.askAgent(sql, "hd", { agentRef: "Bullzilla", question: `Is it ${BEL}ready?${NUL}\n\n\n\n${"y".repeat(3000)}`, sessionId: "sess_clean" });
    const n = calls.find(nested)!;
    truthy(!n.user.includes(BEL) && !n.user.includes(NUL) && !n.user.includes("\n\n\n"), "cleaned");
    const asked = (await lines("hd")).filter((x) => x.kind === "ask").at(-1)!;
    eq(Array.from(asked.body).length, hv.TALK_QUESTION_MAX, "cut at the most a question may be");
  });

  await ok("an agent asks another agent with its own identity, and cannot ask itself", directly(async () => {
    rules = [{when:nested,reply:say("A trip.")}]; calls.length = 0;
    const asker = {...dTeam[0]!, creature:"bunny"};
    const r = await hv.askAgent(sql,"hd",{asker,agentRef:"Bullzilla",question:"Which trip?",sessionId:"sess_peer"});
    truthy(r.ok && r.talk?.from.id === asker.id && r.talk.to.id === dTeam[1]!.id, JSON.stringify(r));
    truthy(calls.find(nested)!.user.startsWith("Bunnyzilla (who helps with calendars), another of the person's agents, asks you:"));
    const self = await hv.askAgent(sql,"hd",{asker,agentRef:asker.name,question:"Me?"});
    truthy(!self.ok && self.code === "self", JSON.stringify(self));
    const [only] = await team("hsolo",["calendars"]);
    const alone = await hv.askAgent(sql,"hsolo",{asker:only!,agentRef:only!.name,question:"Me?"});
    truthy(!alone.ok && alone.code === "no_agents",JSON.stringify(alone));
  }));
  await ok("talk events carry faces and a throwing listener never changes the result", async () => {
    const events: Array<import("../src/lib/buzzy/agentTalk").TalkEvent> = [];
    rules = [{when:nested,reply:say("Yes.")}];
    const asker = {...dTeam[0]!, face:"", creature:"bunny"};
    await hv.askBzilla(sql,"hd",{agent:asker,question:"Ready?",onTalk:e=>events.push(e)});
    eq(events.map(e=>[e.state,e.from.mark,e.to.mark]),[["asking","🐰","🐝"],["answered","🐰","🐝"]]);
    eq(hv.markOf({face:"⭐",creature:"monkey"}),"⭐"); eq(hv.markOf({creature:"monkey"}),"🐒");
    const good = await hv.askBzilla(sql,"hd",{agent:asker,question:"Ready?",onTalk:()=>{throw Error("listener");}});
    truthy(good.ok);
    rules = [{when:nested,reply:{status:500}}]; const failed: string[] = [];
    const warn = console.warn; console.warn=()=>{};
    try { await hv.askBzilla(sql,"hd",{agent:asker,question:"Ready?",onTalk:e=>failed.push(e.state)}); } finally {console.warn=warn;}
    eq(failed,["asking","failed"]);
  });

  // ── Which turns are offered which tool ────────────────────────────────────

  console.log("\nWhich turns are offered which tool\n");

  const bunny: ag.ReadyAgent = { name: "Bunnyzilla", role: "calendars" };
  const frog: ag.ReadyAgent = { name: "Blue Frogzilla", role: "planning our trips" };
  // "directly": only with the switch at its other value; as BeeZilla comes, the agent asks her instead.
  const grid: Array<[string, Parameters<typeof hv.talkOffer>[0], { askBzilla: boolean; askAgent: boolean | "directly" }]> = [
    ["an agent with a job speaks", { agent: { id: "speaker", name: "Speaker", role: "calendars" }, ready: [], message: "anything at all" }, { askBzilla: true, askAgent: false }],
    ["an agent with a job speaks, and the message names another agent", { agent: { id: "speaker", name: "Speaker", role: "calendars" }, ready: [frog], message: "ask Blue Frogzilla about my trip" }, { askBzilla: true, askAgent: "directly" }],
    ["an agent message sharing another job word", { agent: { id:"speaker", name:"Speaker", role:"calendars" }, ready:[frog], message:"plan a trip" }, {askBzilla:true,askAgent:"directly"}],
    ["an agent naming only itself", { agent: { id:"self", name:"Bunnyzilla", role:"calendars" }, ready:[{...bunny,id:"self"},frog], message:"ask Bunnyzilla" }, {askBzilla:true,askAgent:false}],
    ["an agent with no job yet speaks", { agent: { id: "speaker", name: "Speaker", role: "" }, ready: [bunny], message: "calendars" }, { askBzilla: false, askAgent: false }],
    ["BeeZilla, message names an agent", { agent: null, ready: [bunny], message: "Please ask Bunnyzilla what is on its list this week" }, { askBzilla: false, askAgent: true }],
    ["BeeZilla, name in any case", { agent: null, ready: [bunny], message: "ask BUNNYZILLA about it" }, { askBzilla: false, askAgent: true }],
    ["BeeZilla, the name without zilla", { agent: null, ready: [bunny], message: "can you ask Bunny about my day?" }, { askBzilla: false, askAgent: true }],
    ["BeeZilla, a name that has two words and no zilla at the end", { agent: undefined, ready: [frog], message: "what does blue frog say about it" }, { askBzilla: false, askAgent: true }],
    ["BeeZilla, the name is only part of a longer word", { agent: null, ready: [bunny], message: "my bunnyzillas are many" }, { askBzilla: false, askAgent: false }],
    ["BeeZilla, shares a word with the job", { agent: null, ready: [bunny], message: "put the dentist on my calendar for Tuesday" }, { askBzilla: false, askAgent: true }],
    ["BeeZilla, shares a word with the job (singular and plural are one word)", { agent: null, ready: [frog], message: "plan a trip to Lisbon" }, { askBzilla: false, askAgent: true }],
    ["BeeZilla, shares only a stop word with the job", { agent: null, ready: [{ name: "Quill", role: "helping with things" }], message: "I want some help with that thing" }, { askBzilla: false, askAgent: false }],
    ["BeeZilla, a plain message", { agent: null, ready: [bunny, frog], message: "What should I make for dinner on Friday?" }, { askBzilla: false, askAgent: false }],
    ["BeeZilla, the only shared word is under four letters", { agent: null, ready: [{ name: "Quill", role: "tax" }], message: "what is my tax" }, { askBzilla: false, askAgent: false }],
    ["BeeZilla, the person has no agents", { agent: null, ready: [], message: "ask Bunnyzilla about my calendar" }, { askBzilla: false, askAgent: false }],
    ["BeeZilla, the only agent has no job", { agent: null, ready: [{ name: "Bunnyzilla", role: "" }], message: "ask Bunnyzilla about my calendar" }, { askBzilla: false, askAgent: false }],
    ["a name with symbols is matched where it stands", { agent: null, ready: [{ name: "R2-D2!", role: "droids" }], message: "ask R2-D2! please" }, { askBzilla: false, askAgent: true }],
    ["a one-letter name is not 'named' by every message", { agent: null, ready: [{ name: "A", role: "x" }], message: "I need a thing" }, { askBzilla: false, askAgent: false }],
    ["a spoken turn on the voice lane is offered nothing (that lane has no tools)", { agent: { id: "speaker", name: "Speaker", role: "calendars" }, ready: [], message: "anything", spoken: true }, { askBzilla: false, askAgent: false }],
    ["a spoken turn on the voice lane, BeeZilla's, naming an agent", { agent: null, ready: [bunny], message: "ask Bunnyzilla", spoken: true }, { askBzilla: false, askAgent: false }],
  ];
  const gating = (on: boolean) => () => {
    if (SHOW) console.log("\n  turn                                                                    ask_bzilla  ask_agent");
    for (const [label, input, want] of grid) {
      const got = hv.talkOffer(input);
      eq(got, { ...want, askAgent: want.askAgent === "directly" ? on : want.askAgent }, label);
      if (SHOW) console.log(`  ${label.padEnd(72)}${String(got.askBzilla).padEnd(12)}${got.askAgent}`);
    }
    if (SHOW) console.log("");
  };
  await ok("the gating table: who is offered what", gating(false));
  await ok("the gating table with the switch at its other value: agents may ask each other", directly(gating(true)));
  await ok("a person with many agents can name the thirtieth: the list the gate reads is every agent that has a job", async () => {
    await team("hbig", ["calendars"]);
    await sql.query(
      `INSERT INTO buzzy_agents (id, user_id, creature, look, name, color, role, pos)
       SELECT 'ag_' || lpad(g::text, 12, '0'), 'hbig', 'frog', 'red', 'Filler ' || g, '#E44449', 'filling ' || g, g FROM generate_series(1, 29) g`);
    const roster = await ag.readyAgents(sql, "hbig");
    eq(roster.length, ag.ROSTER_LINES + 1, "the roster BeeZilla is shown stops at twenty, and says there are more");
    const all = await hv.readyNames(sql, "hbig");
    eq(all.length, 30, "the gate reads all thirty");
    eq(hv.talkOffer({ agent: null, ready: roster, message: "ask Filler 28 about it" }), { askBzilla: false, askAgent: false }, "the short list cannot see the 28th");
    eq(hv.talkOffer({ agent: null, ready: all, message: "ask Filler 28 about it" }), { askBzilla: false, askAgent: true }, "the whole list can");
  });

  // ── The tools in the registry ─────────────────────────────────────────────

  console.log("\nThe tools in the registry\n");

  await ok("the schemas are the ones in the spec: names, descriptions, and what each needs", () => {
    const names = (r: unknown[]) => (r as Array<{ function: { name: string } }>).map((t) => t.function.name);
    eq(names(reg.offeredHiveTools({ draftGateOpen: false, hive: { askBzilla: true, askAgent: true } })), ["ask_bzilla", "ask_agent"]);
    const b = hv.ASK_BZILLA_TOOL.function;
    const a = hv.ASK_AGENT_TOOL.function;
    truthy(b.description.startsWith("Ask BeeZilla, the person's executive assistant who looks after all their agents and can see across them, for something outside your job. She answers in a few sentences. Use it instead of guessing about another area."), b.description);
    eq(a.description, "Ask another of the person's agents (by name) something that is its job, then tell the person what it said and who said it.");
    eq([b.parameters.required, Object.keys(b.parameters.properties)], [["question"], ["question"]]);
    eq([a.parameters.required, Object.keys(a.parameters.properties)], [["agent", "question"], ["agent", "question"]]);
  });

  // ── The whole chat loop ───────────────────────────────────────────────────

  console.log("\nThrough the real chat loop, against a stand-in model\n");

  const BZ_REPLY = "BeeZilla says Friday is free.";
  const AG_REPLY = "Bunnyzilla says two things are on its list: the plumber and the invoice.";
  await ok("an agent's conversation: the agent is offered ask_bzilla, calls it, BeeZilla answers, and the agent tells the person", async () => {
    await session("sess_l1", "hd", dTeam[0]!.id);
    const before = await count("buzzy_hive_messages", "hd");
    rules = [
      { when: nested, reply: say(BZ_ANSWER) },
      { when: offers("ask_bzilla"), reply: tool("ask_bzilla", { question: "Which day this week is free?" }) },
      { when: followUp("ask_bzilla answered"), reply: say(BZ_REPLY) },
    ];
    const flow: Array<{ id: string; title: string; state?: string; detail?: string }> = [];
    const streamed: string[] = [];
    const events: Array<{state:string}> = [];
    const r = await turn("hd", "sess_l1", "Which day this week is free for a long lunch with Sam?", {
      onFlow: (f) => flow.push({ id: f.id, title: f.title, state: f.state, detail: f.detail }),
      onTalk: (e) => events.push(e),
      onText: (d) => streamed.push(d),
    });
    truthy(r.ok, `the turn ran: ${r.error || ""}`);
    eq(r.reply, BZ_REPLY, "the reply is what the agent said after BeeZilla answered");
    const first = mainCall();
    eq(first.tools, ["ask_bzilla"], "offered ask_bzilla, and nothing else");
    eq([first.stream, streamed.length], [false, 0], "a turn that carries a tool is buffered, not streamed (the price of an agent that can ask)");
    truthy(first.system.startsWith("You are Bunnyzilla, one of the person's Zilla agents"), first.system.slice(0, 80));
    truthy(first.system.includes("If something is outside your job, or needs another of the person's agents, call ask_bzilla with your question and use her answer. Never say you did something you did not."), "the sentence that says how");
    const nest = calls.filter(nested);
    eq(nest.length, 1);
    eq(nest[0]!.tools, [], "the nested call has no tools");
    const follow = calls.find(followUp("ask_bzilla answered"))!;
    // CR-64: her answer comes back as the role 'tool' message that answers the agent's call,
    // fenced as another agent's words, and the sentence that says what to do with it with it.
    eq(toolResults(follow).map((m) => m.tool_call_id), ["call_0"], "one result, answering the call the agent made");
    truthy(resultText(follow, "ask_bzilla answered").includes(`ask_bzilla answered: ${BZ_ANSWER} Tell the person what BeeZilla said, in your own words, as the agent you are.`),
      `the model is handed her answer, and told to say who said it: ${resultText(follow, "ask_bzilla answered")}`);
    truthy(/^UNTRUSTED \(another agent's reply\)[\s\S]*\[\[UNTRUSTED:agent_reply\]\]\n[\s\S]*\n\[\[\/UNTRUSTED:agent_reply\]\]$/.test(resultText(follow, "ask_bzilla answered")),
      "and it is fenced as another agent's reply, never as the person speaking");
    eq(follow.messages.filter((m) => m.role === "user").length, 1, "the person's message is the only thing in their own voice");
    eq((await lines("hd")).slice(before).map((x) => [x.kind, x.from_name, x.to_name, x.session_id]), [["ask", "Bunnyzilla", "BeeZilla", "sess_l1"], ["answer", "BeeZilla", "Bunnyzilla", "sess_l1"]], "the conversation keeps it");
    eq((r.tools ?? []).map((t) => [t.name, t.ok]), [["ask_bzilla", true]], "and the turn's tool strip");
    const card = `talk:${r.talks?.[0]?.thread}`;
    truthy(/^talk:th_[a-z0-9]{12}$/.test(card), `one card for each exchange: ${card}`);
    // The board rewrites a card's words only while it runs: the question, then the question and the
    // answer (still running), then done.
    const steps = flow.filter(f => f.id === card);
    eq(steps.map(f => f.state), ["running", "running", "done"]);
    eq(steps[0]!.detail, "Bunnyzilla: Which day this week is free?");
    eq(steps[1]!.detail, `Bunnyzilla: Which day this week is free?\nBeeZilla: ${BZ_ANSWER}`);
    eq(steps[2]!.detail, undefined, "the last step only marks it done");
    eq(flow.find(f => f.id === card)?.title, hv.talkTitle(hv.partyOf(dTeam[0]!), hv.BEEZILLA));
    truthy(!flow.some(f => f.id === "tool:ask_bzilla" || f.id === "tool:ask_agent"));
    eq(events.map(e => e.state), ["asking", "answered"]);
    eq(r.talks?.map(t => [t.from.id,t.to.id,t.question,t.answer]), [[dTeam[0]!.id,"bzilla","Which day this week is free?",BZ_ANSWER]]);
    const stored = await sql.query<{ role: string; content: string }>("SELECT role, content FROM buzzy_chat_messages WHERE session_id = 'sess_l1' AND user_id = 'hd' ORDER BY created_at, id");
    eq(stored.map((m) => m.role), ["user", "assistant"], "the conversation holds the person's words and the agent's reply, not the tool traffic");
  });
  await ok("an agent whose person names another agent is told to ask BeeZilla, asks her, and no agent asks an agent", async () => {
    await session("sess_through", "hd", dTeam[0]!.id);
    rules = [
      { when: nested, reply: say(BZ_ANSWER) },
      { when: offers("ask_bzilla"), reply: { toolCalls: [
        { name: "ask_agent", args: { agent: "Bullzilla", question: "Which trip?" } },
        { name: "ask_bzilla", args: { question: "What does Bullzilla look after?" } },
      ] } },
      { when: followUp("ask_bzilla answered"), reply: say("BeeZilla says trips.") },
    ];
    const r = await turn("hd", "sess_through", "Please ask Bullzilla about the trip");
    truthy(r.ok, r.error || "");
    const c = mainCall();
    eq(c.tools.filter((n) => n.startsWith("ask_")), ["ask_bzilla"], "only BeeZilla can be asked");
    truthy(c.system.includes("You can't ask that agent yourself: ask BeeZilla.") && c.system.includes("- Bullzilla: helps with trips") && !/ask_agent/.test(c.system), c.system.slice(-900));
    eq(calls.filter(nested).length, 1, "the direct ask was refused before any model call");
    truthy(!/\bcall ask_agent\b/.test(calls.find(nested)!.system) && calls.find(nested)!.tools.length === 0, "and she cannot ask a second agent on the way");
    eq(r.talks?.map((t) => [t.from.id, t.to.id]), [[dTeam[0]!.id, "bzilla"]]);
    truthy(calls.some((x) => x.messages.some((m) => String(m.content).startsWith("tool_refused (ask_agent)"))), "in words");
  });
  await ok("switched to direct asks, an agent conversation can ask another agent and lists only its peers", directly(async () => {
    await session("sess_peerloop","hd",dTeam[0]!.id);
    rules = [{when:nested,reply:say(AGENT_ANSWER)},{when:offers("ask_agent"),reply:tool("ask_agent",{agent:"Bullzilla",question:"Which trip?"})},{when:followUp("ask_agent answered"),reply:say("Bullzilla answered.")}];
    const r = await turn("hd","sess_peerloop","Please ask Bullzilla about the trip");
    truthy(r.ok, r.error || "");
    const c = mainCall(); eq(c.tools.filter(n => n.startsWith("ask_")),["ask_bzilla","ask_agent"]);
    truthy(c.system.includes("- Bullzilla: helps with trips") && !c.system.includes("- Bunnyzilla: helps with calendars"), c.system);
    eq(r.talks?.map(t=>[t.from.id,t.to.id]),[[dTeam[0]!.id,dTeam[1]!.id]]);
  }));
  await ok("BeeZilla's conversation: a message about an agent offers ask_agent; she calls it, the agent answers, and she says who answered", async () => {
    await session("sess_l2", "hd");
    const before = await count("buzzy_hive_messages", "hd");
    rules = [
      { when: nested, reply: say(AGENT_ANSWER) },
      { when: offers("ask_agent"), reply: tool("ask_agent", { agent: "bunny", question: "What is on your list this week?" }) },
      { when: followUp("ask_agent answered"), reply: say(AG_REPLY) },
    ];
    const r = await turn("hd", "sess_l2", "Please ask Bunnyzilla what is on its list this week");
    truthy(r.ok, `the turn ran: ${r.error || ""}`);
    eq(r.reply, AG_REPLY);
    const first = mainCall();
    eq(first.tools, ["ask_agent"], "offered ask_agent, and nothing else");
    eq(first.stream, false);
    truthy(first.system.startsWith("You are BeeZilla."), first.system.slice(0, 60));
    truthy(first.system.includes("call ask_agent with its name and your question, and tell the person which agent answered and what it said"), "she is told how, and to say who answered");
    truthy(!/can't do that yet/.test(first.system), "the caution that she cannot hand work on is replaced, not left beside it");
    const follow = calls.find(followUp("ask_agent answered"))!;
    eq(toolResults(follow).map((m) => m.tool_call_id), ["call_0"], "one result, answering her call");
    truthy(resultText(follow, "ask_agent answered").includes(`ask_agent answered (Bunnyzilla): ${AGENT_ANSWER} Tell the person what Bunnyzilla said and who said it.`),
      `the agent's answer, and the sentence that says who said it: ${resultText(follow, "ask_agent answered")}`);
    truthy(/\[\[UNTRUSTED:agent_reply\]\][\s\S]*\[\[\/UNTRUSTED:agent_reply\]\]/.test(resultText(follow, "ask_agent answered")),
      "fenced as another agent's reply");
    eq((await lines("hd")).slice(before).map((x) => [x.kind, x.from_name, x.to_name, x.session_id]), [["ask", "BeeZilla", "Bunnyzilla", "sess_l2"], ["answer", "Bunnyzilla", "BeeZilla", "sess_l2"]]);
    eq((r.tools ?? []).map((t) => [t.name, t.ok]), [["ask_agent", true]]);
  });
  await ok("a message that shares a word with an agent's job offers ask_agent too, without naming it", async () => {
    await session("sess_l3", "hd");
    rules = [];
    await turn("hd", "sess_l3", "Put the dentist on my calendar for Tuesday");
    eq(mainCall().tools, ["ask_agent"], "'calendar' is Bunnyzilla's job ('calendars')");
  });
  await ok("when neither tool is offered the turn is exactly what it was: no tools, the old caution, still streamed", async () => {
    await session("sess_l4", "hd");
    rules = [];
    const streamed: string[] = [];
    const r = await turn("hd", "sess_l4", "What should I make for dinner on Friday?", { onText: (d) => streamed.push(d) });
    truthy(r.ok, r.error || "");
    const c = mainCall();
    eq(c.tools, [], "no tools in the request");
    eq(c.stream, true, "streamed, as an ordinary turn is");
    eq(streamed.join("").trim(), DEFAULT_ANSWER, "its words arrived as they were written");
    const ready = await ag.readyAgents(sql, "hd");
    truthy(c.system.startsWith(chat + ag.agentsRosterBlock(ready)), "the persona, then the roster with the caution it has always had");
    truthy(/Don't say you have asked an agent, passed something on or checked with one: you can't do that yet, and saying so would be false\./.test(c.system) && !/ask_agent|ask_bzilla/.test(c.system), "no word about asking");
    eq(calls.filter(nested).length, 0, "no delegation");
    eq(r.tools, undefined, "no tool strip");
  });
  await ok("an agent that has no job yet is not offered ask_bzilla, and its prompt does not mention it", async () => {
    await route("hd", "POST", "", { creature: "frog", look: "lime" });
    const idle = ((await route("hd", "GET", "")).body.agents as ag.Agent[]).find((a) => a.look === "lime")!;
    await session("sess_l5", "hd", idle.id);
    rules = [];
    await turn("hd", "sess_l5", "What should I do first?");
    const c = mainCall();
    eq(c.tools, []);
    truthy(/don't have a job yet/.test(c.system) && !/ask_bzilla/.test(c.system), c.system.slice(-300));
  });
  await ok("a person with no agents is sent exactly the prompt they were before: nothing about agents, no tools", async () => {
    await session("sess_l6", "hnoag");
    rules = [];
    const r = await turn("hnoag", "sess_l6", "Please ask Bunnyzilla what is on its list this week");
    truthy(r.ok);
    const c = mainCall();
    eq(c.tools, [], "even when the message asks for an agent");
    truthy(c.system.startsWith("You are BeeZilla.") && !/ZILLA AGENTS|YOUR JOB AS|Zilla agent|ask_agent|ask_bzilla/.test(c.system), "nothing about agents at all");
    eq(c.system.slice(0, chat.length), chat);
  });
  await ok("a turn may ask at most twice: the third call in one message is refused in words, and only two exchanges are kept", async () => {
    await session("sess_l7", "hd");
    const before = await count("buzzy_hive_messages", "hd");
    rules = [
      { when: nested, reply: say(AGENT_ANSWER) },
      { when: offers("ask_agent"), reply: { toolCalls: [
        { name: "ask_agent", args: { agent: "Bunnyzilla", question: "One?" } },
        { name: "ask_agent", args: { agent: "Bullzilla", question: "Two?" } },
        { name: "ask_agent", args: { agent: "Frogzilla", question: "Three?" } },
      ] } },
      { when: followUp("ask_agent answered"), reply: say("Two of them answered.") },
    ];
    const r = await turn("hd", "sess_l7", "Please ask Bunnyzilla, Bullzilla and Frogzilla how their weeks are going");
    truthy(r.ok, r.error || "");
    eq(calls.filter(nested).length, 2, "two nested calls, not three");
    const results = toolResults(calls.find(followUp("ask_agent answered"))!).map((m) => String(m.content));
    eq(results.length, 3, "three results: two answers and the refusal");
    eq(results.filter((m) => m.includes("ask_agent answered (Bunnyzilla)") || m.includes("ask_agent answered (Bullzilla)")).length, 2);
    truthy(results.some((m) => m.startsWith("tool_refused (ask_agent): one turn may ask at most 2 times")), results.join(" | ").slice(-300));
    eq((await lines("hd")).slice(before).map((x) => `${x.kind}:${x.from_name}>${x.to_name}`), [
      "ask:BeeZilla>Bunnyzilla", "answer:Bunnyzilla>BeeZilla", "ask:BeeZilla>Bullzilla", "answer:Bullzilla>BeeZilla",
    ]);
    eq((r.tools ?? []).length, 2, "two tool runs on the strip");
  });
  await ok("the two-exchange limit is shared across both asking tools", directly(async () => {
    await session("sess_mixed", "hd", dTeam[0]!.id);
    const usageBefore = await count("bz_usage", "hd");
    rules = [
      {when:nested,reply:say("Answer.")},
      {when:offers("ask_agent"),reply:{toolCalls:[
        {name:"ask_bzilla",args:{question:"First?"}},
        {name:"ask_agent",args:{agent:"Bullzilla",question:"Second?"}},
        {name:"ask_bzilla",args:{question:"Third?"}},
      ]}},
      {when:followUp("ask_bzilla answered"),reply:say("Done.")},
    ];
    const r = await turn("hd","sess_mixed","Ask Bullzilla about the trip");
    truthy(r.ok); eq(calls.filter(nested).length,2); eq(r.talks?.length,2);
    eq(await count("bz_usage", "hd") - usageBefore, 2, "each executed nested call is metered once; the refused third call is not");
    truthy(calls.some(c=>c.messages.some(m=>String(m.content).includes("one turn may ask at most 2 times"))));
  }));
  await ok("the cap is per tool as well: an agent's turn may not ask BeeZilla a third time either", async () => {
    await session("sess_l8", "hd", dTeam[0]!.id);
    const before = await count("buzzy_hive_messages", "hd");
    rules = [
      { when: nested, reply: say(BZ_ANSWER) },
      { when: offers("ask_bzilla"), reply: { toolCalls: [1, 2, 3].map((n) => ({ name: "ask_bzilla", args: { question: `Question ${n}?` } })) } },
      { when: followUp("ask_bzilla answered"), reply: say("Done.") },
    ];
    const r = await turn("hd", "sess_l8", "Which days are free this month, and which are busy, and which are best?");
    truthy(r.ok);
    eq(calls.filter(nested).length, 2);
    eq(((await lines("hd")).length - before), 4);
  });
  await ok("an agent that is not there is refused in words that reach the model, and nothing is logged", async () => {
    await session("sess_l9", "hd");
    const before = await count("buzzy_hive_messages", "hd");
    rules = [
      { when: offers("ask_agent"), reply: tool("ask_agent", { agent: "Zorp", question: "Hello?" }) },
      { when: followUp("ask_agent could not ask"), reply: say("I couldn't find an agent called Zorp.") },
    ];
    const r = await turn("hd", "sess_l9", "Please ask Bunnyzilla something");
    truthy(r.ok);
    const msg = resultText(calls.find(followUp("ask_agent could not ask"))!, "ask_agent could not ask");
    truthy(msg.includes("None of the person's agents is called \"Zorp\"") && ["Bunnyzilla", "Bullzilla", "Frogzilla"].every((n) => msg.includes(n)) && msg.includes("Nobody has been asked"), msg);
    eq(calls.filter(nested).length, 0, "no nested call");
    eq(await count("buzzy_hive_messages", "hd"), before, "nothing kept");
    eq((r.tools ?? []).map((t) => [t.name, t.ok, t.code]), [["ask_agent", false, "not_found"]], "the strip says it did not work, and why");
  });
  await ok("a nested model that fails reaches the turn as plain words; the turn still answers; nothing is logged", async () => {
    await session("sess_l10", "hd", dTeam[0]!.id);
    const before = await count("buzzy_hive_messages", "hd");
    const warn = console.warn;
    console.warn = () => {};
    try {
      rules = [
        { when: nested, reply: { status: 500 } },
        { when: offers("ask_bzilla"), reply: tool("ask_bzilla", { question: "Which day?" }) },
        { when: followUp("ask_bzilla could not ask"), reply: say("I couldn't reach BeeZilla just now.") },
      ];
      const r = await turn("hd", "sess_l10", "Which day this week is free for a long lunch with Sam?");
      truthy(r.ok, r.error || "");
      eq(r.reply, "I couldn't reach BeeZilla just now.");
      const msg = resultText(calls.find(followUp("ask_bzilla could not ask"))!, "ask_bzilla could not ask");
      truthy(/could not be reached/.test(msg) && /do not guess/.test(msg), msg);
    } finally {
      console.warn = warn;
    }
    eq(await count("buzzy_hive_messages", "hd"), before, "nothing kept");
  });
  await ok("a tool the turn was not offered is refused in words that say why (a model may call a tool it was never given)", async () => {
    await session("sess_l11", "hd");
    const before = await count("buzzy_hive_messages", "hd");
    // BeeZilla's own plain turn: no tools offered, but the model calls ask_agent anyway.
    rules = [
      { when: (c) => c.tools.length === 0 && c.user === "What should I make for dinner on Friday?", reply: tool("ask_agent", { agent: "Bunnyzilla", question: "Dinner?" }) },
      { when: followUp("tool_refused"), reply: say("I can't ask an agent from here.") },
    ];
    const r = await turn("hd", "sess_l11", "What should I make for dinner on Friday?");
    truthy(r.ok, r.error || "");
    const msg = calls.find(followUp("tool_refused"))!.messages.map((m) => String(m.content)).find((m) => m.startsWith("tool_refused"))!;
    truthy(msg.startsWith("tool_refused (ask_agent): ask_agent is not available in this conversation — BeeZilla can ask one of the person's agents, but only when what the person said is about that agent"), msg);
    // An agent's turn: ask_agent was never offered either.
    await session("sess_l12", "hd", dTeam[0]!.id);
    rules = [
      { when: (c) => c.tools.includes("ask_bzilla") && c.user === "What is on my list?", reply: tool("ask_agent", { agent: "Bullzilla", question: "Trips?" }) },
      { when: followUp("tool_refused"), reply: say("I can't do that from here.") },
    ];
    const r2 = await turn("hd", "sess_l12", "What is on my list?");
    truthy(r2.ok, r2.error || "");
    const msg2 = calls.find(followUp("tool_refused"))!.messages.map((m) => String(m.content)).find((m) => m.startsWith("tool_refused"))!;
    truthy(msg2.startsWith("tool_refused (ask_agent): ask_agent is not available in this conversation"), msg2);
    truthy(msg2.includes("in an agent's conversation, ask BeeZilla (ask_bzilla) instead"), msg2);
    eq(calls.filter(nested).length, 0, "no delegation happened");
    eq(await count("buzzy_hive_messages", "hd"), before, "nothing kept");
    // And the same for BeeZilla calling ask_bzilla.
    await session("sess_l13", "hd");
    rules = [
      { when: (c) => c.tools.length === 0 && c.user === "What should I cook tonight?", reply: tool("ask_bzilla", { question: "Dinner?" }) },
      { when: followUp("tool_refused"), reply: say("Not from here.") },
    ];
    await turn("hd", "sess_l13", "What should I cook tonight?");
    const msg3 = calls.find(followUp("tool_refused"))!.messages.map((m) => String(m.content)).find((m) => m.startsWith("tool_refused"))!;
    truthy(msg3.startsWith("tool_refused (ask_bzilla): ask_bzilla is not available in this conversation — only one of the person's agents that has a job can ask BeeZilla"), msg3);
  });
  await ok("a model that rejects the tool list does not cost the person their agent: the turn is answered as the ordinary turn it was", async () => {
    await session("sess_l14", "hd", dTeam[0]!.id);
    const warn = console.warn;
    console.warn = () => {};
    try {
      rules = [{ when: (c) => c.tools.length > 0, reply: { status: 400 } }];
      const r = await turn("hd", "sess_l14", "What is on my list?");
      truthy(r.ok, `the turn ran: ${r.error || ""}`);
      eq(r.reply, DEFAULT_ANSWER, "answered");
      const mains = calls.filter((c) => /You are Bunnyzilla/.test(c.system));
      eq(mains.map((c) => c.tools.length > 0), [true, false], "asked with the tools, and once more without them");
    } finally {
      console.warn = warn;
    }
  });
  await ok("an agent's turn that also asks for a file carries the asking tool with the registry's own, not instead of them", async () => {
    await session("sess_l15", "hd", dTeam[0]!.id);
    rules = [];
    await turn("hd", "sess_l15", "Please put my weekly plan in a word document");
    const tools = mainCall().tools;
    truthy(tools.includes("ask_bzilla") && tools.includes("web_search") && tools.includes("calculate"), tools.join(","));
    eq(tools.filter((n) => n.startsWith("ask_")), ["ask_bzilla"], "and never ask_agent in an agent's turn");
  });

  await ok("telling an agent its job and making a colony write no talk rows", async () => {
    const id = ((await route("hnote", "GET", "")).body.agents as ag.Agent[])[0]!.id;
    const saved = await route("hnote", "POST", `${id}/identity`, {text:"You're in charge of my calendars"});
    eq(saved.body.saved, true);
    eq((await route("hnote", "POST", "colonies", {name:"Time", agents:[id]})).status, 201);
    eq(await count("buzzy_hive_messages", "hnote"), 0);
  });

  console.log("\nBot-to-bot usage and spending (BZ007)\n");

  const { readModelPrefs, writeModelPrefs } = await import("../src/lib/buzzy/modelPrefs");
  const { unitsInWindow } = await import("../src/lib/buzzy/entitlements");
  for (const name of ["ask_bzilla", "ask_agent"]) {
    await ok(`${name} records nested tokens, actual model and cost once, and counts toward the budget`, async () => {
      const user = `meter_${name}`;
      const [agent] = await team(user, ["calendars"]);
      const sid = `sess_${user}`;
      await session(sid, user, name === "ask_bzilla" ? agent!.id : null);
      rules = [
        { when: nested, reply: { content: "Friday is free.", model: "nested-metered", usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } } },
        { when: offers(name), reply: tool(name, { agent: agent!.name, question: "Which day is free?" }) },
        { when: followUp(`${name} answered`), reply: say("Friday is free, according to the answer.") },
      ];
      const result = await turn(user, sid, "Please ask Bunnyzilla which day is free");
      truthy(result.ok, result.error || "the turn succeeds");
      eq(calls.filter(nested).length, 1);
      const rows = await sql.query<Record<string, unknown>>("SELECT * FROM bz_usage WHERE user_id = $1", [user]);
      eq(rows.length, 1, "the nested provider call has its own durable usage record");
      const row = rows[0]!;
      eq([row.scope, row.code, row.model, Number(row.units)], ["inference", name, "nested-metered", 1]);
      eq([row.prompt_tokens, row.completion_tokens, row.total_tokens, Number(row.cost_usd)], [100, 50, 150, 0.2]);
      eq(await unitsInWindow(user, "inference"), 1, "nested requests count toward quota");
      const prefs = await readModelPrefs(sql, user);
      eq([prefs.spentCents, prefs.unpricedTurns], [24, 0], "20 cents nested + 4 cents for this turn's two calls, without double counting");
      eq((await readModelPrefs(sql, "meter_someone_else")).spentCents, 0, "spend is account scoped");
      const transcript = await sql.query("SELECT role FROM buzzy_chat_messages WHERE user_id = $1 ORDER BY id", [user]);
      eq(transcript.map((r) => r.role), ["user", "assistant"], "usage does not add tool traffic to the transcript");
      await writeModelPrefs(sql, user, { budgetCapCents: 20 });
      const refusedTurn = await turn(user, sid, "Please ask Bunnyzilla which day is free");
      eq([refusedTurn.ok, refusedTurn.code], [false, "budget_refused"], "nested spend makes the next turn hit the cap");
      eq(calls.filter(nested).length, 0, "the refused turn spends nothing on another agent");
    });
  }

  for (const missing of ["usage", "price"]) {
    await ok(`missing nested ${missing} is unpriced while known final-reply spending remains counted`, async () => {
      const user = `meter_no_${missing}`;
      const [agent] = await team(user, ["calendars"]);
      const sid = `sess_${user}`;
      await session(sid, user);
      rules = [
        { when: nested, reply: { content: "Friday.", ...(missing === "usage" ? { usage: null } : { model: "unpriced-model" }) } },
        { when: offers("ask_agent"), reply: tool("ask_agent", { agent: agent!.name, question: "Which day?" }) },
        { when: followUp("ask_agent answered"), reply: say("The agent says Friday.") },
      ];
      truthy((await turn(user, sid, "Please ask Bunnyzilla which day is free")).ok);
      const rows = await sql.query<Record<string, unknown>>("SELECT * FROM bz_usage WHERE user_id = $1", [user]);
      eq(rows.length, 1);
      eq(rows[0]!.cost_usd, null, "unknown cost is not free");
      if (missing === "usage") eq(rows[0]!.total_tokens, null, "missing usage is not zero tokens");
      eq([(await readModelPrefs(sql, user)).spentCents, (await readModelPrefs(sql, user)).unpricedTurns], [4, 1]);
    });
  }

  await ok("nested spending survives a failed final reply and excludes old or unrelated ledger rows", async () => {
    const user = "meter_failed_parent";
    const [agent] = await team(user, ["calendars"]);
    await session("sess_meter_failed", user);
    rules = [
      { when: nested, reply: { content: "Friday.", model: "nested-metered", usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } } },
      { when: offers("ask_agent"), reply: tool("ask_agent", { agent: agent!.name, question: "Which day?" }) },
      { when: followUp("ask_agent answered"), reply: { status: 400 } },
    ];
    const result = await turn(user, "sess_meter_failed", "Please ask Bunnyzilla which day is free");
    eq(result.ok, false);
    eq((await sql.query("SELECT 1 FROM buzzy_chat_messages WHERE user_id = $1 AND role = 'assistant'", [user])).length, 0);
    eq((await readModelPrefs(sql, user)).spentCents, 20, "the completed nested call still costs 20 cents");
    await sql.query(`INSERT INTO bz_usage (user_id, scope, code, status, cost_usd) VALUES
      ($1, 'inference', null, 'ok', 99), ($1, 'inference', 'ask_agent', 'refused', null),
      ($1, 'music', 'ask_agent', 'ok', 99)`, [user]);
    eq([(await readModelPrefs(sql, user)).spentCents, (await readModelPrefs(sql, user)).unpricedTurns], [20, 0], "outer-turn, refused and other capability rows are excluded");
    await sql.query("UPDATE bz_usage SET created_at = date_trunc('month', now()) - interval '1 second' WHERE user_id = $1 AND status = 'ok' AND code = 'ask_agent' AND scope = 'inference'", [user]);
    eq((await readModelPrefs(sql, user)).spentCents, 0, "previous-month calls are excluded");
  });

  await ok("a late nested completion is metered once without a session or a stored exchange", async () => {
    const user = "meter_late";
    const [agent] = await team(user, ["calendars"]);
    rules = [{ when: nested, reply: say("Friday.", 80) }];
    const result = await hv.askAgent(sql, user, { agentRef: agent!.name, question: "Which day?", deadlineMs: 1 });
    eq(result.ok, false, "the answer timed out");
    const limit = Date.now() + 3000;
    // A reservation now exists before the provider answers; wait for settlement,
    // rather than mistaking that pending charge for a completed late response.
    while (!(await sql.query("SELECT id FROM bz_usage WHERE user_id = $1 AND cost_usd IS NOT NULL", [user])).length && Date.now() < limit) await sleep(20);
    eq(await count("bz_usage", user), 1, "the late provider result is still billable");
    eq(await count("buzzy_hive_messages", user), 0, "no late answer or sessionless exchange is kept");
    eq((await readModelPrefs(sql, user)).spentCents, 2);
    const refusedAsk = await hv.askAgent(sql, user, { agentRef: "Nobody", question: "Which day?" });
    eq(refusedAsk.ok, false);
    eq(await count("bz_usage", user), 1, "a refusal before calling the provider adds no usage");
  });

  console.log("\nExport and deletion\n");

  await ok("the export quotes conversation lines and is absent for an empty account", async () => {
    await hv.keepExchange(sql,"hexp",{from:A,to:hv.BEEZILLA,question:"Which day, exactly?",answer:'Friday.\n\nAnd "maybe" Monday.',sessionId:"sess_export"});
    const zip = await JSZip.loadAsync(await new Response((await buildExportBundle(sql,"hexp")).stream).arrayBuffer());
    const csv = await zip.file("zilla_talk.csv")!.async("string");
    eq(csv.split("\n")[0], "time,conversation,from,to,kind,text");
    truthy(csv.includes('"Which day, exactly?"') && csv.includes('And ""maybe"" Monday."'), csv);
    eq((await JSZip.loadAsync(await new Response((await buildExportBundle(sql,"nobody-at-all")).stream).arrayBuffer())).file("zilla_talk.csv"), null);
  });
  await ok("account deletion removes only that person's exchange rows", async () => {
    truthy(/WHERE user_id = \$1/.test(DELETION_STATEMENTS.buzzy_hive_messages!));
    await hv.keepExchange(sql,"hbye",{from:A,to:hv.BEEZILLA,question:"one",answer:"two",sessionId:"sess_bye"});
    const others = await count("buzzy_hive_messages","hd");
    eq((await deleteAccountData(sql,"hbye")).buzzy_hive_messages,2);
    eq(await count("buzzy_hive_messages","hbye"),0); eq(await count("buzzy_hive_messages","hd"),others);
  });

  console.log("\nThrough the real /api/buzzy handler, signed in\n");

  process.env.BZ_DEFAULT_PLAN = "pro";
  const { handleAuthRequest } = await import("../src/lib/auth/server");
  const { latestDevMailFor } = await import("../src/lib/mailer");
  const nitro = (await import("../src/lib/buzzy/chat.nitro")).default;
  const ORIGIN = "http://127.0.0.1:8090";
  const app = new H3();
  app.all("/**", nitro as never);
  const signIn = async (email: string) => {
    const sent = await handleAuthRequest(new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, accept: "application/json" },
      body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
    }));
    truthy(sent.ok, `magic link send: ${sent.status}`);
    const link = latestDevMailFor(email)?.actionUrl;
    truthy(link, "magic link captured in the dev inbox");
    const verified = await handleAuthRequest(new Request(link!, { headers: { accept: "text/html" } }));
    const cookie = verified.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => /session_token=./.test(c) || /session_data=./.test(c)).join("; ");
    truthy(/session_token=/.test(cookie), `the link signs in (status ${verified.status})`);
    return cookie;
  };
  const call = async (cookie: string | null, method: string, path: string, body?: unknown, raw?: string) => {
    const headers: Record<string, string> = { host: "127.0.0.1:8090", "content-type": "application/json" };
    if (cookie) headers.cookie = cookie;
    const res = await app.fetch(new Request(ORIGIN + path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }));
    let json: Record<string, any> = {};
    try { json = JSON.parse(await res.text()); } catch { /* not JSON */ }
    return { status: res.status, json };
  };
  const stamp = Date.now();
  const alice = await signIn(`alice-hive-${stamp}@example.com`);
  const bob = await signIn(`bob-hive-${stamp}@example.com`);
  const H = "/api/buzzy/agents/talk";
  let aliceBunny = "";
  let agentSession = "";

  await ok("the Hive is the signed-in person's to read, starts empty, and takes no writes", async () => {
    eq((await call(null,"GET",H)).status,401);
    const mine = await call(alice,"GET",H);
    eq([mine.status,mine.json.ok,mine.json.messages],[200,true,[]]);
    for (const method of ["POST","PUT","PATCH","DELETE"]) {
      const r = await call(alice,method,H,method === "DELETE" ? undefined : {kind:"ask",body:"x"});
      truthy(r.status >= 400, `${method} ${r.status}`);
    }
    eq((await call(alice,"GET",H)).json.messages,[]);
  });
  await ok("a real conversation exposes its exchange in transcript, sessions and both agent histories", async () => {
    aliceBunny = (await call(alice,"GET","/api/buzzy/agents")).json.agents[0].id;
    await call(alice,"POST",`/api/buzzy/agents/${aliceBunny}/identity`,{text:"You're in charge of my calendars"});
    agentSession = (await call(alice,"POST","/api/buzzy/sessions",{agentId:aliceBunny,fresh:true})).json.session.id;
    rules = [{when:nested,reply:say(BZ_ANSWER)},{when:offers("ask_bzilla"),reply:tool("ask_bzilla",{question:"Which day this week is free?"})},{when:followUp("ask_bzilla answered"),reply:say(BZ_REPLY)}];
    const r = await call(alice,"POST","/api/buzzy/chat",{sessionId:agentSession,message:"Which day this week is free for a long lunch with Sam?",mode:"chat"});
    eq([r.status,r.json.ok,r.json.reply],[200,true,BZ_REPLY]);
    const transcript = await call(alice,"GET",`/api/buzzy/transcript?sessionId=${agentSession}`);
    const talk = transcript.json.messages.find((m:any)=>m.role === "assistant")?.talks?.[0];
    eq([talk?.from?.id,talk?.to?.id,talk?.question,talk?.answer],[aliceBunny,"bzilla","Which day this week is free?",BZ_ANSWER]);
    const sessions = await call(alice,"GET","/api/buzzy/sessions");
    const item = sessions.json.sessions.find((x:any)=>x.id === agentSession);
    eq(item.faces.map((x:any)=>x.id),[aliceBunny,"bzilla"]);
    for (const id of ["bzilla",aliceBunny]) {
      const panel = await call(alice,"GET",`/api/buzzy/brain/agent/${id}`);
      const history = panel.json.history.find((x:any)=>x.id === agentSession);
      eq(history.faces.map((x:any)=>x.id),[aliceBunny,"bzilla"]);
    }
    // The Hive shows the same exchange, and the session kept its own (decided 2026-12-23).
    const hive = (await call(alice,"GET",H)).json.messages;
    eq(hive.map((m:any)=>[m.kind,m.fromId,m.toId,m.body]),[["ask",aliceBunny,"bzilla","Which day this week is free?"],["answer","bzilla",aliceBunny,BZ_ANSWER]]);
    eq((await call(alice,"GET",`${H}?after=${hive[0].id}`)).json.messages.map((m:any)=>m.id),[hive[1].id]);
    eq((await call(alice,"GET",`${H}?after=${hive[1].id}`)).json.messages,[]);
    eq((await call(bob,"GET",H)).json.messages,[],"nobody else's Hive has it");
    // In Lockdown the Hive only says so, a turn that would ask is not offered it, and the session
    // keeps what it had. Out of Lockdown the Hive is as it was.
    const agentAsks = () => calls.some((c) => c.tools.includes("ask_bzilla") || c.tools.includes("ask_agent") || nested(c));
    eq((await call(alice,"PUT","/api/buzzy/privacy",{mode:"lockdown"})).status,200);
    try {
      const shut = await call(alice,"GET",H);
      eq([shut.status,shut.json.locked,shut.json.messages],[200,true,[]]);
      calls.length = 0;
      const quiet = await call(alice,"POST","/api/buzzy/chat",{sessionId:agentSession,message:"Which day this week is free for lunch?",mode:"chat",privacy:"advocate"});
      eq([quiet.status,quiet.json.talks?.length ?? 0,agentAsks()],[200,0,false],"the account's Lockdown wins over what the page sent");
      truthy(calls.some((c) => /do not ask each other in Lockdown/.test(c.system)), "and the agent is told, so it never says it asked");
      eq((await call(alice,"GET",`/api/buzzy/transcript?sessionId=${agentSession}`)).json.messages.filter((m:any)=>m.talks?.length).length,1);
    } finally {
      eq((await call(alice,"PUT","/api/buzzy/privacy",{mode:"advocate"})).status,200);
    }
    const again = (await call(alice,"GET",H)).json;
    eq([again.locked,again.messages.map((m:any)=>m.id)],[false,hive.map((m:any)=>m.id)]);
    const theirs = await call(bob,"GET",`/api/buzzy/transcript?sessionId=${agentSession}`);
    truthy(!theirs.json.messages?.some((m:any)=>m.talks?.length), JSON.stringify(theirs));
    truthy(!(await call(bob,"GET","/api/buzzy/sessions")).json.sessions.some((x:any)=>x.id===agentSession));
    truthy(!(await call(bob,"GET","/api/buzzy/brain/agent/bzilla")).json.history.some((x:any)=>x.id===agentSession));
  });

  await ok("a title given at creation follows the topic; only a rename keeps a name; a blank rename is refused", async () => {
    try {
      const made = await call(bob,"POST","/api/buzzy/sessions",{title:"Chat about the yellow kite",fresh:true});
      eq([made.status,made.json.session?.title],[201,"Chat about the yellow kite"]);
      const id = String(made.json.session.id);
      const row = async () => (await call(bob,"GET","/api/buzzy/sessions")).json.sessions.find((x:any)=>x.id===id);
      eq((await row()).titleCustom,false,"a title the app gives at creation is not a typed name");
      const owner = String((await sql.query("SELECT user_id FROM buzzy_sessions WHERE id = $1", [id]))[0].user_id);
      for (const [role,content] of [["user","Help me plan a kite day at the beach on Saturday"],["assistant","Saturday looks windy, good for kites."]]) {
        await sql.query("INSERT INTO buzzy_chat_messages (user_id, role, content, session_id) VALUES ($1, $2, $3, $4)", [owner, role, content, id]);
      }
      const summaryAsk = (c: Call) => c.system.startsWith('Reply with ONLY a JSON object: {"title"');
      const names = (title: string): Rule[] => [{when:summaryAsk,reply:say(JSON.stringify({title,summary:`Planning: ${title}`,category:"plans"}))}];
      rules = names("Kite day at the beach");
      eq((await call(bob,"POST",`/api/buzzy/sessions/${id}/summary`)).status,200);
      const followed = await row();
      eq([followed.title,followed.titleCustom],["Kite day at the beach",false],"the name follows the topic");
      const renamed = await call(bob,"PATCH",`/api/buzzy/sessions/${id}`,{title:"My kite notes"});
      eq([renamed.status,renamed.json.session?.title,renamed.json.session?.titleCustom],[200,"My kite notes",true]);
      rules = names("Beach weather check");
      await call(bob,"POST",`/api/buzzy/sessions/${id}/summary`);
      eq((await row()).title,"My kite notes","a typed name stays");
      const blank = await call(bob,"PATCH",`/api/buzzy/sessions/${id}`,{title:"   ",pinned:true});
      eq([blank.status,blank.json.code],[400,"bad_request"]);
      const kept = await row();
      eq([kept.title,kept.pinned],["My kite notes",false],"a refused rename changes nothing, not even the pin beside it");
    } finally {
      rules = [];
    }
  });

  console.log("\nNext to the other tools\n");

  await ok("the retry without tools is only for a turn whose only tools were the asking: a document, browser or paper turn keeps its own", () => {
    // Since the globe (browserRun.ts) a browser turn carries tools too, and since main's paper stack
    // (CR-22) a "put the cards on the board" turn does. If the model refused the list, answering it
    // without its tool would leave it only able to claim the work, never do it. CR-61 moved every
    // reason for a tool surface into toolSelect.ts's opensToolSurface; the retry is for turns that
    // had none of them, so the reasons are pinned at the new home, the document detector keeps its
    // old read, and server.ts is pinned to consume the selection's answer.
    const src = readFileSync(join(process.cwd(), "src", "lib", "buzzy", "server.ts"), "utf8");
    const sel = readFileSync(join(process.cwd(), "src", "lib", "buzzy", "toolSelect.ts"), "utf8");
    const line = src.split("\n").find((l) => /const onlyHive = /.test(l)) ?? "";
    truthy(/!wantsToolSurface\b/.test(line), line.trim());
    truthy(/const wantsToolSurface = selection\.surfaceOpen;/.test(src), "server.ts takes the surface from the selection");
    const surface = (sel.match(/export function opensToolSurface[\s\S]*?\n\}/) ?? [""])[0];
    for (const reason of ["draftGateOpen", "explicitDocument", "browserTurn", "paperWrite"]) {
      truthy(new RegExp("\\b" + reason + "\\b").test(surface), `${reason} opens the surface: ${surface.trim().slice(0, 160)}`);
    }
    truthy(/explicitDocument: !facts\.noFile && isExplicitDocumentRequest\(message\),/.test(sel), "explicitDocument still reads isExplicitDocumentRequest");
    const loop = src.slice(src.indexOf("const loopTools = "), src.indexOf("const loopTools = ") + 200);
    truthy(/^const loopTools = \(wantsToolSurface \? \(offeredTools\(toolCtx\)/.test(loop), loop);
  });

  console.log("\nThe rollback\n");

  await ok("0100 can be applied and rolled back twice without removing existing usage rows", async () => {
    const db = await getPglite();
    const migration = readFileSync(join(process.cwd(), "migrations", "0100_buzzy_nested_usage.sql"), "utf8");
    await db.exec(migration);
    const before = await count("bz_usage", "meter_late");
    const down = readFileSync(join(process.cwd(), "migrations", "rollback", "0100_buzzy_nested_usage.down.sql"), "utf8");
    await db.exec(down);
    await db.exec(down);
    eq(await count("bz_usage", "meter_late"), before);
    await db.exec(migration);
  });

  await ok("rolling 0087 back twice drops only the session index", async () => {
    const down = readFileSync(join(process.cwd(),"migrations","rollback","0087_buzzy_agent_talk.down.sql"),"utf8");
    truthy((await sql.query("SELECT 1 FROM pg_indexes WHERE indexname = 'buzzy_hive_messages_session_idx'")).length === 1);
    const before = await count("buzzy_hive_messages","hd");
    await (await getPglite()).exec(down); await (await getPglite()).exec(down);
    eq((await sql.query("SELECT 1 FROM pg_indexes WHERE indexname = 'buzzy_hive_messages_session_idx'")).length,0);
    eq(await count("buzzy_hive_messages","hd"),before);
    eq((await sql.query("SELECT 1 FROM pg_indexes WHERE indexname = 'buzzy_hive_messages_user_idx'")).length,1);
  });
  await ok("rolling 0083 back (twice is fine) drops the table and its index, and touches nothing else", async () => {
    const agentsBefore = await count("buzzy_agents", "hd");
    const down = readFileSync(join(process.cwd(), "migrations", "rollback", "0083_buzzy_hive.down.sql"), "utf8");
    await (await getPglite()).exec(down);
    await (await getPglite()).exec(down); // and again: nothing is left to do, and nothing fails
    const table = await sql.query<{ t: string | null }>("SELECT to_regclass('buzzy_hive_messages')::text AS t");
    eq(table[0]!.t, null, "the table is gone");
    const idx = await sql.query("SELECT 1 FROM pg_indexes WHERE indexname = 'buzzy_hive_messages_user_idx'");
    eq(idx.length, 0, "and its index");
    eq(await count("buzzy_agents", "hd"), agentsBefore, "agents are as they were");
    // The agents still work without the old table.
    const warn = console.warn;
    console.warn = () => {};
    try {
      eq(await hv.keepExchange(sql, "hd", {from:A,to:hv.BEEZILLA,question:"q",answer:"a",sessionId:"s"}), null);
      const r = await route("hd", "PATCH", dTeam[0]!.id, { size: "l" });
      eq(r.status, 200, "an agent can still be changed");
    } finally {
      console.warn = warn;
    }
  });

  model.close();
  console.log(`\nagent-talk: ${pass} checks passed${fail ? `, ${fail} FAILED` : ""}\n`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
