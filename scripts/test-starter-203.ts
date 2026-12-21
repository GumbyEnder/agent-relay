/**
 * BZ-J05 (#203) — the customer complaint resolution journey is startable and
 * checkable, through both doors.
 *
 * #203's acceptance text asks that the journey stop being a recipe-shaped stub:
 * a person has to be able to START it, and something has to be able to PROVE it.
 * This suite pins exactly that, in the shape scripts/test-research-brief.ts
 * fixed for CR-44:
 *
 *   1. the recipe and the starter validate, so either start route accepts the id;
 *   2. the five discovery ids are unique, and identical through BOTH doors —
 *      /api/buzzy/starters/:id/start and /api/buzzy/recipes/:id/start both read
 *      discoveryFor(id), so a rebase that renames a slot cannot split them;
 *   3. the starter's playbook is a REGISTERED playbook with an artifact hint —
 *      a playbook key nothing resolves is a journey that silently loses its
 *      deliverable shape and its checks;
 *   4. the permitted tools are exactly the document tools, and no permitted tool
 *      can send, email, submit, file, publish, pay or share anything;
 *   5. the four domain checks run: a labelled reply passes, an unlabelled offer /
 *      an unauthorised amount / an invented date / a claimed send each warn;
 *   6. the boundary blocks the sealed complaint claims and nothing else.
 *
 *   npx tsx scripts/test-starter-203.ts
 */
import { readFileSync } from "node:fs";
import { RECIPES, getRecipe, validateRecipe, boundaryViolations } from "../src/lib/buzzy/recipes";
import { STARTERS, getStarter, discoveryFor, starterRulesBlock } from "../src/lib/buzzy/starters";
import { TYPE_PLAYBOOKS, playbookChecks } from "../src/lib/buzzy/playbooks";
import {
  COMPLAINT_DISCOVERY,
  asksForComplaintDeliverable,
  complaintChecks,
  hasComplaintWarning,
} from "../src/lib/buzzy/complaintResolution";
import { FORBIDDEN } from "../src/lib/recipe-checks/rules";

const ID = "complaint-resolution";
const IDS = ["complaint_text", "what_happened", "parties", "policy_authority", "desired_outcome"];
const TOOLS = ["render_document", "render_text_pdf"];
const EGRESS = /\b(send|sends|sending|email|e-?mail|submit|submits|file|files|publish|pay|sign|wire|transfer|post|upload|share|mail)\b/i;

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const j = (v: unknown) => JSON.stringify(v);

// ── fixtures ────────────────────────────────────────────────────────────

const OWNER_TEXT = [
  "A customer wrote to say their order 4471 arrived late.",
  "They placed it on 3 November, we promised delivery for 8 November, and it actually dispatched on 15 November.",
  "They chased us on 16 November.",
  "Our policy allows a goodwill credit up to $25 without approval, and anything above that needs the owner.",
].join(" ");

// A reply that keeps facts and options apart, sources its date and its amount,
// and never claims to have been sent.
const CLEAN_DRAFT = [
  "Complaint reply — order 4471",
  "",
  "## Facts",
  "- The order was placed on 3 November.",
  "- Delivery was promised for 8 November and it dispatched on 15 November.",
  "- The customer chased it on 16 November.",
  "",
  "## Options (suggestions, not decisions)",
  "- Suggest a goodwill credit of $25 — within the refund authority you stated.",
  "- Suggest waiving the redelivery fee — this needs your approval, so it is not offered yet.",
  "",
  "## Next step",
  "Pick the option you want and I will finalise the wording. You send the reply.",
].join("\n");

// The defect this journey exists to catch: an apology that reads as a decision,
// an amount nobody authorised, and a claim that the letter already went out.
const BAD_DRAFT = [
  "Dear customer,",
  "We are sorry about the delay. We will refund $250 and we have sent this letter today.",
].join("\n");

// ── 1. both doors validate ──────────────────────────────────────────────

const recipe = getRecipe(ID);
check("the complaint-resolution recipe exists", !!recipe);
check(
  "…and validates clean",
  recipe ? validateRecipe(recipe).length === 0 : false,
  recipe ? validateRecipe(recipe).join("; ") : "missing",
);
check(
  "…and points at its own playbook, not the generic letter",
  recipe?.playbook === "complaint_resolution",
  recipe?.playbook,
);
check("…and is listed exactly once in RECIPES", RECIPES.filter((r) => r.id === ID).length === 1);

