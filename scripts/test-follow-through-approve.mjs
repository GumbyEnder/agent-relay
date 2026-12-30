// CR-85 (reviewer HOLD 17504 §2) — the approve tap must not leave a stale
// follow-through card when the approve derives nothing.
//
// The defect: the follow-through UPDATE only ran when composeFollowThrough
// returned a card, and onApproveDraft only painted when the reply carried
// one — so a later approve whose text holds no stated dates and no actionable
// lines left the PREVIOUS card on screen, in data.follow_through, in the
// reload path and in the prompt block. The server now removes the persisted
// key and answers with an explicit follow_through: null; this test slices the
// real onApproveDraft() out of public/buzzy/talk.html and runs it in a vm
// against stubs — the same harness shape as test-talk-opener-first.mjs —
// because the defect is in the function's branch on the response, not in the
// rendering.
//
//   usage: node scripts/test-follow-through-approve.mjs [path-to-talk.html]
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "..");
const file = process.argv[2] || path.join(root, "public/buzzy/talk.html");
const source = readFileSync(file, "utf8");

const start = source.indexOf("function onApproveDraft() {");
const end = source.indexOf("function onDraftSend() {");
if (start < 0 || end < 0 || end <= start) {
  console.error("FAIL could not find onApproveDraft() in " + file);
  process.exit(1);
}
const body = source.slice(start, end);

let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log("ok   " + name); }
  else { failed++; console.log("FAIL " + name + (detail ? " — " + detail : "")); }
};

async function run({ response }) {
  const calls = { render: 0, clear: 0, lastRender: null, patched: null };
  const chatState = {
    jobId: "job-1", sessionId: "s1", jobContext: null, expert: null,
    messages: [], slots: {}, picturesFor: null,
    approvedText: null, outwardConfirmed: false,
    draftVersion: 3, draftText: "the approved text", moneyBlocks: false,
  };
  const elements = {
    draftSendNote: { textContent: "" },
    outwardNote: { textContent: "" },
    draftBanner: { classList: { add() {}, remove() {} } },
    approveDraft: { disabled: false },
  };
  const ctx = {
    chatState,
    document: { getElementById: (id) => elements[id] ?? null },
    fetch: async (url, opts) => {
      calls.patched = { url, body: opts && opts.body ? JSON.parse(opts.body) : null };
      if (!response) throw new Error("network");
      return response;
    },
    renderMoneyCheck: () => null,
    draftBodyEl: () => ({ value: "the approved text" }),
    paintDraftGate: () => {},
    renderFollowThroughCard: (ft, title) => { calls.render++; calls.lastRender = { ft, title }; },
    clearFollowThroughCard: () => { calls.clear++; },
    setTimeout: (fn) => 0,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(body + "\n;globalThis.__onApproveDraft = onApproveDraft;", ctx);
  ctx.__onApproveDraft();
  // Drain the fetch().then chain (microtasks + a few macrotask ticks).
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  return { calls, elements };
}

const CARD = {
  v: 1, generated_at: "2026-12-18T12:00:00Z", source: "model",
  items: [{ text: "Book the venue", kind: "do", date: null, inferred_date: false, inferred: false, ics_event: null }],
};

// 1. The approve derives a card -> paint it from the response.
{
  const { calls } = await run({
    response: { ok: true, json: async () => ({ job: { id: "job-1", title: "Venue run", follow_through: CARD } }) },
  });
  check("a derived card is painted from the approve response", calls.render === 1 && calls.clear === 0, `render ${calls.render} clear ${calls.clear}`);
  check("the PATCH names the job and the approved draft",
    calls.patched && calls.patched.url === "/api/buzzy/jobs/job-1" && calls.patched.body && calls.patched.body.approved === true && calls.patched.body.draft === "the approved text",
    JSON.stringify(calls.patched && calls.patched.body));
}

// 2. HOLD 17504 §2: the approve derives nothing -> the server removed the
//    persisted key and says so with an explicit null; the old card must not
//    survive it on screen.
{
  const { calls } = await run({
    response: { ok: true, json: async () => ({ job: { id: "job-1", title: "Venue run", follow_through: null } }) },
  });
  check("a null derivation clears the stale card", calls.clear === 1 && calls.render === 0, `clear ${calls.clear} render ${calls.render}`);
}

// 3. No signal at all (a non-approve PATCH, or an older server) -> absence
//    is not an instruction to clear; leave the card as it is.
{
  const { calls } = await run({
    response: { ok: true, json: async () => ({ job: { id: "job-1", title: "Venue run" } }) },
  });
  check("an absent follow_through neither paints nor clears", calls.render === 0 && calls.clear === 0, `render ${calls.render} clear ${calls.clear}`);
}

// 4. A failed approve -> no painting, no clearing; the note carries the error.
{
  const { calls, elements } = await run({
    response: { ok: false, json: async () => ({ error: "Approval could not be saved." }) },
  });
  check("a failed approve neither paints nor clears", calls.render === 0 && calls.clear === 0, `render ${calls.render} clear ${calls.clear}`);
  check("the failure note names the error", String(elements.draftSendNote.textContent).includes("could not be saved"), elements.draftSendNote.textContent);
}

if (failed) {
  console.error(`\n${failed} FAILURE(S)`);
  process.exit(1);
}
console.log(`\nfollow-through approve: all checks passed (${passed})`);