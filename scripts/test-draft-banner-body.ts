/**
 * C-04 live-QA follow-up — defect 2 (room 16005/16043): when the turn MADE a
 * document, the review banner's editable body is that document's text — what
 * Approve approves — and the reply is only the lead-in sentence, shown as
 * prose above the body. When the turn made none, the reply-as-draft path is
 * unchanged: the reply IS the body and the lead-in stays hidden.
 *
 * Slices the REAL openDraftReview / setDraftLeadIn out of public/buzzy/talk.html
 * and runs them in node:vm with a stub DOM (the skill's inline-script recipe —
 * never a copy of the logic into the test), so the assertions judge the page's
 * own code, not a lookalike.
 *
 * run: npx tsx scripts/test-draft-banner-body.ts
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const src = (p: string) => readFileSync(p, "utf8");

/** Pull a top-level `function NAME(…) {…}` out of the page script by brace
 *  matching — the page's own text, unmodified. */
function sliceFunction(pageSrc: string, name: string): string {
  const start = pageSrc.indexOf(`function ${name}(`);
  if (start < 0) return "";
  const open = pageSrc.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < pageSrc.length; i++) {
    if (pageSrc[i] === "{") depth++;
    else if (pageSrc[i] === "}") {
      depth--;
      if (depth === 0) return pageSrc.slice(start, i + 1);
    }
  }
  return "";
}

/** A stub element with a real classList (a Set), the only property the banner
 *  functions touch. `hidden` follows the class, like the real DOM. */
function stubEl() {
  const set = new Set<string>(["hidden"]);
  const el: { value: string; textContent: string; classList: Set<string> & { contains(c: string): boolean } } = {
    value: "",
    textContent: "",
    classList: Object.assign(set, {
      add: set.add.bind(set),
      remove: set.delete.bind(set),
      contains: set.has.bind(set),
      toggle: (c: string, force?: boolean) => {
        const on = force !== undefined ? force : !set.has(c);
        if (on) set.add(c); else set.delete(c);
      },
    }) as Set<string> & { contains(c: string): boolean },
  };
  return el;
}