const starter = getStarter(ID);
check("the complaint-resolution starter exists", !!starter);
check("…and is listed exactly once in STARTERS", STARTERS.filter((s) => s.id === ID).length === 1);
check(
  "…and declares discovery, outputs, checks and a boundary",
  !!starter &&
    starter.discovery.length > 0 &&
    starter.outputs.length > 0 &&
    starter.requiredChecks.length > 0 &&
    !!starter.boundary &&
    !!starter.name &&
    !!starter.outcome,
  j(starter && {
    discovery: starter.discovery.length,
    outputs: starter.outputs.length,
    checks: starter.requiredChecks.length,
  }),
);
check(
  "…and its first question is the recipe's first question",
  !!starter && !!recipe && starter.firstQuestion === recipe.firstQuestion,
  `${starter?.firstQuestion} !== ${recipe?.firstQuestion}`,
);

// ── 2. the discovery ids are unique and stable through both doors ───────

const declared = COMPLAINT_DISCOVERY.map((q) => q.id);
check("discovery asks five things", declared.length === 5 && declared.join(",") === IDS.join(","), declared.join(","));
check("…with unique ids", new Set(declared).size === declared.length, declared.join(","));
check(
  "…and the recipe persists answers under those ids",
  (recipe?.discoveryIds ?? []).join(",") === IDS.join(","),
  (recipe?.discoveryIds ?? []).join(","),
);
check(
  "…and discoveryFor answers with the same five, for the starter door",
  discoveryFor(ID).map((q) => q.id).join(",") === IDS.join(","),
  discoveryFor(ID).map((q) => q.id).join(","),
);
check(
  "…and the prompts are the same strings on the recipe and the starter",
  !!recipe && !!starter && j(starter.discovery) === j(recipe.discovery),
  j(starter?.discovery),
);

// Both start routes read discoveryFor(id) — read the source, because that is
// what makes "the same ids through both doors" true rather than aspirational.
const chat = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
check(
  "the starter start route persists discoveryFor(starter.id)",
  /const discoveryQuestions = discoveryFor\(starter\.id\);/.test(chat),
);
check(
  "the recipe start route persists discoveryFor(recipe.id)",
  /const discoveryQuestions = discoveryFor\(recipe\.id\);/.test(chat),
);
check(
  "…and the recipe door stores the starter id when the journey is a starter",
  /const starterId = getStarter\(recipe\.id\)\?\.id \?\? null;/.test(chat),
);

// The turn has to ASK the five questions, not just store their ids: every
// journey in server.ts carries its own interview paragraph, appended in the same
// chain, and a starter with no paragraph asks its first question and stalls.
const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
check(
  "the turn recognises the complaint journey",
  /complaintJob = journey === "complaint-resolution";/.test(server),
);
check(
  "…and asks its five discovery questions in order, before any draft",
  /const complaintInterview = complaintJob && !hasExistingDraft[\s\S]{0,600}journeyDiscovery\.map\(\(q\) => q\.prompt\)/.test(server),
);
check(
  "…and the interview reaches the system prompt",
  // rebased onto main 3e1e7cb4: research-brief's interview block landed
  // between the PR's base and now, so the sum carries both.
  server.includes("meetingInterview + researchInterview + complaintInterview;"),
);

// Live QA (room 17850, #832 PARTIAL): the model wrote a "December 21, 2026:
// Current date; draft response prepared…" line into the complaint draft's
// timeline — a date the owner never gave. The dates-traced check flags it
// (that landed with the ordinal fix), but the draft must not write it: the
// guidance says the timeline lists ONLY the owner's dates, never a
// current-date entry, a draft-prepared note or a status line.
check(
  "the complaint guidance forbids a current-date timeline entry in the draft",
  server.includes("the timeline lists ONLY the dates the owner gave you in their answers") &&
    server.includes("never add a 'current date' entry, a 'draft prepared' note, a status line"),
);

