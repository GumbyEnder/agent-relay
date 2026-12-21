// The opener is the first thing the conversation says (#624).
//
// Found in the signed-in #619 QA: a fresh conversation showed "I'm BeeZilla. Describe the job…"
// *below* the first real reply. restoreTranscript() falls through to the opener when there is no
// usable transcript, and it appended that opener unconditionally — so when a real turn had already
// landed (a reply that beat the transcript request, or a transcript that timed out after one did)
// the canned line was pushed after it.
//
// A guard that needs no browser, so CI can run it. It slices the real restoreTranscript() out of
// public/buzzy/talk.html and runs it in a vm against a stub chatState, because the defect is in the
// function's ordering, not in the rendering.
//
//   usage: node scripts/test-talk-opener-first.mjs [path-to-talk.html]
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "..");
const file = process.argv[2] || path.join(root, "public/buzzy/talk.html");
const source = readFileSync(file, "utf8");

const start = source.indexOf("async function restoreTranscript() {");
const end = source.indexOf("// The brief is one inline strip above the transcript.");
if (start < 0 || end < 0 || end < start) {
  console.error("FAIL could not find restoreTranscript() in " + file);
  process.exit(1);
}
const body = source.slice(start, end);

let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log("ok   " + name); }
  else { failed++; console.log("FAIL " + name + (detail ? " — " + detail : "")); }
};

const OPENER = "I'm BeeZilla. Describe the job — what needs to be done. I'll capture the decisions as we go and turn it into a clear scope of work.";

function run({ messages = [], transcript = null, jobId = null, sessionId = "s1", expert = null }) {
  const calls = { render: 0, checklist: 0, show: 0, mascot: 0 };
  const chatState = {
    jobId, sessionId, jobContext: null, expert,
    messages: messages.map((m) => ({ ...m })),
    slots: {}, picturesFor: null,
  };
  const ctx = {
    chatState,
    fetch: async () => {
      if (transcript == null) throw new Error("no transcript");
      return { ok: true, json: async () => transcript };
    },
    AbortSignal: { timeout: () => undefined },
    renderChatMessages: () => { calls.render++; },
    renderSlotChecklist: () => { calls.checklist++; },
    setChatMascot: () => { calls.mascot++; },
    showConversation: () => { calls.show++; },
    bzJobCtx: (j) => j,
  };
  vm.createContext(ctx);
  vm.runInContext(body, ctx);
  return { ctx, calls };
}

// 1. A real turn landed first; the transcript is unavailable. The opener belongs above it.
{
  const { ctx } = run({
    messages: [
      { role: "user", content: "What should I pick up next?" },
      { role: "assistant", content: "Pick up the yard measurement." },
    ],
  });
  await ctx.restoreTranscript();
  const msgs = ctx.chatState.messages;
  check("a real turn then a failed transcript: 3 messages", msgs.length === 3, "got " + msgs.length);
  check("the opener occupies index 0", msgs[0] && msgs[0].content === OPENER, JSON.stringify(msgs[0]));
  check("the real reply stays on top of nothing below it", msgs[2] && msgs[2].content === "Pick up the yard measurement.", JSON.stringify(msgs[2]));
}

// 2. An empty thread still gets the opener, first.
{
  const { ctx, calls } = run({ messages: [] });
  await ctx.restoreTranscript();
  const msgs = ctx.chatState.messages;
  check("an empty thread gets exactly one message", msgs.length === 1, "got " + msgs.length);
  check("that message is the opener", msgs[0] && msgs[0].content === OPENER);
  check("the thread is rendered once", calls.render === 1, "render " + calls.render);
}

// 3. Falling through twice (a reload after the timeout) does not add a second opener.
{
  const { ctx } = run({ messages: [] });
  await ctx.restoreTranscript();
  await ctx.restoreTranscript();
  const msgs = ctx.chatState.messages;
  check("a second fall-through does not duplicate the opener", msgs.length === 1, "got " + msgs.length);
}

// 4. A real transcript is restored as-is, with no opener added.
{
  const t = run({
    messages: [],
    transcript: {
      messages: [
        { role: "assistant", content: OPENER },
        { role: "user", content: "Cut the tickets." },
      ],
    },
  });
  await t.ctx.restoreTranscript();
  const got = t.ctx.chatState.messages;
  check("a restored transcript is used verbatim", got.length === 2 && got[1].content === "Cut the tickets.", JSON.stringify(got));
  check("no extra opener is appended below it", got.length === 2, "got " + got.length);
}

// 5. QA bug 3 / brief 17051: a lone assistant row is the seeded first question
//    (the start routes persist it at job creation) — restore it verbatim instead
//    of letting the generic opener overwrite it. RED on main, where the gate
//    demanded >= 2 rows and a one-row transcript fell through to the opener.
{
  const q = "Who is this handover for, and what are they taking over?";
  const t = run({
    jobId: "job_seeded",
    transcript: { messages: [{ role: "assistant", content: q }] },
  });
  await t.ctx.restoreTranscript();
  const got = t.ctx.chatState.messages;
  check("a lone assistant row restores as the first question",
    got.length === 1 && got[0].role === "assistant" && got[0].content === q, JSON.stringify(got));
  check("no opener is pushed over the seeded question",
    !(got[0] && got[0].content === OPENER), JSON.stringify(got));
  check("the seeded conversation is shown, not the greeting",
    t.calls.show === 1 && t.calls.render === 1, `show ${t.calls.show} render ${t.calls.render}`);
}

// 6. QA bug 3 / brief 17051: a lone USER row is a turn that died mid-flight,
//    not a question anyone asked — it must keep falling through to the job
//    opener. RED on a gate relaxed to >= 1, which restores any lone row.
{
  const t = run({
    jobId: "job_dead_turn",
    transcript: { messages: [{ role: "user", content: "the invoice is from" }] },
  });
  await t.ctx.restoreTranscript();
  const got = t.ctx.chatState.messages;
  check("a lone user row falls through to the opener",
    got.length === 1 && got[0].content === OPENER, JSON.stringify(got));
}

console.log(failed ? "FAIL — " + failed + " check(s)" : "PASS — the opener leads the conversation (" + passed + " checks)");
process.exit(failed ? 1 : 0);
