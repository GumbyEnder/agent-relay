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
// CR-85 added two calls inside restoreTranscript — clearFollowThroughCard() on the way out and
// renderFollowThroughCard() when the job row comes back — so both are stubbed here, and the job GET
// the transcript path fires after painting is answered from a configurable job row. The ordering
// pin (#624) is unchanged by that: the transcript still leads.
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

function run({ messages = [], transcript = null, jobId = null, sessionId = "s1", expert = null, job = null }) {
  const calls = { render: 0, checklist: 0, show: 0, mascot: 0, clear: 0, follow: 0, jobGets: 0, lastFollow: null };
  const chatState = {
    jobId, sessionId, jobContext: null, expert,
    messages: messages.map((m) => ({ ...m })),
    slots: {}, picturesFor: null,
  };
  const ctx = {
    chatState,
    fetch: async (url) => {
      if (String(url).indexOf("/api/buzzy/jobs/") >= 0) {
        calls.jobGets++;
        if (job == null) throw new Error("no job");
        return { ok: true, json: async () => job };
      }
      if (transcript == null) throw new Error("no transcript");
      return { ok: true, json: async () => transcript };
    },
    AbortSignal: { timeout: () => undefined },
    renderChatMessages: () => { calls.render++; },
    renderSlotChecklist: () => { calls.checklist++; },
    setChatMascot: () => { calls.mascot++; },
    showConversation: () => { calls.show++; },
    bzJobCtx: (j) => j,
    clearFollowThroughCard: () => { calls.clear++; },
    renderFollowThroughCard: (ft, title) => { calls.follow++; calls.lastFollow = { ft, title }; },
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

// 7. CR-85: the card on screen belongs to the conversation being left — restore clears it first.
{
  const { ctx, calls } = run({ messages: [] });
  await ctx.restoreTranscript();
  check("restore clears the follow-through card", calls.clear === 1, "clear " + calls.clear);
}

// 8. CR-85: a reload with a stored transcript paints it and returns without waiting on the job GET;
//    the card is then redrawn from the job row — the SAME card, never a regenerated one.
{
  const t = run({
    jobId: "job-1",
    transcript: { messages: [{ role: "user", content: "Cut the tickets." }, { role: "assistant", content: "Done." }] },
    job: { job: { id: "job-1", title: "Ticket cut", data: { follow_through: { items: [{ text: "Book the venue", kind: "task" }] } } } },
  });
  await t.ctx.restoreTranscript();
  check("the transcript is restored without waiting on the job GET", t.ctx.chatState.messages.length === 2);
  await new Promise((r) => setTimeout(r, 0)); // let the fire-and-forget job GET settle
  check("the job GET fires exactly once on the redraw path", t.calls.jobGets === 1, "jobGets " + t.calls.jobGets);
  check("the job row re-draws the persisted card", t.calls.follow === 1, "follow " + t.calls.follow);
  check("the redrawn card is the job row's card", t.calls.lastFollow && t.calls.lastFollow.ft.items[0].text === "Book the venue", JSON.stringify(t.calls.lastFollow));
  check("the card carries the job's title", t.calls.lastFollow && t.calls.lastFollow.title === "Ticket cut", t.calls.lastFollow && t.calls.lastFollow.title);
}

// 9. CR-85: the card is an addition, never a gate — a failed job GET draws nothing and costs
//    the transcript nothing.
{
  const t = run({
    jobId: "job-2",
    transcript: { messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] },
    job: null,
  });
  await t.ctx.restoreTranscript();
  await new Promise((r) => setTimeout(r, 0));
  check("a failed job GET draws no card", t.calls.follow === 0, "follow " + t.calls.follow);
  check("the transcript survives a failed job GET", t.ctx.chatState.messages.length === 2);
}

// 10. CR-85: the opener path (no usable transcript) fetches the job row anyway — the card renders
//    from that same row, so a ?job= link opens with the card already on it.
{
  const t = run({
    jobId: "job-3",
    job: { job: { id: "job-3", title: "Venue run", data: { follow_through: { items: [{ text: "Confirm the load-in", kind: "task" }] } } } },
  });
  await t.ctx.restoreTranscript();
  check("the opener path draws the card from the job row", t.calls.follow === 1 && t.calls.lastFollow && t.calls.lastFollow.ft.items[0].text === "Confirm the load-in", JSON.stringify(t.calls.lastFollow));
}



console.log(failed ? "FAIL — " + failed + " check(s)" : "PASS — the opener leads the conversation (" + passed + " checks)");
process.exit(failed ? 1 : 0);
