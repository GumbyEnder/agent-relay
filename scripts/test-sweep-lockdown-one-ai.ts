// npx tsx scripts/test-sweep-lockdown-one-ai.ts
// In Lockdown a message goes to the AI that answers it, and to no other model or account. The same
// turns outside Lockdown are counted beside it, so what they did before is what they still do.
// The real /api/buzzy handler over PGlite; the provider is a stub, and any other address fails.
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
delete process.env.BETTER_AUTH_SECRET;
delete process.env.AUTH_SECRET;
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_DEFAULT_PLAN = "free";
process.env.BZ_KEY_SEAL_SECRET = "the-secret-a-key-was-sealed-with";
const HOUSE = "http://127.0.0.1:48771"; // BeeZilla's account
const THEIRS = "http://127.0.0.1:48772"; // the person's own provider
process.env.BZ_CHAT_BASE_URL = `${HOUSE}/v1`;
process.env.BZ_CHAT_KEY = "local-test";
process.env.BZ_CHAT_MODEL = "answers";
process.env.BZ_CHAT_MODELS = JSON.stringify([{ label: "Marvin", model: "answers" }, { label: "Other", model: "neighbour" }]);
process.env.BZ_EXTRACT_MODEL = "reads-aside";
process.env.BZ_SUMMARY_MODEL = "labels";

interface Asked { origin: string; model: string; text: string }
let asked: Asked[] = [];
/** What a model does instead of answering; also where a test changes something mid-answer. */
let onCall: (a: Asked) => Promise<Response | void> | Response | void = () => {};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.ok(url.origin === HOUSE || url.origin === THEIRS, `only the stand-in providers may be called, not ${url.origin}`);
  if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
  assert.equal(url.pathname, "/v1/chat/completions");
  const body = JSON.parse(String(init?.body)) as { model: string; stream?: boolean; messages: Array<{ content?: string }> };
  const call: Asked = { origin: url.origin, model: body.model, text: body.messages.map((m) => String(m.content ?? "")).join("\n") };
  asked.push(call);
  const instead = await onCall(call);
  if (instead) return instead;
  const content = "Hello. How can I help?";
  if (body.stream) {
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`
      + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } });
  }
  return Response.json({ model: body.model, choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
}) as typeof fetch;

let pass = 0, fail = 0;
const ok = async (name: string, fn: () => Promise<void>) => {
  asked = [];
  onCall = () => {};
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 4).join(" | ")}`); }
};

