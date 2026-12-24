// npx tsx scripts/test-sweep-no-library-work.ts
// "Just chat", "don't save this" and "no file" keep a turn out of the Library, on the website and in
// the app; a fact to remember with "finalize" after it is a fact, not a draft. First the words alone,
// then whole turns over PGlite with a stand-in model. Every outside address is a stub.
import assert from "node:assert/strict";

delete process.env.DATABASE_URL;
delete process.env.BZ_RUNTIME;
delete process.env.BZ_MUSIC_VIA_GATEWAY;
process.env.BZ_DEFAULT_PLAN = "pro";
process.env.BZ_ELEVEN_KEY = "local-test";
const HOUSE = "http://127.0.0.1:48781";
process.env.BZ_CHAT_BASE_URL = `${HOUSE}/v1`;
process.env.BZ_CHAT_KEY = "local-test";
process.env.BZ_CHAT_MODEL = "answers";
process.env.BZ_EXTRACT_MODEL = "answers";
process.env.BZ_SUMMARY_MODEL = "answers";

interface Body { stream?: boolean; messages: Array<{ role: string; content?: string }>; tools?: unknown[] }
let modelCalls: Body[] = [];
let outside: string[] = [];
const ANSWER = "Here is what I can say about that.";
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== HOUSE) {
    outside.push(url.hostname);
    if (url.hostname === "api.elevenlabs.io") return new Response("a stand-in track", { headers: { "content-type": "audio/mpeg" } });
    return Response.json({ web: { results: [] } });
  }
  if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
  const body = JSON.parse(String(init?.body)) as Body;
  modelCalls.push(body);
  if (body.stream) {
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: ANSWER }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } });
  }
  return Response.json({ model: "answers", choices: [{ message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
}) as typeof fetch;

let pass = 0, fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 6).join(" | ")}`); }
};

// ── What was said ───────────────────────────────────────────────────────────
/** Said to BeeZilla: nothing of this goes to the Library. */
const TOLD = [
  "Please, no file.", "No draft, please.", "Don't save this.", "Don’t save this as a PDF.",
  "Don't save this. The example says 'save it as a file.'", "Please do not create a file.",
  "Please don't overwrite the existing draft.", "I don't want this saved.", "No file, just a response.",
  "Can you please not save this?", "Would you mind not saving this?", "Do not turn this into a document.",
  "Can you avoid saving it?", "Save this for this chat: my code word is ZEBRA-4471",
  "Remember for this chat: ZEBRA-4471", "Save this, but only in this chat.", "Keep this in this conversation only.",
  "Save this only in this thread: draw me a duck.", "Do not save this. Make a song.",
  "Do not save this as a file; create a PDF.", "Draft the brief now, but don't make a file.",
  "Let's just chat.", "Just chat with me about my song idea.", "Can we just talk about my dog?", "Answer in chat only.",
  "remember the date, and also draft me a payment reminder, no file",
  "remember the date, and also draft me a payment reminder, in chat only",
  "remember that the date is Monday, and also draft me a payment reminder. Don't save this.",
  "remember that the date is Monday, and also draft me a payment reminder. No file.",
  "remember only for this chat: June 3, go ahead and draft a card for her",
  "Remember my dog is Rex. Don't make a file. Finalize.",
  "Remember my dog is Rex and go ahead and draft a card for her. Don't make a file",
];
/** A saving word with no order for a file in it. */
const NO_ASK = ["Did you save this as a file?", "Will this be saved?", "How do I save this as a document?", "Save this in your memory."];
/** Orders for a file, whatever else the message says about saving. */
const ORDERS = [
  "Can you save this as a PDF?", "Please save this to a file.", "Don't save this to memory; save this as a PDF.",
  "Save this to a file, don't remember it.", "What do you remember about me? Save the list as a PDF.",
  "Write a document from memory.", "Write a document titled “Don't save this”.", "Save the research in the file.",
  "Please make the file we discussed in this chat.", "Don't forget to save this as a file.", "Please draft it.",
  "I have no draft. Please write it up.", "There is no file. Save this as a Word document.",
  "I have no document, please save this to a file.", "Please don't save it to your memory — save this as a PDF.",
  "Please save this in memory and put it in a file.", "Save this as a file: 'don't save this.'",
  "Write the line ‘don’t save this’ in a file.", "Make a file containing:\n\"First line.\nDo not save this.\"",
  "Draft the brief now.", "Go ahead.",
];
/** Words about saving or files that are neither: read as they always were. */
const NOT_A_REFUSAL = [
  "Don't make the document longer than a page.", "Don't put my address in the document.", "Don't keep it too formal.",
  "Don't change the tone of the draft, just fix the typos.", "Tell Sam not to save it.",
  "Write a policy that staff must not save passwords", "Write a notice: don't keep it open after 6",
  "Write a report about a bug that happens only in chat", "Use a formal tone only for this conversation and write the letter",
  "Not a PDF, a Word file please", "Don't save it as a PDF, save it as a Word file", "Make me a spreadsheet, not a document",
  "I don't want a document, draw me a duck", "No draft, just write the letter", "Is it possible to save this as a PDF?",
  "Just talk to Sam and write the email", "Did you save it? If not, save it now",
];

const intent = await import("../src/lib/buzzy/intent");
const { extractRememberedFact } = await import("../src/lib/buzzy/remember");
const said = (list: string[], want: "told" | "no-ask" | null) =>
  assert.deepEqual(list.filter((m) => intent.refusesFile(m) !== want), [], `not read as ${want}`);

await ok("a refusal, a question about saving and an order for a file are told apart", () => {
  said(TOLD, "told");
  said(NO_ASK, "no-ask");
  said(ORDERS, null);
  said(NOT_A_REFUSAL, null);
});

await ok("how short it should be is not a brief", () => {
  assert.equal(intent.isDraftRequest("Make it brief."), false);
  assert.equal(intent.isDraftRequest("Draft the brief now."), true);
  assert.equal(intent.isDraftRequest("Write a research brief on bus access."), true);
});

await ok("\"don't save this\" and \"save this as a PDF\" keep no fact in Memory; a real fact still lands", () => {
  for (const m of ["Don't save this. Make a song.", "Do not save this: my rate is $85", "Don't remember that my rate is $85",
    "Can you save this as a PDF?", "Please save this to a file."]) assert.equal(extractRememberedFact(m), null, m);
  for (const [m, value] of [
    ["save this: my tax year ends in March", "my tax year ends in March"],
    ["Save this in your memory: my rate is $85", "my rate is $85"],
    ["Don't save this. Remember that my dog is Rex", "my dog is Rex"],
  ] as const) assert.deepEqual(extractRememberedFact(m), { ok: true, kind: "save_request", value }, m);
});

// ── Whole turns ─────────────────────────────────────────────────────────────
const { getSql } = await import("../src/lib/db");
const { chatLoop } = await import("../src/lib/buzzy/server");
const { NO_FILE_NOTE } = await import("../src/lib/buzzy/oneMode");
const sql = await getSql();
const DRAFT = "Dear neighbours, the road is closed.";
let n = 0;

type Extra = Partial<Parameters<typeof chatLoop>[0]>;
async function start(draftOnFile: boolean) {
  const user = `nofile_${++n}`, session = `s_${user}`, job = draftOnFile ? `j_${user}` : null;
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    VALUES (${user}, 'No file test', ${`${user}@example.test`}, true, now(), now())`;
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${session}, ${user}, 'New session')`;
  if (job) await sql`INSERT INTO buzzy_jobs (id, user_id, title, status, data)
    VALUES (${job}, ${user}, 'Letter', 'Draft ready', ${JSON.stringify({ draft: DRAFT, approved: true })}::jsonb)`;
  return { user, session, job };
}
async function turn(who: Awaited<ReturnType<typeof start>>, message: string, extra: Extra = {}) {
  modelCalls = []; outside = [];
  const reply = await chatLoop({ userId: who.user, jobId: who.job, sessionId: who.session, message, surface: "text", ...extra });
  const jobs = await sql<{ id: string; data: { draft?: string; approved?: boolean } }>`SELECT id, data FROM buzzy_jobs WHERE user_id = ${who.user}`;
  const linked = (await sql<{ job_id: string | null }>`SELECT job_id FROM buzzy_sessions WHERE id = ${who.session}`)[0]!.job_id;
  return {
    reply,
    linked,
    made: {
      jobs: jobs.filter((j) => j.id !== who.job).length,
      draftChanged: jobs.some((j) => j.id === who.job && (j.data.draft !== DRAFT || j.data.approved !== true)),
      docs: (await sql`SELECT id FROM buzzy_documents WHERE user_id = ${who.user}`).length,
      assets: (await sql`SELECT id FROM buzzy_assets WHERE user_id = ${who.user}`).length,
      outside: outside.length,
    },
    said: (await sql`SELECT id FROM buzzy_chat_messages WHERE user_id = ${who.user}`).length,
  };
}
const NOTHING = { jobs: 0, draftChanged: false, docs: 0, assets: 0, outside: 0 };
const nothing = (t: Awaited<ReturnType<typeof turn>>, why: string) => {
  assert.equal(t.reply.ok, true, why);
  assert.deepEqual(t.made, NOTHING, why);
  assert.equal(t.linked, null, why);
  for (const key of ["draft", "done", "document", "estimate", "review", "previousDraft"] as const) assert.equal(t.reply[key], undefined, `${key}: ${why}`);
};

for (const runtime of ["website", "app"] as const) {
  if (runtime === "app") process.env.BZ_RUNTIME = "local"; else delete process.env.BZ_RUNTIME;

  await ok(`${runtime}: told no file, a turn makes no draft, row, link, picture or track, with or without a draft on file`, async () => {
    for (const m of [...TOLD, ...NO_ASK]) for (const onFile of [false, true]) {
      const t = await turn(await start(onFile), m);
      nothing(t, m);
      assert.equal(t.said, 2, "the conversation is still kept");
      if (intent.refusesFile(m) !== "told") continue;
      assert.equal(modelCalls.some((c) => c.tools?.length), false, `a maker was offered: ${m}`);
      const main = modelCalls.map((c) => String(c.messages[0]?.content)).sort((a, b) => b.length - a.length)[0]!;
      assert.ok(main.includes(NO_FILE_NOTE), `the model was not told: ${m}`);
    }
  });

  await ok(`${runtime}: an order for a file still makes one, waiting for a yes`, async () => {
    for (const m of ORDERS) for (const onFile of [false, true]) {
      const who = await start(onFile);
      const t = await turn(who, m);
      assert.equal(t.reply.draft, true, m);
      assert.equal(t.made.docs, 1, m);
      assert.equal(onFile ? t.made.draftChanged : t.made.jobs === 1, true, m);
      const data = (await sql<{ data: { approved?: boolean } }>`SELECT data FROM buzzy_jobs WHERE user_id = ${who.user}`)[0]!.data;
      assert.equal(data.approved, false, m);
    }
    const edit = await turn(await start(true), "Make the second paragraph shorter.");
    assert.deepEqual([edit.reply.draft, edit.made.draftChanged], [true, true]);
    const song = await turn(await start(false), "Make a song about rain");
    assert.deepEqual([song.made.outside, song.made.assets], [1, 1], "a song still gets made");
  });
}
delete process.env.BZ_RUNTIME;

await ok("a fact with only a finishing word after it is kept, and opens no draft", async () => {
  for (const m of ["Remember my dog is Rex. Finalize.", "Remember my dog is Rex. Write it up.", "Remember my dog is Rex, go ahead.",
    "Remember I plan to draft a card for her.", "Remember that the sign said “Finalize.”",
    "remember that my wife's birthday is June 3, I told you during this session, party at noon"]) {
    const who = await start(false);
    nothing(await turn(who, m), m);
    assert.equal((await sql`SELECT key FROM buzzy_user_memory WHERE user_id = ${who.user} AND key LIKE 'remembered:%'`).length, 1, m);
  }
  for (const m of ["Remember my dog is Rex and go ahead and draft a card for her.", "Remember my dog is Rex then go ahead and write a card for her.",
    "Remember my dog is Rex. Go ahead and draft a card for her.", "Remember my dog is Rex and finalize the invoice."]) {
    assert.equal((await turn(await start(false), m)).reply.draft, true, m);
  }
  // With a draft on file, the same word answers it.
  assert.equal((await turn(await start(true), "Remember my dog is Rex. Finalize.")).reply.draft, true);
});

await ok("\"no file\" said before the questions still holds when they say just go, until they ask for the file", async () => {
  const ask = "Draft me a payment reminder for invoice 1042, no file";
  const go: Extra = { choice: "go", execute: true };
  const who = await start(false);
  assert.ok((await turn(who, ask)).reply.choice, "it offers questions first");
  nothing(await turn(who, "Just go for it", go), "just go");
  const other = await start(false);
  await turn(other, ask);
  assert.equal((await turn(other, "Just go for it, and save it as a PDF", go)).reply.draft, true);
  const plain = await start(false);
  await turn(plain, ask.replace(", no file", ""));
  assert.equal((await turn(plain, "Just go for it", go)).reply.draft, true, "without those words it is a draft");
});

console.log(`\nno library work: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