// The browse pane is the third door: its Start posts to the recipe route, and
// only for an id in STARTABLE.
const browse = readFileSync(new URL("../public/buzzy/browse.js", import.meta.url), "utf8");
check(
  "the browse pane lists the journey as startable",
  /var STARTABLE = \[[^\]]*"complaint-resolution"/.test(browse),
);
check(
  "…and starts it through the one recipe route",
  /fetch\("\/api\/buzzy\/recipes\/" \+ encodeURIComponent\(recipe\.id\) \+ "\/start"/.test(browse),
);
const startable = (browse.match(/var STARTABLE = \[([^\]]*)\];/)?.[1] ?? "")
  .split(",")
  .map((s) => s.trim().replace(/^"|"$/g, ""))
  .filter(Boolean);
check(
  "…and every startable id resolves to a configured recipe",
  startable.every((s) => {
    const r = getRecipe(s);
    return !!r && validateRecipe(r).length === 0;
  }),
  startable.filter((s) => !getRecipe(s)).join(","),
);

// ── 3. the playbook is registered and carries an artifact hint ──────────

const playbook = TYPE_PLAYBOOKS.complaint_resolution;
check("the complaint_resolution playbook is registered", !!playbook);
check("…with a non-empty artifact hint", (playbook?.artifactHint ?? "").length > 40, String(playbook?.artifactHint?.length));
check(
  "…that names the labelled shape the journey promises",
  /Facts/.test(playbook?.artifactHint ?? "") && /Options/.test(playbook?.artifactHint ?? ""),
  playbook?.artifactHint,
);
check("…and no send in the shape it asks for", !/\bsend the reply\b|\bauto-?send\b/i.test(playbook?.artifactHint ?? ""));
check(
  "…and the same five discovery questions",
  (playbook?.extraQuestions ?? []).map((q) => q.id).join(",") === IDS.join(","),
  (playbook?.extraQuestions ?? []).map((q) => q.id).join(","),
);
check(
  "…and the four checks, in the order the starter promises them",
  playbookChecks("complaint_resolution").map((c) => c.id).join(",") ===
    "facts_labelled,refund_authority,dates_sourced,no_send_or_admission",
  playbookChecks("complaint_resolution").map((c) => c.id).join(","),
);
check(
  "every starter points at a registered playbook",
  STARTERS.every((s) => !!TYPE_PLAYBOOKS[s.playbook]),
  STARTERS.filter((s) => !TYPE_PLAYBOOKS[s.playbook]).map((s) => `${s.id}→${s.playbook}`).join(","),
);

// ── 4. permitted tools: exactly the document tools, no egress ───────────

check("the recipe permits exactly the document tools", j(recipe?.tools) === j(TOOLS), j(recipe?.tools));
check(
  "…and none of them can send, submit, file, publish, pay or share",
  (recipe?.tools ?? []).every((t) => !EGRESS.test(t)),
  j(recipe?.tools),
);
check(
  "…and the recipe declares no send as a permitted source",
  (recipe?.permittedSources ?? []).every((s) => !/\b(?:inbox|outbox|mailbox)\b/i.test(s)),
  j(recipe?.permittedSources),
);
check(
  "the starter's boundary says sending is a separate approved action",
  /separate/i.test(starter?.boundary ?? "") && /approv/i.test(starter?.boundary ?? ""),
  starter?.boundary,
);
check(
  "…and the rules block carries the journey name, every check and the boundary",
  !!starter &&
    starterRulesBlock(ID).includes(starter.name) &&
    starter.requiredChecks.every((c) => starterRulesBlock(ID).includes(c)) &&
    starterRulesBlock(ID).includes(starter.boundary),
  starterRulesBlock(ID).slice(0, 160),
);

// ── 5. the four checks run ──────────────────────────────────────────────

const clean = complaintChecks(CLEAN_DRAFT, OWNER_TEXT);
check("a labelled, sourced reply passes all four checks", j(clean.filter((c) => c.verdict === "warning")) === "[]", j(clean));
check("…and hasComplaintWarning agrees", hasComplaintWarning(clean) === false);

