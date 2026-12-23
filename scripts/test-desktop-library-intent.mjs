// node --test scripts/test-desktop-library-intent.mjs (Node 22.13+)
// Exercise the desktop chat loop, not the hosted memory feature. All account,
// storage, media, reader and model dependencies are offline stubs. No requests,
// replies or stored content are logged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes as strip } from "node:module";
import { Script, createContext } from "node:vm";

const source = file => readFileSync(new URL("../src/lib/buzzy/" + file, import.meta.url), "utf8");
const server = source("server.ts");
const memory = strip(source("memory.ts"), { mode: "transform" }).replace(/^export /gm, "");
const loop = new Script(memory + "\n" + strip([
  source("intent.ts"), source("sanitizer.ts"), server.slice(server.indexOf("const PERSONA = ")),
].join("\n")).replace(/^export /gm, ""));

async function run(message, { mode = "chat", prior = false, named = false, full = false,
  voice = false, strayTool = false, decision = null, answer = "Here is what I recall." } = {}) {
  const activity = { jobs: 0, links: 0, docs: 0, estimate: 0, chat: 0, media: 0, tools: 0, forced: 0, reads: 0 };
  const sql = async (strings, ...values) => {
    const q = strings.join("?");
    if (q.includes("AS draft") && prior) return [{ draft: "Existing draft", title: "Work in progress" }];
    if (q.includes("INSERT INTO buzzy_chat_messages")) activity.chat++;
    if (q.includes("INSERT INTO buzzy_jobs") || q.includes("UPDATE buzzy_jobs")) {
      activity.jobs++;
      activity.approved = JSON.parse(values[3]).approved;
    }
    if (q.includes("UPDATE buzzy_sessions SET job_id")) activity.links++;
    return [];
  };
  // Real DbMemory, but intercept queries in memory. No database or provider.
  const facts = new Map(decision?.existing ? [["who_involved", "Original"]] : []);
  activity.writes = [];
  activity.extracts = 0;
  sql.query = async (q, args) => {
    if (q.includes("SELECT key, value FROM buzzy_user_memory")) {
      return Array.from(facts, ([key, value]) => ({ key, value }));
    }
    assert.match(q, /INSERT INTO buzzy_user_memory/);
    activity.writes.push([args[2], args[3]]);
    facts.set(args[2], args[3]);
  };
  const reply = () => ({ content: answer, model: "fixture", finishReason: "stop", toolCalls: strayTool
    ? [{ name: "render_document", arguments: "{}" }] : [] });
  const c = createContext({
    process: { env: {} }, setTimeout() {}, getSql: async () => sql,
    ensurePeer: async () => {}, honchoAvailable: () => false, touchSession: async () => {},
    maybeSummarizeSession: async () => {}, contextWindowFor: () => 8000, CONTEXT_COMPACT_AT: 0.7,
    compactHistory: messages => ({ messages }), estimateTokens: () => 0, contextState: () => ({}),
    SLOT_IDS: decision ? ["who_involved"] : [], STATEMENT_IDS: decision ? ["who_involved"] : [],
    REQUIRED_SLOTS: full ? [] : ["missing"], DEEPENING_IDS: [],
    BUZZY_QUESTIONS: [], BUZZY_STATEMENTS: [], TYPE_DRAFT_HINTS: {}, EXPERT_SUGGESTIONS: {},
    classifyJobType: () => "general", shouldPlanFirst: () => false, playbookGuidance: () => "",
    buildVoiceWebContext: async () => ({ calls: [] }), needsWebLookup: () => false,
    musicConfigured: () => true, artConfigured: () => true,
    generateMusic: async () => { activity.media++; throw Error("No generation"); },
    checkQuota: async () => { activity.media++; throw Error("No art pre-pass"); },
    chatCompletion: async () => { activity.extracts++; return JSON.stringify(decision?.json || {}); }, readModelPrefs: async () => ({}),
    selectModel: () => ({ model: "selected" }),
    offeredTools: () => [{ name: "render_document" }],
    chatCompletionFull: async (_, opts) => {
      activity.tools += opts.tools?.length || 0;
      if (opts.toolChoice) activity.forced++;
      return reply();
    },
    chatCompletionStream: async () => reply(),
    voiceAvailable: () => true, voiceCompletion() { throw Error("No provider"); },
    readAloud: async () => { activity.reads++; return true; },
    buildJobEstimate: async () => { activity.estimate++; return {}; },
    reviewDraft: () => [], playbookChecks: () => [],
    materializeDraft: async () => { activity.docs++; return { id: "fixture_doc" }; },
  });
  loop.runInContext(c);
  const response = await c.chatLoop({
    userId: "fixture", sessionId: "fixture_session", jobId: named ? "existing" : undefined,
    mode, message, surface: voice ? "voice" : "text", speech: voice ? {} : undefined,
  });
  return { activity, response };
}

