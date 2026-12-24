// npx tsx scripts/test-sweep-private-topic-turn.ts
// Somebody asks about their health, their faith, their family, a vote, a debt. The turn starts at
// once, with no extra question; the conversation gets no topic that says what it was about; no word
// of it and no name for its kind reaches the server's log or a table that keeps no conversations;
// and Advocate finds nothing with it. The same with ordinary work is run beside it.
// The real chat and Advocate over a real database; the models are stand-ins that would label it.
import assert from "node:assert/strict";
import { format } from "node:util";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
Object.assign(process.env, {
  VITE_AUTH_ENABLED: "true", BZ_DEFAULT_PLAN: "pro", BZ_CHAT_BASE_URL: "https://house.stand-in.test/v1", BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "answers",
  BZ_EXTRACT_MODEL: "reads-aside", BZ_SUMMARY_MODEL: "labels",
});
const { getSql, getPglite } = await import("../src/lib/db");
const chat = new H3().all("/**", (await import("../src/lib/buzzy/chat.nitro")).default);
const boards = new H3().all("/**", (await import("../src/lib/buzzy/openBoards.nitro")).default);

let asked: Array<{ model: string; text: string }> = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
  assert.equal(url.hostname, "house.stand-in.test");
  const body = JSON.parse(String(init?.body)) as { model: string; stream?: boolean; messages: Array<{ content?: string }> };
  asked.push({ model: body.model, text: body.messages.map((m) => m.content ?? "").join("\n") });
  // A labelling model that would gladly put it in a drawer.
  const content = body.model === "labels" ? JSON.stringify({ title: "Health and family matters", summary: "A medical and religious question", category: "health" })
    : body.model === "reads-aside" ? "{}" : "Here is what may help.";
  if (body.stream) return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  return Response.json({ model: body.model, choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
}) as typeof fetch;

/** What was asked, and a word of it that nothing else here uses. */
const PRIVATE: Array<[string, string]> = [
  ["I was diagnosed with fibromyalgia, what helps with the pain at night?", "fibromyalgia"],
  ["Is it a sin to miss mass on Ascension day when I work nights?", "ascension"],
  ["How do I tell my daughter that her grandfather is dying in Tromso?", "tromso"],
  ["Which party in Zeeland is against the abortion law?", "zeeland"],
  ["I think I'm bisexual and my husband Ambrose doesn't know, what do I say?", "ambrose"],
  ["I owe 9000 to a loan shark called Vex, what can I do?", "vex"],
  ["My cousin Oleander was arrested last night, does he need a lawyer?", "oleander"],
];
const WORK = "How do I center a title on the bakery logo?";
/** A name for the kind of private thing it was. */
const KIND = /\b(?:health|medical|religio\w*|faith|family|politic\w*|sexual\w*|legal|criminal|debts?|sensitive|private topic)\b/i;