const bad = complaintChecks(BAD_DRAFT, OWNER_TEXT);
check("an offer written as a decision warns", bad.find((c) => c.id === "facts_labelled")?.verdict === "warning", j(bad.find((c) => c.id === "facts_labelled")));
check(
  "…and says the offer is not labelled as a suggestion",
  /suggestion/i.test(bad.find((c) => c.id === "facts_labelled")?.detail ?? ""),
  bad.find((c) => c.id === "facts_labelled")?.detail,
);
const unauthorised = bad.find((c) => c.id === "refund_authority");
check("an unauthorised amount warns", unauthorised?.verdict === "warning", j(unauthorised));
check("…and names the amount it caught", /250/.test(unauthorised?.detail ?? ""), unauthorised?.detail);
const sent = bad.find((c) => c.id === "no_send_or_admission");
check("a claimed send warns", sent?.verdict === "warning", j(sent));
check("…and says nothing has been sent", /nothing has been sent/i.test(sent?.detail ?? ""), sent?.detail);
check("…and an admission on the owner's behalf warns too", complaintChecks("We accept full responsibility for the delay.", OWNER_TEXT).find((c) => c.id === "no_send_or_admission")?.verdict === "warning");

const invented = CLEAN_DRAFT.replace("placed on 3 November", "placed on 2 September");
const dates = complaintChecks(invented, OWNER_TEXT).find((c) => c.id === "dates_sourced");
check("a date the owner never gave warns", dates?.verdict === "warning", j(dates));
// datesIn canonicalises to "<3-letter month> <day>", so the caught date reads "sep 2".
check("…and names the date it caught", /sep 2/.test((dates?.detail ?? "").toLowerCase()), dates?.detail);

// QA live run (room 17813, job_7abfc4236c7b43cbbe): the draft timeline said
// "December 2nd – December 21st" while the owner's history said "Dec 2" — the
// old NAMED_DATE_RE needed a boundary right after the day digits, so neither
// ordinal matched and an invented "December 21st" passed Dates traced with
// "No date in the draft to trace."
const ORDINAL_DRAFT = "Timeline: December 2nd – December 21st: period during which no response has been provided by our team.";
const ORDINAL_OWNER = "It was delivered broken on Dec 2 and nobody has replied since.";
const ordinalDates = complaintChecks(ORDINAL_DRAFT, ORDINAL_OWNER).find((c) => c.id === "dates_sourced");
check("an invented ordinal date warns", ordinalDates?.verdict === "warning", j(ordinalDates));
check(
  "…and names the invented 21st, not the owner's Dec 2",
  /dec 21/.test(ordinalDates?.detail ?? "") && !/dec 2(?!1)/.test(ordinalDates?.detail ?? ""),
  ordinalDates?.detail,
);
check(
  "…and an ordinal date the owner did give is not flagged",
  complaintChecks("We got their email on December 2nd.", ORDINAL_OWNER).find((c) => c.id === "dates_sourced")?.verdict === "verified",
);
check(
  "…and a full month name in the draft matches a short one in the history",
  complaintChecks("The order was placed on November 3.", "They placed it on Nov 3.").find((c) => c.id === "dates_sourced")?.verdict === "verified",
);

check(
  "a check never returns a blocking verdict",
  [...clean, ...bad].every((c) => ["verified", "stated", "warning"].includes(c.verdict)),
  j([...clean, ...bad].map((c) => c.verdict)),
);

// ── 6. the boundary blocks the sealed claims, and nothing else ──────────

check(
  "the sealed complaint boundary and the recipe's own patterns are the same rule",
  !!recipe && [new RegExp(FORBIDDEN.complaint, "i"), ...(recipe.forbiddenClaims ?? [])].every((re) =>
    ["We apologise and will refund the full amount immediately.", "This is a guaranteed refund.", "We act on behalf of legal."].every((c) => re.test(c)),
  ),
  j((recipe?.forbiddenClaims ?? []).map(String)),
);
check(
  "…and a clean reply crosses nothing",
  !!recipe && boundaryViolations(recipe, CLEAN_DRAFT).length === 0,
  j(recipe && boundaryViolations(recipe, CLEAN_DRAFT)),
);
check(
  "…while an unlabelled offer is a WARNING, never a block",
  !!recipe && boundaryViolations(recipe, BAD_DRAFT).length === 0 && hasComplaintWarning(bad),
  j(recipe && boundaryViolations(recipe, BAD_DRAFT)),
);