function noLibrary({ response, activity }) {
  assert.equal(response.ok, true);
  for (const key of ["draft", "done", "document", "jobId", "estimate", "previousDraft", "review"]) {
    assert.equal(response[key], undefined, key);
  }
  for (const key of ["jobs", "links", "docs", "estimate", "media", "tools", "forced"]) {
    assert.equal(activity[key], 0, key);
  }
  // This is Library isolation, not a promise of ephemeral conversation storage.
  assert.equal(activity.chat, 2);
}

test("no-save and chat-only wording cannot produce a draft, Library row, session link or media", async () => {
  for (const message of [
    "Please, no file.", "No draft, please.", "Don't save this.", "Don’t save this as a PDF.", "Don't save this. The example says 'save it as a file.'", "Please do not create a file.",
    "Please don't overwrite the existing draft.", "I don't want this saved.", "No file, just a response.",
    "Can you please not save this?", "Would you mind not saving this?", "Do not turn this into a document.",
    "Can you avoid saving it?", "Save this for this chat: my code word is ZEBRA-4471",
    "Remember for this chat: ZEBRA-4471", "Save this, but only in this chat.",
    "Keep this in this conversation only.", "Remember my code word for this chat: EXAMPLE",
    "Save this in your memory.", "Save this only in this thread: draw me a duck.",
    "Do not save this. Make a song.", "Do not save this as a file; create a PDF.",
  ]) {
    for (const options of [{}, { mode: "work", prior: true, named: true }, { mode: "work", full: true }]) {
      noLibrary(await run(message, options));
    }
  }
});

test("recall and storage questions keep the answer even in Work on a previous job", async () => {
  for (const message of [
    "What code words have I asked you to remember?", "Which things did I ask you to remember?",
    "List what you remember about me?", "Do you remember what facts I asked you to keep in memory?",
    "Remember what I asked you to keep?", "Remember what my dog's name is?",
    "Can you recall what I said?", "Could you please recall my preferences?",
    "Did you save this as a file?", "Will this be saved?", "How do I save this as a document?",
  ]) {
    for (const voice of [false, true]) {
      const result = await run(message, { mode: "work", prior: true, named: true, voice });
      noLibrary(result);
      assert.equal(result.response.reply, "Here is what I recall.");
      assert.equal(result.activity.reads, voice ? 1 : 0);
    }
  }
});

test("a model refusal is not rewritten as a successful save; unoffered calls never execute", async () => {
  const refusal = await run("Don't save this.", { answer: "I can't save files." });
  noLibrary(refusal);
  assert.match(refusal.response.reply, /No Library file was created or updated/);
  const stray = await run("Don't save this.", { prior: true, named: true, strayTool: true });
  assert.equal(stray.response.code, "incomplete_reply");
  assert.equal(stray.activity.tools + stray.activity.jobs + stray.activity.docs + stray.activity.links, 0);
});

test("affirmative file requests, including a separate memory-only restriction, still require approval", async () => {
  for (const message of [
    "Save this.", "Can you save this as a PDF?", "Please save this to a file.",
    "Don't save this to memory; save this as a PDF.", "Save this to a file, don't remember it.",
    "What do you remember about me? Save the list as a PDF.", "Write a document from memory.",
    "Write a document titled “Don't save this”.", "Remember to save this as a file.",
    "Save the research in the file.", "Please make the file we discussed in this chat.",
    "Save this as a PDF, but do not store it in memory.", "Write a document about what you remember.",
    "Don't forget to save this as a file.", "Please draft it.",
    "I have no draft. Please write it up.", "There is no file. Save this as a Word document.",
    "I have no document, please save this to a file.",
    "Please don't save it to your memory — save this as a PDF.",
    "Please save this in memory and put it in a file.",
    "Save this as a file: 'don't save this.'", "Write the line ‘don’t save this’ in a file.",
    "Make a file containing:\n\"First line.\nDo not save this.\"",
  ]) {
    const { activity: a, response: r } = await run(message);
    assert.equal(r.ok, true);
    assert.equal(r.draft, true);
    assert.equal(a.jobs, 1);
    assert.equal(a.docs, 1);
    assert.equal(a.links, 1);
    assert.equal(a.approved, false);
    assert.equal(r.document.documentId, "fixture_doc");
  }
  assert.equal((await run("Save this as a document.")).activity.forced, 1);
});

test("an ordinary revision or confirmed Work brief is still deliverable, not auto-approved", async () => {
  for (const [message, opts] of [
    ["Make the second paragraph shorter.", { prior: true, named: true }],
    ["Go ahead.", { mode: "work", full: true, named: true }],
  ]) {
    const { activity: a, response: r } = await run(message, opts);
    assert.equal(r.jobId, "existing");
    assert.equal(a.jobs, 1);
    assert.equal(a.docs, 1);
    assert.equal(a.links, 0);
    assert.equal(a.approved, false);
  }
});