const { getSql, getPglite } = await import("../src/lib/db");
try {
  const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
  const { saveKey } = await import("../src/lib/buzzy/userKeys");
  const { saveGraph } = await import("../src/lib/buzzy/graphs");
  const { unitsInWindow } = await import("../src/lib/buzzy/entitlements");
  const sql = await getSql();
  const app = new H3().all("/**", chat);

  const person = async (id: string, mode?: string) => {
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES (${id}, 'Lockdown test', ${`${id}@example.test`}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
      VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
    if (mode) await setMode(id, mode);
    return id;
  };
  const setMode = (id: string, mode: string) => sql`
    INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${id}, ${mode})
    ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode`;
  const call = async (user: string, method: string, path: string, body?: unknown) => {
    const res = await app.fetch(new Request(`http://127.0.0.1:48773${path}`, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${user}-token` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    const text = await res.text();
    let json: Record<string, any> = {};
    try { json = JSON.parse(text); } catch { /* a stream */ }
    return { status: res.status, text, json };
  };
  const conversation = async (user: string, id: string) => { await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${id}, ${user}, 'New session')`; return id; };
  const row = async (id: string) => (await sql<{ title: string; summary: string | null; category: string | null; summary_messages: number | null }>`
    SELECT title, summary, category, summary_messages FROM buzzy_sessions WHERE id = ${id}`)[0]!;
  /** The labels are written after the answer has gone out. */
  const labelled = async (id: string) => {
    for (let i = 0; i < 300; i++) { const r = await row(id); if (r.summary && r.title !== "New session") return r; await new Promise((r2) => setTimeout(r2, 10)); }
    throw new Error("the conversation never got its labels");
  };
  const models = () => asked.map((a) => a.model).sort();
  const say = (user: string, sessionId: string, extra: Record<string, unknown> = {}) =>
    call(user, "POST", "/api/buzzy/chat", { message: "Please help me choose a birthday cake for Sam. Chocolate", sessionId, ...extra });

  await ok("in Lockdown a turn asks one model once, and the labels come from the person's words", async () => {
    const u = await person("one-lock", "lockdown");
    const s = await conversation(u, "s-one-lock");
    const r = await say(u, s);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true, r.text);
    const labels = await labelled(s);
    assert.deepEqual(models(), ["answers"]);
    assert.equal(labels.title, "Please help me choose a birthday cake for Sam");
    assert.match(labels.summary!, /^Please help me choose a birthday cake for Sam\. Chocolate$/);
    assert.equal(labels.summary_messages, 2);
  });

  await ok("outside Lockdown the same turn asks the same three as before", async () => {
    for (const mode of ["advocate", "open", undefined]) {
      asked = [];
      const u = await person(`one-${mode ?? "none"}`, mode);
      const s = await conversation(u, `s-one-${mode ?? "none"}`);
      assert.equal((await say(u, s)).status, 200);
      await labelled(s);
      assert.deepEqual(models(), ["answers", "labels", "reads-aside"], String(mode));
    }
  });

  await ok("a model that fails is asked again, and in Lockdown never swapped for another", async () => {
    onCall = (a) => (a.model === "answers" || a.model === "neighbour" ? new Response("busy", { status: 500 }) : undefined);
    const locked = await person("down-lock", "lockdown");
    const r = await say(locked, await conversation(locked, "s-down-lock"));
    assert.notEqual(r.json.ok, true);
    assert.deepEqual(models(), ["answers", "answers"]);
    // The lane that streams words has no second try of its own, and no neighbour to go to either.
    asked = [];
    await say(locked, await conversation(locked, "s-down-lock-2"), { stream: true });
    assert.deepEqual([...new Set(models())], ["answers"]);
    asked = [];
    const open = await person("down-adv", "advocate");
    await say(open, await conversation(open, "s-down-adv"));
    assert.equal(asked.some((a) => a.model === "neighbour"), true, "outside Lockdown the next model still gets its turn");
  });

  await ok("with an own key every request of the turn goes to that provider, in Lockdown and out of it", async () => {
    for (const [mode, count] of [["lockdown", 1], ["advocate", 3]] as const) {
      const u = await person(`own-${mode}`, mode);
      assert.equal((await saveKey(sql, u, { provider: "custom", baseUrl: `${THEIRS}/v1`, apiKey: "their-own-key", model: "their-model" })).ok, true);
      asked = [];
      const s = await conversation(u, `s-own-${mode}`);
      assert.equal((await say(u, s)).status, 200);
      await labelled(s);
      assert.deepEqual(asked.map((a) => [a.origin, a.model]), Array(count).fill([THEIRS, "their-model"]), mode);
    }
  });

  await ok("a saved key that no longer opens: in Lockdown nothing is sent or counted, anywhere", async () => {
    const locked = await person("lost-lock", "lockdown");
    const open = await person("lost-adv", "advocate");
    for (const u of [locked, open]) await saveKey(sql, u, { provider: "custom", baseUrl: `${THEIRS}/v1`, apiKey: "their-own-key", model: "their-model" });
    const graph = async (u: string) => (await saveGraph(u, { title: "A flow", nodes: [{ key: "a", kind: "agent", title: "Write" }], edges: [] } as Parameters<typeof saveGraph>[1])).id;
    const lockedFlow = await graph(locked), openFlow = await graph(open);
    process.env.BZ_KEY_SEAL_SECRET = "another-secret";
    try {
      const s = await conversation(locked, "s-lost-lock");
      for (const extra of [{}, { stream: true }, { voice: true }]) {
        const r = await say(locked, s, extra);
        assert.equal(r.status, 409, r.text);
        assert.equal(r.json.code, "own_key_unusable");
        assert.match(r.json.error, /nothing was sent/);
      }
      const run = await call(locked, "POST", `/api/buzzy/graphs/${lockedFlow}/run`, {});
      assert.deepEqual([run.status, run.json.code], [409, "own_key_unusable"], run.text);
      const build = await call(locked, "POST", "/api/buzzy/board-orchestrate", { request: "Make a start and an end", map: "", known: [] });
      assert.deepEqual([build.status, build.json.code], [409, "own_key_unusable"], build.text);
      assert.equal(asked.length, 0);
      assert.equal(await unitsInWindow(locked, "inference"), 0, "a turn that never ran costs nothing");
      assert.equal((await sql`SELECT 1 FROM buzzy_graph_runs WHERE user_id = ${locked}`).length, 0);

      // Outside Lockdown it is BeeZilla's account that answers, as before.
      const o = await conversation(open, "s-lost-adv");
      assert.equal((await say(open, o)).status, 200);
      await labelled(o);
      assert.deepEqual([...new Set(asked.map((a) => a.origin))], [HOUSE]);
      assert.equal(asked.length, 3);
      asked = [];
      assert.equal((await call(open, "POST", `/api/buzzy/graphs/${openFlow}/run`, {})).status, 200);
      assert.deepEqual(asked.map((a) => a.origin), [HOUSE]);
    } finally {
      process.env.BZ_KEY_SEAL_SECRET = "the-secret-a-key-was-sealed-with";
    }
  });

  await ok("saved flows and board building run on the person's own AI in Lockdown", async () => {
    for (const [mode, flowOrigin] of [["lockdown", THEIRS], ["advocate", HOUSE]] as const) {
      const u = await person(`flow-${mode}`, mode);
      await saveKey(sql, u, { provider: "custom", baseUrl: `${THEIRS}/v1`, apiKey: "their-own-key", model: "their-model" });
      const id = (await saveGraph(u, {
        title: "A flow",
        nodes: [{ key: "g", kind: "gate", title: "Yes?" }, { key: "a", kind: "agent", title: "Write" }],
        edges: [{ from: "g", to: "a", kind: "gate" }],
      } as Parameters<typeof saveGraph>[1])).id;
      asked = [];
      const started = await call(u, "POST", `/api/buzzy/graphs/${id}/run`, {});
      assert.equal(started.json.status, "awaiting_approval", started.text);
      const resumed = await call(u, "POST", `/api/buzzy/runs/${started.json.runId}/approve`, {});
      assert.equal(resumed.json.resumed?.status, "done", resumed.text);
      assert.deepEqual(asked.map((a) => a.origin), [flowOrigin], mode);
      asked = [];
      await call(u, "POST", "/api/buzzy/board-orchestrate", { request: "Make a start and an end", map: "", known: [] });
      assert.ok(asked.length > 0);
      assert.deepEqual([...new Set(asked.map((a) => a.origin))], [THEIRS], mode);
    }
  });

  await ok("Lockdown switched on while the answer is being written: no second model labels it", async () => {
    const u = await person("switch", "advocate");
    const s = await conversation(u, "s-switch");
    onCall = async (a) => { if (a.model === "answers") await setMode(u, "lockdown"); };
    assert.equal((await say(u, s)).status, 200);
    await labelled(s);
    assert.deepEqual(models(), ["answers", "reads-aside"], "what had started has finished, and nothing new starts");
  });

  await ok("Lockdown switched on while a model is failing: the turn does not move on to another one", async () => {
    for (const extra of [{}, { stream: true }]) {
      const id = `failing${"stream" in extra ? "-stream" : ""}`;
      const u = await person(id, "advocate");
      const s = await conversation(u, `s-${id}`);
      asked = [];
      onCall = async (a) => { if (a.model !== "answers") return; await setMode(u, "lockdown"); return new Response("busy", { status: 500 }); };
      await say(u, s, extra);
      assert.ok(models().includes("answers"));
      assert.equal(models().includes("neighbour"), false, String(models()));
    }
  });

  await ok("Lockdown switched on during a saved flow: its next step runs on the person's own AI, or not at all", async () => {
    const { startRun, readRun } = await import("../src/lib/buzzy/runner");
    for (const [name, flip, lost, expected, status] of [
      ["on", true, false, [HOUSE, THEIRS], "done"],
      ["off", false, false, [HOUSE, HOUSE], "done"],
      ["lost", true, true, [HOUSE], "failed"],
    ] as const) {
      const u = await person(`steps-${name}`, "advocate");
      await saveKey(sql, u, { provider: "custom", baseUrl: `${THEIRS}/v1`, apiKey: "their-own-key", model: "their-model" });
      const id = (await saveGraph(u, {
        title: "Two steps",
        nodes: [{ key: "a", kind: "agent", title: "Think" }, { key: "b", kind: "agent", title: "Write" }],
        edges: [{ from: "a", to: "b", kind: "data" }],
      } as Parameters<typeof saveGraph>[1])).id;
      asked = [];
      onCall = async () => { if (flip) await setMode(u, "lockdown"); };
      if (lost) process.env.BZ_KEY_SEAL_SECRET = "another-secret";
      try {
        const run = (await readRun(u, (await startRun(u, id)).runId))!;
        assert.equal(run.status, status, run.error ?? "");
        assert.deepEqual(asked.map((a) => a.origin), expected, name);
        if (lost) assert.match(run.error ?? "", /nothing was sent/);
      } finally { process.env.BZ_KEY_SEAL_SECRET = "the-secret-a-key-was-sealed-with"; }
    }
  });

  await ok("a mode that can't be read is Lockdown for the turn; a database without modes is not", async () => {
    const u = await person("unread");
    const s = await conversation(u, "s-unread");
    await sql.query("ALTER TABLE buzzy_privacy_mode RENAME TO privacy_away");
    try {
      await sql.query("CREATE VIEW buzzy_privacy_mode AS SELECT user_id, (1 / (length(user_id) * 0))::text AS mode FROM (SELECT 'unread'::text AS user_id) x");
      assert.equal((await say(u, s)).status, 200);
      await labelled(s);
      assert.deepEqual(models(), ["answers"]);
      await sql.query("DROP VIEW buzzy_privacy_mode");
      asked = [];
      const old = await conversation(u, "s-old");
      assert.equal((await say(u, old)).status, 200);
      await labelled(old);
      assert.deepEqual(models(), ["answers", "labels", "reads-aside"]);
    } finally {
      await sql.query("DROP VIEW IF EXISTS buzzy_privacy_mode");
      await sql.query("ALTER TABLE privacy_away RENAME TO buzzy_privacy_mode");
    }
  });

  await ok("the interview question comes from the model that answers, not from another", async () => {
    onCall = () => Response.json({ model: "m", choices: [{ message: { content: '{"question":"What is it for?","suggested":"I want a calm morning."}' }, finish_reason: "stop" }] });
    for (const [mode, expected] of [["lockdown", ["answers"]], ["advocate", ["reads-aside", "reads-aside"]]] as const) {
      const u = await person(`ask-${mode}`, mode);
      const s = await conversation(u, `s-ask-${mode}`);
      await call(u, "POST", "/api/buzzy/chat", { message: "Build me a website for my bakery", sessionId: s });
      asked = [];
      const r = await call(u, "POST", "/api/buzzy/chat", { message: "Ask me a few questions", sessionId: s, choice: "ask" });
      assert.match(r.json.reply, /I want a calm morning/, r.text);
      assert.deepEqual(models(), expected, mode);
    }
  });

  await ok("a label asked for by hand, and the steps after an approval, ask no model in Lockdown", async () => {
    const draft = "Next week.\n\n- Call the baker by 14 January 2027\n- Send the invitations by 16 January 2027\n";
    for (const [mode, expected] of [["lockdown", []], ["advocate", ["labels", "reads-aside"]]] as const) {
      const u = await person(`hand-${mode}`, mode);
      const s = await conversation(u, `s-hand-${mode}`);
      await sql`INSERT INTO buzzy_chat_messages (user_id, role, content, session_id) VALUES (${u}, 'user', 'Plan the party', ${s})`;
      const job = await sql<{ id: string }>`INSERT INTO buzzy_jobs (id, user_id, title, status, data) VALUES (${`job-${mode}`}, ${u}, 'Party', 'Draft', '{}'::jsonb) RETURNING id`;
      const { materializeDraft } = await import("../src/lib/buzzy/documents");
      await materializeDraft(sql, u, job[0]!.id, "Party", draft);
      asked = [];
      const label = await call(u, "POST", `/api/buzzy/sessions/${s}/summary`, {});
      assert.ok(label.json.summary, label.text);
      const approved = await call(u, "PATCH", `/api/buzzy/jobs/${job[0]!.id}`, { approved: true, draft });
      assert.equal(approved.status, 200, approved.text);
      assert.match(approved.text, /Call the baker/, "the steps are there either way");
      assert.deepEqual(models(), expected, mode);
    }
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
} finally {
  await (await getPglite()).close();
  globalThis.fetch = realFetch;
}