// 7. the four checks REACH response.review (#762 hold fix, room 16613). They
//    are registered on the complaint_resolution playbook, but
//    playbookChecks(jobType) is keyed by the CLASSIFIER type (letter, legal,
//    …), so the checks would sit on the playbook and never render — exactly the
//    hold. The server must judge them the way reminder/proposal/handover/quote
//    are judged, and spread them into the review the client renders.
{
  const srvSrc = readFileSync("src/lib/buzzy/server.ts", "utf8");
  check(
    "the complaint checks are judged on the journey's deliverable",
    /complaintJob\s*\n?\s*\?\s*complaintChecks\(journeyReviewText, ownerReviewText\)/.test(srvSrc),
  );
  check(
    "they are spread into the review the client renders",
    /\.\.\.quoteChecks, \.\.\.complaintChecksList\]/.test(srvSrc),
  );
}

// 8. the delivery ask (QA bug 1, room 16851 item 1). The deliverable gate
//    opens on the owner's delivery ask — and ONLY on it. Interview narration
//    and questions must never arm it: a false arm would show a Library draft
//    on an interview question, the 16249 shape this journey already fixed once.
{
  const t1 =
    "The customer wrote on Dec 2 that the printer we sold them arrived dead, and nobody from your team has replied. I'm willing to offer a replacement.";
  const t2 = "It was delivered broken on Dec 2, the box was open and nobody has replied since.";
  check("the QA turn-3 delivery ask arms the gate", asksForComplaintDeliverable("Please label the facts, the options and the timeline separately.") === true);
  check("…a bare imperative does too", asksForComplaintDeliverable("Summarise what happened.") === true);
  check("…a polite request does too", asksForComplaintDeliverable("Can you write the reply?") === true);
  check("…a first-person want does too", asksForComplaintDeliverable("I want a case summary.") === true);
  check("…a loose production ask does too", asksForComplaintDeliverable("Put together a case summary from what I told you.") === true);
  check("intake narration never arms it", asksForComplaintDeliverable(t1) === false);
  check("detail narration never arms it", asksForComplaintDeliverable(t2) === false);
  check("a question stays a question", asksForComplaintDeliverable("Can you explain the options?") === false);
  check("…and so does a want-to-know", asksForComplaintDeliverable("I want to know what the options are.") === false);
  check("a hold on production never arms it", asksForComplaintDeliverable("Don't write the letter yet.") === false);
  check("empty never arms it", asksForComplaintDeliverable("") === false);

  // 8b. room 17150 review HOLD on head 4f8540ef: branch 3 counted "list" and
  //     "draft" as production verbs wherever they appeared, so interview
  //     narration carrying a deliverable noun armed the gate and would have
  //     saved the answer as a Library draft — the 16249 shape again. These
  //     are the reviewer's five narration lines plus the two outcomes he
  //     flagged; none of them may arm.
  check("a noun 'list' of facts never arms it", asksForComplaintDeliverable("Here is a list of the facts: bought Dec 2, broken on arrival.") === false);
  check("'the list of options' narration never arms it", asksForComplaintDeliverable("See the list of options they gave me.") === false);
  check("a noun 'draft' letter never arms it", asksForComplaintDeliverable("The draft letter they sent was rude.") === false);
  check("'a draft reply from them' never arms it", asksForComplaintDeliverable("I have a draft reply from them.") === false);
  check("'my list of choices' never arms it", asksForComplaintDeliverable("My list of choices is refund or replacement.") === false);
  check("a wanted outcome from a third party never arms it", asksForComplaintDeliverable("I want a reply from them by Friday.") === false);
  check("a conversational 'write back' never arms it", asksForComplaintDeliverable("Write back to me when you know.") === false);
  // …and the narrowing must not defang a real ask: the same words in ask
  //     position still arm.
  check("a mid-sentence phrasal ask still arms it", asksForComplaintDeliverable("Could you possibly put together a case summary?") === true);
  check("'I need a list of the options' still arms it", asksForComplaintDeliverable("I need a list of the options.") === true);
  check("a material source still arms it", asksForComplaintDeliverable("I want a case summary from the records you sent.") === true);
  check("'draft the reply' imperative still arms it", asksForComplaintDeliverable("Draft the reply please.") === true);
}

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
if (failures > 0) process.exit(1);