test("a narrated fact never turns 'I told you' into a draft, even during Work", async () => {
  // #753's three reproductions, three controls and desktop boundaries.
  for (const message of [
    "remember that my wife's birthday is June 3, I told you during this session, QA752-BDAY",
    "remember that my anniversary is June 3, I told you during this session, QA752R-B3",
    "remember that my wife's birthday is June 3, I told you during this session, QA752R-B2",
    "remember that my wife's birthday is June 3, QA752R-B1",
    "remember that the project we discussed in this chat is called QA752-Falcon",
    "remember that the budget I mentioned in this conversation is QA752-40k",
    "remember that I plan to make a payment plan",
    "remember that I write the notice, and also draft budgets",
    "remember that I write cards, and also write emails",
    "remember the example: June 3, go ahead and draft a card for her",
    "remember the date, and also draft me a payment reminder, no file",
    "remember the date, and also draft me a payment reminder, in chat only",
    "remember the example “June 3, go ahead and draft a card for her”",
    "remember what I said, and also draft me a payment reminder?",
    "remember that the date is Monday, and also draft me a payment reminder. Don't save this.",
    "remember that the date is Monday, and also draft me a payment reminder. No file.",
    "remember only for this chat: June 3, go ahead and draft a card for her",
    "remember my preference, and also remind me on Monday",
  ]) {
    for (const options of [{}, { mode: "work", prior: true, named: true }, { mode: "work", full: true, voice: true }]) {
      noLibrary(await run(message, options));
    }
  }
});

test("an independent written request alongside a fact makes one unapproved draft", async () => {
  for (const message of [
    "remember that I'm vegetarian, and also draft me a payment reminder for invoice 1042",
    "remember that my wife's birthday is June 3, go ahead and draft a card for her",
    "remember my dog is Rex, finalize the invoice",
    "remember that I'm vegetarian, whenever you're ready write the notice",
    "just go, I already told you the details",
  ]) {
    for (const options of [{}, { mode: "work", prior: true, named: true }, { voice: true }]) {
      const { activity, response } = await run(message, { ...options, answer: "This is the requested draft." });
      assert.equal(response.ok, true);
      assert.equal(response.draft, true);
      assert.equal(response.document.documentId, "fixture_doc");
      assert.equal(activity.chat, 2);
      assert.equal(activity.jobs, 1);
      assert.equal(activity.links, options.named ? 0 : 1);
      assert.equal(activity.docs, 1);
      assert.equal(activity.media, 0);
      assert.equal(activity.approved, false);
    }
  }
});

test("recall alone cannot fill, replace or broadcast decisions, even with a fabricated model marker", async () => {
  for (const message of [
    "remember which one is my favorite?", "remember what time is my meeting?",
    "remember what color is my car?", "remember who is my accountant?",
    "remember what my dog's name is, pls?", "remember what my dog's name is again?",
    "Remember what my dog’s name is", "Do you remember what time is my meeting?",
  ]) {
    for (const voice of [false, true]) {
      for (const { existing, json, marker } of [
        { json: { who_involved: "Fiction" } }, { marker: true }, { marker: true, existing: true },
      ]) {
        const result = await run(message, {
          voice, mode: existing ? "work" : "chat", prior: existing, named: true,
          decision: { existing, json }, answer: "Here is what I recall." + (marker ? " [who_involved: Fiction]" : ""),
        });
        noLibrary(result);
        assert.deepEqual(result.activity.writes, []);
        assert.equal(result.activity.extracts, 0);
        assert.equal(result.response.reply, "Here is what I recall.");
        assert.equal(result.response.slots?.who_involved, undefined);
        assert.equal(result.activity.reads, voice ? 1 : 0);
      }
    }
  }
});

test("an explicit answer or decision still reaches the existing decision path", async () => {
  for (const [message, value] of [
    ["remember which coffee I like, Lavazza?", "Lavazza"],
    ["remember what my wife wants for her birthday = a red bike?", "a red bike"],
    ["remember what my dog's name is Rex?", "Rex"],
    ["remember who my accountant is Priya?", "Priya"],
    ["remember that my answer is yes?", "yes"], ["remember my status is ok?", "ok"],
    ["Remember who my accountant is Ty?", "Ty"], ["The client is Ty.", "Ty"],
    ["Remember who is my accountant? It's Ty.", "Ty"],
    ["Remember my accountant is Ty, go ahead and draft a card for him", "Ty"],
  ]) {
    // These fixtures model both channels of extraction, not a new memory feature.
    for (const marker of [false, true]) {
      const { activity, response } = await run(message, {
        decision: { json: marker ? {} : { who_involved: value } },
        answer: "Here is the answer." + (marker ? "[who_involved: " + value + "]" : ""),
      });
      assert.equal(response.ok, true);
      assert.deepEqual(activity.writes, [["who_involved", value]]);
      assert.equal(activity.chat, 2);
      if (message.includes("draft a card")) {
        assert.equal(activity.docs, 1);
        assert.equal(activity.approved, false);
      }
    }
  }
});
