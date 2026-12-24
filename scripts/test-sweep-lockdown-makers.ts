// npx tsx scripts/test-sweep-lockdown-makers.ts
// Makers, links and work already under way keep Lockdown: music on every door, a running video book,
// a document link made earlier, reading a website, and a tool asked for after the switch. Each is
// shown working outside Lockdown too. Real handlers over PGlite; every outside address is a stub.
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
delete process.env.BZ_MUSIC_VIA_GATEWAY;
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_DEFAULT_PLAN = "pro";
process.env.BZ_ELEVEN_KEY = "local-test";
process.env.BZ_BRAVE_KEY = "local-test";
process.env.BZ_INFERENCE_SIGNING_KEY = "local-only-signing-key-for-tests";
const HOUSE = "http://127.0.0.1:48781";
process.env.BZ_CHAT_BASE_URL = `${HOUSE}/v1`;
process.env.BZ_CHAT_KEY = "local-test";
process.env.BZ_CHAT_MODEL = "answers";
process.env.BZ_EXTRACT_MODEL = "answers";
process.env.BZ_SUMMARY_MODEL = "answers";
process.env.BZ_VB_MODE_RETRY_MS = "1500";

interface Body { stream?: boolean; messages: Array<{ role: string; content?: string }>; tools?: unknown[] }
let modelCalls: Body[] = [];
let outside: string[] = [];
let answer: (b: Body) => Promise<Record<string, unknown> | string> | Record<string, unknown> | string = () => "Fine.";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== HOUSE) {
    outside.push(url.origin);
    if (url.hostname === "api.elevenlabs.io") return new Response("a stand-in track", { headers: { "content-type": "audio/mpeg" } });
    return Response.json({ web: { results: [] } });
  }
  if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
  const body = JSON.parse(String(init?.body)) as Body;
  modelCalls.push(body);
  const said = await answer(body);
  const message = typeof said === "string" ? { role: "assistant", content: said } : said;
  if (body.stream) {
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: message.content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } });
  }
  return Response.json({ model: "answers", choices: [{ message, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
}) as typeof fetch;

let pass = 0, fail = 0;
const ok = async (name: string, fn: () => Promise<void>) => {
  modelCalls = []; outside = []; answer = () => "Fine.";
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 14).join(" | ")}`); }
};

const { getSql, getPglite } = await import("../src/lib/db");
try {
  const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
  const studio = (await import("../src/lib/buzzy/studio.nitro")).default;
  const gateway = (await import("../src/lib/music-gateway.nitro")).default;
  const books = await import("../src/lib/buzzy/videoBookJob");
  const { mintInferenceToken } = await import("../src/lib/buzzy/inferenceToken");
  const { materializeDraft, setDocumentAcceptance } = await import("../src/lib/buzzy/documents");
  const { gatedMusic } = await import("../src/lib/buzzy/music");
  const sql = await getSql();
  const apps = { chat: new H3().all("/**", chat), studio: new H3().all("/**", studio), gateway: new H3().all("/**", gateway) };

  const setMode = (id: string, mode: string) => sql`
    INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${id}, ${mode})
    ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode`;
  const person = async (id: string, mode: string) => {
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES (${id}, 'Lockdown test', ${`${id}@example.test`}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
      VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
    await setMode(id, mode);
    return id;
  };
  const call = async (app: keyof typeof apps, token: string | null, method: string, path: string, body?: unknown) => {
    const res = await apps[app].fetch(new Request(`http://127.0.0.1:48782${path}`, {
      method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    const text = await res.text();
    let json: Record<string, any> = {};
    try { json = JSON.parse(text); } catch { /* sound */ }
    return { status: res.status, text, json };
  };

  await ok("music is refused at every door in Lockdown, with nothing reserved and nothing asked", async () => {
    const u = await person("music", "lockdown");
    await sql`INSERT INTO buzzy_jobs (id, user_id, title, data) VALUES ('music-track', ${u}, 'Track', '{"music":{"prompt":"Instrumental","seconds":20}}'::jsonb)`;
    const token = mintInferenceToken({ userId: u, scope: "music" }).token!;
    const doors = () => Promise.all([
      call("chat", `${u}-token`, "POST", "/api/buzzy/music", { prompt: "A short tune", seconds: 20 }),
      call("studio", `${u}-token`, "POST", "/api/buzzy/studio", { jobId: "music-track", action: "render" }),
      call("gateway", token, "POST", "/api/inference/music", { prompt: "A short tune", seconds: 20 }),
    ]);
    for (const r of await doors()) assert.deepEqual([r.status, r.json.code], [403, "lockdown"], r.text);
    assert.equal((await gatedMusic(u, "A short tune")).uncharged, true);
    assert.deepEqual(outside, []);
    assert.equal((await sql`SELECT 1 FROM bz_usage WHERE user_id = ${u}`).length, 0);
    await setMode(u, "advocate");
    for (const r of await doors()) assert.equal(r.status, 200, r.text);
    assert.equal(outside.length, 3);
  });

  await ok("a website is not opened for a business card, or to read, in Lockdown", async () => {
    const u = await person("site", "lockdown");
    const doors = () => Promise.all([
      call("chat", `${u}-token`, "POST", "/api/buzzy/companies/from-website", { url: "http://127.0.0.1/" }),
      call("chat", `${u}-token`, "GET", "/api/buzzy/read?url=" + encodeURIComponent("http://127.0.0.1/")),
    ]);
    for (const r of await doors()) assert.deepEqual([r.status, r.json.code], [403, "lockdown"], r.text);
    await setMode(u, "advocate");
    for (const r of await doors()) assert.notEqual(r.json.code, "lockdown", "outside Lockdown it is the address that is judged");
  });

  await ok("a document link made earlier pauses in Lockdown and answers again afterwards", async () => {
    const u = await person("links", "advocate");
    await sql`INSERT INTO buzzy_jobs (id, user_id, title, data) VALUES ('links-job', ${u}, 'Letter', '{}'::jsonb)`;
    await materializeDraft(sql, u, "links-job", "Letter", "Dear neighbours, the road is closed on Friday.");
    assert.equal((await setDocumentAcceptance(sql, u, "links-job", true, null)).ok, true);
    const doc = (await sql<{ id: string }>`SELECT id FROM buzzy_documents WHERE user_id = ${u}`)[0]!.id;
    const made = await call("chat", `${u}-token`, "POST", `/api/buzzy/documents/${doc}/share`, {});
    assert.equal(made.status, 201, made.text);
    const open = () => call("chat", null, "GET", `/api/buzzy/shared/${made.json.share.token}`);
    assert.match((await open()).json.content, /road is closed/);
    await setMode(u, "lockdown");
    const paused = await open();
    assert.deepEqual([paused.status, paused.json.code], [410, "link_paused"], paused.text);
    assert.doesNotMatch(paused.text, /road is closed|Letter/);
    // A mode that can't be read never lets the text out either.
    await sql.query("ALTER TABLE buzzy_privacy_mode RENAME COLUMN mode TO mode_away");
    try { assert.equal((await open()).status, 410); }
    finally { await sql.query("ALTER TABLE buzzy_privacy_mode RENAME COLUMN mode_away TO mode"); }
    await setMode(u, "advocate");
    assert.equal((await open()).status, 200);
    assert.equal((await sql`SELECT 1 FROM buzzy_share_links WHERE user_id = ${u} AND revoked_at IS NOT NULL`).length, 0);
  });

  /** A book with one finished scene and a note waiting: its next two steps are the note, then the finish. */
  const book = async (id: string, user: string) => {
    const data = {
      v: 1,
      brief: { idea: "A quiet harbour", title: "The harbour", subtitle: "", audience: "everyone", purpose: "", minutes: 1, format: "audiobook", language: "English", source: { kind: "original", name: "" } },
      pillars: { brand: "", palette: [], look: "", feel: "", emotion: "", writing: "", music: "", era: "", rules: [] },
      cast: [], questions: [], researched: true, deepResearched: true,
      scenes: [{ n: 1, title: "Morning", summary: "Boats go out.", state: "done", beats: [], shots: [], cast: [], seconds: 10 }],
      research: { notes: ["n"], sources: [], searches: 1 },
      spend: { pictures: 0, looks: 0, voiceSeconds: 0, musicSeconds: 0, clipSeconds: 0, searches: 0, planningCalls: 0 },
      written: {}, log: [], inbox: [{ at: new Date().toISOString(), words: "Make the harbour sound calm" }],
    };
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${`s-${id}`}, ${user}, 'Harbour')`;
    await sql`INSERT INTO buzzy_video_books (id, user_id, session_id, title, status, stage, budget_cents, data)
      VALUES (${id}, ${user}, ${`s-${id}`}, 'The harbour', 'running', 'plan', 1000, ${JSON.stringify(data)}::jsonb)`;
  };
  const state = async (id: string) => { const b = (await books.getBook(sql, id))!; return [b.status, b.held_for]; };

  await ok("a running video book stops at the end of its step when Lockdown comes on, and goes on after it", async () => {
    const u = await person("book", "advocate");
    await book("vb_lockdown1", u);
    answer = async () => { await setMode(u, "lockdown"); return '{"say":"calmer"}'; };
    books.kick("vb_lockdown1");
    await books.settled("vb_lockdown1");
    assert.deepEqual(await state("vb_lockdown1"), ["held", "lockdown"]);
    assert.equal(modelCalls.length, 1, "the step under way finished; no other began");
    const held = (await books.getBook(sql, "vb_lockdown1"))!;
    assert.equal(held.data.inbox.length, 0, "what the step did is kept");
    assert.match(books.statusLine(held), /paused while Lockdown is on/);
    assert.equal(held.resume_at, null, "Lockdown has no end time");

    await books.resumeBooks(sql, u);
    await books.settled("vb_lockdown1");
    assert.deepEqual(await state("vb_lockdown1"), ["held", "lockdown"], "still in Lockdown");

    await sql`UPDATE buzzy_video_books SET updated_at = now() - interval '40 days' WHERE id = 'vb_lockdown1'`;
    await setMode(u, "advocate");
    await books.resumeBooks(sql, u);
    await books.settled("vb_lockdown1");
    assert.deepEqual(await state("vb_lockdown1"), ["done", null], "a long Lockdown does not lose the book");
  });

  await ok("a book started or pressed on in Lockdown does nothing, a stop stays a stop, and outside it a book runs through", async () => {
    const u = await person("book2", "lockdown");
    await book("vb_lockdown2", u);
    books.kick("vb_lockdown2");
    await books.settled("vb_lockdown2");
    assert.deepEqual([await state("vb_lockdown2"), modelCalls.length], [["held", "lockdown"], 0]);
    await sql`UPDATE buzzy_video_books SET status = 'stopped' WHERE id = 'vb_lockdown2'`;
    await setMode(u, "advocate");
    await books.resumeBooks(sql, u);
    await books.settled("vb_lockdown2");
    assert.equal((await state("vb_lockdown2"))[0], "stopped");
    await book("vb_lockdown3", u);
    answer = () => '{"say":"calmer"}';
    books.kick("vb_lockdown3");
    await books.settled("vb_lockdown3");
    assert.deepEqual([await state("vb_lockdown3"), modelCalls.length], [["done", null], 1]);
  });

  await ok("a mode that can't be read holds a book for a moment only: it looks again by itself", async () => {
    const u = await person("book4", "advocate");
    await book("vb_lockdown4", u);
    answer = async () => { await sql.query("ALTER TABLE buzzy_privacy_mode RENAME COLUMN mode TO mode_away"); return '{"say":"calmer"}'; };
    let away = true;
    try {
      books.kick("vb_lockdown4");
      await books.settled("vb_lockdown4");
      const held = (await books.getBook(sql, "vb_lockdown4"))!;
      assert.deepEqual([held.status, held.held_for, modelCalls.length], ["held", "lockdown", 1], "nothing new starts meanwhile");
      assert.ok(held.resume_at, "it has a time to look again");
      assert.match(books.statusLine(held), /couldn't check your privacy mode/);
      assert.doesNotMatch(books.statusLine(held), /Lockdown/);
      await sql.query("ALTER TABLE buzzy_privacy_mode RENAME COLUMN mode_away TO mode");
      away = false;
      for (let i = 0; i < 100 && (await state("vb_lockdown4"))[0] !== "done"; i++) await new Promise((r) => setTimeout(r, 100));
      await books.settled("vb_lockdown4");
      assert.deepEqual(await state("vb_lockdown4"), ["done", null], "nobody opened the book, and it went on");
    } finally {
      if (away) await sql.query("ALTER TABLE buzzy_privacy_mode RENAME COLUMN mode_away TO mode");
    }
  });

  await ok("a tool that reaches out, asked for after Lockdown came on, is refused; before, it runs", async () => {
    for (const flip of [true, false]) {
      const u = await person(`tool-${flip}`, "advocate");
      await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${`s-tool-${flip}`}, ${u}, 'New session')`;
      modelCalls = [];
      let before = -1;
      answer = async (b) => {
        if (!b.tools?.length || b.messages.some((m) => m.role === "tool")) return "Done.";
        if (flip) await setMode(u, "lockdown");
        before = outside.length;
        return { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "web_search", arguments: '{"query":"harbour opening hours"}' } }] };
      };
      const r = await call("chat", `${u}-token`, "POST", "/api/buzzy/chat", { message: "Write me a one page document about the harbour, and look its opening hours up on the web", sessionId: `s-tool-${flip}` });
      assert.equal(r.status, 200, r.text);
      assert.ok(before >= 0, "the turn offered its tools");
      const told = modelCalls.flatMap((c) => c.messages).filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n");
      if (flip) {
        assert.match(told, /web_search is off in Lockdown/);
        assert.equal(outside.length, before, "nothing went out after the switch");
      } else {
        assert.doesNotMatch(told, /Lockdown/);
        assert.ok(outside.length > before, "the search went out");
      }
    }
  });

  await ok("a web step of a flow is refused when Lockdown came on during an earlier step", async () => {
    const { startRun, readRun } = await import("../src/lib/buzzy/runner");
    const { saveGraph } = await import("../src/lib/buzzy/graphs");
    for (const flip of [true, false]) {
      const u = await person(`flow-${flip}`, "advocate");
      const id = (await saveGraph(u, {
        title: "Look it up",
        nodes: [{ key: "a", kind: "agent", title: "Think" }, { key: "w", kind: "tool", title: "Search", config: { tool: "web_search", args: { query: "harbour" } } }],
        edges: [{ from: "a", to: "w", kind: "data" }],
      } as Parameters<typeof saveGraph>[1])).id;
      outside = [];
      answer = async () => { if (flip) await setMode(u, "lockdown"); return "A thought."; };
      const run = (await readRun(u, (await startRun(u, id)).runId))!;
      if (flip) {
        assert.equal(run.status, "failed");
        assert.match(run.error ?? "", /privacy is set to Lockdown/);
        assert.deepEqual(outside, []);
      } else assert.ok(outside.length > 0, run.error ?? "");
    }
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
} finally {
  await (await getPglite()).close();
  globalThis.fetch = realFetch;
}