function main() {
  const talkSrc = src("public/buzzy/talk.html");
  const serverSrc = src("src/lib/buzzy/server.ts");

  // ── 1. the server puts the made document's text on the response ─────────
  // (16177: both gates also carry !saveTurnNoDelivery — a refused save turn
  // or, since room 16257, a memory-only successful save opens no review panel
  // and carries no draft text.)
  check("ChatResponse carries draftText", /draftText\?: string;/.test(serverSrc), "the interface field is missing");
  check("draftText is set only on a draft turn that rendered a document", /if \(!calTurnNoDraft && !saveTurnNoDelivery && renderedDocText\) response\.draftText = renderedDocText;/.test(serverSrc), "the wiring changed");
  check("draftText is set under the same gate as response.draft", /if \(!calTurnNoDraft && !saveTurnNoDelivery\) response\.draft = true;[\s\S]{0,700}?if \(!calTurnNoDraft && !saveTurnNoDelivery && renderedDocText\) response\.draftText = renderedDocText;/.test(serverSrc), "draftText is not beside response.draft");

  // ── 2. the client wiring (source-level: the done-frame handler) ──────────
  check("the banner body takes draftText first, the reply as the unchanged fallback", /openDraftReview\(data\.draftText \|\| data\.reply \|\| ""\)/.test(talkSrc), "the openDraftReview call changed");
  check("the reply becomes the lead-in only when a document was made", /setDraftLeadIn\(data\.draftText \? \(data\.reply \|\| ""\) : ""\)/.test(talkSrc), "the setDraftLeadIn call changed");
  check("the banner has a lead-in element above the editable body", /<p id="draftLeadIn" class="draft-lead-in hidden"><\/p>\s*<textarea id="draftBody"/.test(talkSrc), "the element is missing or misplaced");
  check("the lead-in is display:none when hidden", /\.draft-lead-in\.hidden \{ display: none; \}/.test(talkSrc), "the hidden style is missing");
  check("resetDraftGate clears the lead-in with the rest of the gate", /setDraftWarning\(""\);\s*setDraftLeadIn\(""\);/.test(talkSrc), "the reset is missing");
  check("the money check still reads the banner body", /var body = draftBodyEl\(\);\s*var text = body \? body\.value : \(chatState\.draftText \|\| ""\);/.test(talkSrc), "currentMoneyCheck no longer reads the body");

  // ── 3. the page's own functions, run for real in a stub DOM ─────────────
  const openFn = sliceFunction(talkSrc, "openDraftReview");
  const leadFn = sliceFunction(talkSrc, "setDraftLeadIn");
  check("openDraftReview is found in the page script", openFn.length > 0, "slice failed");
  check("setDraftLeadIn is found in the page script", leadFn.length > 0, "slice failed");
  if (!openFn || !leadFn) {
    console.log(failures === 0 ? "\ndraft-banner-body: all checks passed" : `\ndraft-banner-body: ${failures} failed`);
    process.exit(failures === 0 ? 0 : 1);
  }

  const elements: Record<string, ReturnType<typeof stubEl>> = {};
  const sandbox = {
    chatState: { draftText: "", draftVersion: 0, approvedText: null, outwardConfirmed: false },
    document: {
      getElementById: (id: string) => elements[id] ?? (elements[id] = stubEl()),
    },
    draftBodyEl: () => elements.draftBody ?? (elements.draftBody = stubEl()),
    renderMoneyCheck: () => null,
    mdTableToCsv: () => false,
  };
  runInNewContext([openFn, leadFn].join("\n"), sandbox, { filename: "talk.html#banner" });
  const page = sandbox as unknown as {
    openDraftReview: (t: string) => void;
    setDraftLeadIn: (t: string) => void;
    chatState: { draftText: string };
  };
  const isHidden = (el: unknown) => Boolean((el as { classList?: { contains(c: string): boolean } })?.classList?.contains("hidden"));

  // 3a. A rendered-document turn: draftText = the letter, reply = the lead-in.
  const DOC = "Subject: Friendly reminder — Invoice 1042.\nThe outstanding balance is $80.00.";
  const REPLY = "Your payment reminder for invoice 1042 is ready for your review in the attached document.";
  page.openDraftReview(DOC);
  page.setDraftLeadIn(REPLY);
  check("document turn: the editable body holds the DOCUMENT text", elements.draftBody?.value === DOC, `body=${JSON.stringify(elements.draftBody?.value)}`);
  check("document turn: the lead-in holds the reply as prose", elements.draftLeadIn?.textContent === REPLY && !isHidden(elements.draftLeadIn), `leadIn=${JSON.stringify(elements.draftLeadIn?.textContent)} hidden=${isHidden(elements.draftLeadIn)}`);
  check("document turn: Approve would PATCH the document text (chatState.draftText)", page.chatState.draftText === DOC, `draftText=${JSON.stringify(page.chatState.draftText)}`);

  // 3b. The reply-as-draft path: no draftText, the reply IS the body.
  elements.draftBody = stubEl();
  elements.draftLeadIn = stubEl();
  (sandbox.chatState as { draftText: string }).draftText = "";
  page.openDraftReview(REPLY);
  page.setDraftLeadIn("");
  check("reply-as-draft: the body holds the reply, unchanged", elements.draftBody?.value === REPLY, `body=${JSON.stringify(elements.draftBody?.value)}`);
  check("reply-as-draft: the lead-in stays hidden", isHidden(elements.draftLeadIn), "the lead-in showed");
  check("reply-as-draft: Approve would PATCH the reply", page.chatState.draftText === REPLY, `draftText=${JSON.stringify(page.chatState.draftText)}`);

  // ── result ───────────────────────────────────────────────────────────────
  console.log(failures === 0 ? "\ndraft-banner-body: all checks passed" : `\ndraft-banner-body: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