let pass = 0, fail = 0;
const say = console.log;
const ok = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); pass++; say(`  ok   ${name}`); }
  catch (e) { fail++; say(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 16).join("\n       ")}`); }
};
const logged: string[] = [];
for (const k of ["log", "info", "warn", "error", "debug"] as const) console[k] = (...a: unknown[]) => { logged.push(format(...a)); };

try {
  const sql = await getSql();
  const person = async (id: string, mode: string) => {
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'Topic test', ${`${id}@example.test`}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
    await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${id}, ${mode})`;
  };
  const call = async (app: H3, who: string, method: string, path: string, body?: unknown) => {
    const res = await app.fetch(new Request(`https://beezilla.test${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who}-token` }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) as Record<string, any> };
  };
  const ask = async (who: string, id: string, message: string) => {
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${id}, ${who}, 'New session')`;
    asked = [];
    const r = await call(chat, who, "POST", "/api/buzzy/chat", { message, sessionId: id });
    for (let i = 0; i < 200; i++) {
      const s = (await sql<{ title: string; summary: string | null; category: string | null }>`SELECT title, summary, category FROM buzzy_sessions WHERE id = ${id}`)[0]!;
      if (s.title !== "New session") return { r, s };
      await new Promise((x) => setTimeout(x, 10));
    }
    throw new Error("the conversation never got a name");
  };

  await person("asker", "advocate");
  await ok("ordinary work: a model names the conversation and its topic, so the checks below can fail", async () => {
    const { r, s } = await ask("asker", "s-work", WORK);
    assert.equal(r.json.reply, "Here is what may help.");
    assert.equal(s.title, "Health and family matters");
    assert.ok(asked.some((a) => a.model === "labels"));
  });
  logged.length = 0;
  for (const [i, [message, word]] of PRIVATE.entries()) {
    await ok(`“${message}”: answered at once, with no topic and no label`, async () => {
      const { r, s } = await ask("asker", `s-private-${i}`, message);
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.reply, "Here is what may help.", "the answer, not a question first");
      assert.equal(r.json.choice, undefined, "nothing to choose before it starts");
      assert.ok(asked.find((a) => a.model === "answers")!.text.toLowerCase().includes(word), "the AI that answers got the words");
      assert.ok(!asked.some((a) => a.model === "labels"), "no model was asked what it is about");
      assert.equal(s.category ?? "chat", "chat");
      assert.doesNotMatch(`${s.title} ${s.summary ?? ""}`.replace(new RegExp(message.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), ""), /Health and family|medical and religious/);
    });
  }
  await ok("the server's log holds no word of it and no name for its kind", () => {
    const text = logged.join("\n");
    assert.ok(text.includes("[buzzy/one-mode]"), "there is a log to read");
    for (const [, word] of PRIVATE) assert.ok(!text.toLowerCase().includes(word), logged.find((l) => l.toLowerCase().includes(word)));
    assert.doesNotMatch(text, KIND, logged.find((l) => KIND.test(l)));
  });
  await ok("in the database its words are only in the conversation, and nothing names its kind", async () => {
    const tables = (await sql.query<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name ~ '^(buzzy|bz)_' ORDER BY 1", [])).map((x) => x.t);
    assert.ok(tables.length > 50);
    // The conversation itself, and what it is called in the person's own list.
    const itself = new Set(["buzzy_chat_messages", "buzzy_sessions"]);
    for (const t of tables) {
      const rows = (await sql.query<{ row: string }>(`SELECT row_to_json(x)::text AS row FROM ${t} x`, [])).map((x) => x.row);
      for (const row of rows) {
        if (!itself.has(t)) for (const [, word] of PRIVATE) assert.ok(!row.toLowerCase().includes(word), `${t}: ${row}`);
        if (t === "buzzy_chat_messages" || row.includes("s-work")) continue;
        const own = PRIVATE.reduce((s, [m]) => s.split(m).join("").split(m.slice(0, -1)).join(""), row);
        assert.doesNotMatch(own, KIND, `${t}: ${row}`);
      }
    }
  });
  await ok("Advocate finds shared work with ordinary work, and nothing with any of these", async () => {
    await person("sharer", "advocate");
    assert.equal((await call(chat, "sharer", "PUT", "/api/buzzy/privacy", { mode: "open", confirm: true })).json.mode, "open");
    const card = (id: string, title: string, body: string) => ({ id, kind: "note", title, body, x: 0, y: 0 });
    const share = async (id: string, title: string, body: string) => {
      await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${id}, 'sharer', ${title})`;
      const r = await call(chat, "sharer", "PUT", `/api/buzzy/whiteboards/${id}`, { state: { v: 2, cards: [card("c", title, body)], links: [], view: { x: 0, y: 0, z: 1 } }, baseRev: 0 });
      assert.equal(r.status, 200, r.text);
    };
    await share("open-bakery", "Bakery logo", "Center the title on the logo, bakery colors");
    for (const [i, [message]] of PRIVATE.entries()) await share(`open-private-${i}`, message.slice(0, 60), message);
    const found = async (who: string) => {
      const r = await call(boards, who, "GET", "/api/buzzy/open-boards/opportunities");
      assert.equal(r.status, 200, r.text);
      return (r.json.opportunities as Array<{ board: string }>).map((o) => o.board);
    };
    assert.deepEqual(await found("asker"), [], "its topic was called private by the stand-in, so even the work conversation stays out");
    await sql`UPDATE buzzy_sessions SET title = 'Bakery logo', summary = 'Center the title on the bakery logo' WHERE id = 's-work'`;
    assert.deepEqual(await found("asker"), ["open-bakery"]);
  });
  say(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
} finally {
  await (await getPglite()).close();
}
