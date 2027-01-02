/**
 * BZ-J04…J11 — business playbook recipes.
 *
 * A recipe is a tested job recipe, not a prompt with a label (07-Business-Playbooks).
 * Every recipe carries: the four universal statements, an output/audience/success
 * checklist, permitted sources, permitted tools, an executable output contract,
 * domain checks and a hard boundary. Boundaries are enforced deterministically —
 * prose in a prompt cannot grant permission.
 *
 * Checks reuse the existing playbook implementations via `playbook` (a key in
 * TYPE_PLAYBOOKS) so there is exactly one check implementation per domain.
 */

import { OVERDUE_REMINDER_DISCOVERY } from "./overdueReminder";
import { PROPOSAL_DISCOVERY } from "./customerProposal";
import { HANDOVER_DISCOVERY } from "./teamHandover";
import { QUOTE_DISCOVERY } from "./quoteComparison";
import { MEETING_DISCOVERY } from "./meetingCapture";
import { RESEARCH_DISCOVERY } from "./researchBrief";
import { DATA_SHEET_DISCOVERY } from "./dataSheet";
import { COMPLAINT_DISCOVERY } from "./complaintResolution";

export interface RecipeChecklist {
  output: string;
  audience: string;
  success: string;
}

export interface Recipe {
  id: string;
  name: string;
  outcome: string;
  /** Key into TYPE_PLAYBOOKS (src/lib/buzzy/playbooks.ts) for guidance + checks. */
  playbook: string;
  /** Extra discovery, asked AFTER the four universal statements. */
  discovery: string[];
  /** Stable ids for the discovery answers, aligned by index (reminder only). */
  discoveryIds?: string[];
  checklist: RecipeChecklist;
  /** Where facts may come from. Nothing outside this list may be treated as evidence. */
  permittedSources: string[];
  /** Executable tools this recipe may use. Send/submit/file are never permitted. */
  tools: string[];
  /** What the artifact must contain. */
  outputContract: string[];
  /** Deterministic domain checks (assertions over the produced draft). */
  domainChecks: string[];
  /** What this recipe never does. Enforced by forbiddenClaimCheck + tool whitelist. */
  boundary: string;
  /** Claims that indicate the boundary was crossed. */
  forbiddenClaims: RegExp[];
  firstQuestion: string;
}

/** The four universal statements every BeeZilla recipe starts from. */
export const UNIVERSAL_STATEMENTS = [
  "challenge — the situation in the owner's own words",
  "difficulties — what makes it awkward, uncertain or limited",
  "who_is_involved — the parties and their roles",
  "end_goal — the result the owner wants",
] as const;

/** Tools no recipe may ever include. Content can never grant permission. */
const FORBIDDEN_TOOLS = /\b(send|email|submit|file|publish|pay|sign|wire|transfer)\b/i;

export const RECIPES: Recipe[] = [
  {
    id: "quote-comparison",
    name: "Supplier / vendor quote comparison",
    outcome: "Choose between quotes on comparable terms, with the gaps named.",
    // #202: a NEW buyer-side playbook. `quote` is the SELLER's (scope
    // exclusions, "how do you want to be paid", price holds) and stays byte for
    // byte — the same split #201 made for `handover`.
    playbook: "quote_comparison",
    discovery: QUOTE_DISCOVERY.map((q) => q.prompt),
    discoveryIds: QUOTE_DISCOVERY.map((q) => q.id),
    checklist: {
      output: "Sourced comparison table, missing-terms list, reasoned recommendation",
      audience: "The owner deciding which supplier to use",
      success:
        "Every number traceable to a quote, every gap labelled, every quote on the same basis, and the choice resting on the owner's criteria and the computed figures",
    },
    permittedSources: ["quotes the owner supplied or imported", "the owner's stated selection criteria"],
    tools: ["calculator", "render_sheet", "render_document"],
    outputContract: [
      "sourced comparison table: one row per item, the quantity and unit, each supplier's figure, and a source column naming the quote",
      "each supplier's total, computed by the calculator — never typed",
      "missing-terms section: delivery, tax basis, validity, lead time and payment, stated or named as missing per quote",
      "a recommendation with its stated basis — your criteria and the numbers",
      "open decisions to settle before choosing",
      "never assume a tax rate or a currency rate: when one quote is ex tax and the rate is not stated, say the like-for-like total cannot be computed and leave it open",
    ],
    domainChecks: [
      "totals computed by the calculator, never typed",
      "units normalised across quotes",
      "unknowns marked, not filled",
      "a term one quote leaves out is named as missing, never filled from another quote's terms",
      "no tax rate or currency rate is assumed; a missing rate is named as missing",
      "the recommendation names the owner's criteria and the computed figures — never a guaranteed or best price",
    ],
    boundary: "Never invents a price or a term. No supplier is contacted and nothing is ordered.",
    // A real boundary crossing: a price nobody can guarantee, a supplier
    // "confirmed", or an order placed. Everything else — an invented figure, a
    // missing term, an unlike unit — is a WARNING from the five checks.
    forbiddenClaims: [
      /\b(?:guaranteed\s+(?:lowest|best|cheapest)|best\s+price)\b/i,
      /\bsupplier\s+(?:has\s+)?confirmed\b/i,
      /\b(?:we|i)\s+(?:will|have|already)\s+(?:order(?:ed)?|place[d]?\s+the\s+order|purchased)\b/i,
      /\bplace[d]?\s+the\s+order\b/i,
      /\b(?:order|purchase)\s+(?:is\s+)?(?:placed|confirmed|submitted)\b/i,
    ],
    firstQuestion: "Which quotes are you comparing, and what do you need them judged on?",
  },
  {
    id: "complaint-resolution",
    name: "Customer complaint resolution",
    outcome: "Answer the complaint with facts, options and no invented commitments.",
    // #203 (BZ-J05): the complaint's OWN playbook. `letter` is a
    // recipient-register letter with a length check; a complaint reply needs
    // facts separated from offers, every amount traced to the owner's refund
    // authority and every date traced to their history — the same split #201
    // made for `handover` and #202 for `quote_comparison`.
    playbook: "complaint_resolution",
    discovery: COMPLAINT_DISCOVERY.map((q) => q.prompt),
    discoveryIds: COMPLAINT_DISCOVERY.map((q) => q.id),
    checklist: {
      output: "Response draft, issue timeline, proposed options",
      audience: "The customer, in your voice",
      success: "Facts separated from suggestions, no promise you haven't authorised",
    },
    permittedSources: ["the complaint text", "the owner's account of events", "the owner's policy/refund authority"],
    tools: ["render_document", "render_text_pdf"],
    outputContract: [
      "response draft",
      "issue timeline with dates sourced",
      "options list with what each requires",
      "facts, options and open questions labelled as such — a suggestion is never written as a fact",
    ],
    domainChecks: [
      "facts vs suggestions labelled",
      "refund/credit amounts trace to stated authority",
      "dates trace to the supplied history",
      "the draft never claims the reply was sent and never admits liability on the owner's behalf",
    ],
    boundary: "No invented admission, promise, refund or compensation. Sending needs separate approval.",
    forbiddenClaims: [/\b(we (apologise|apologize) and (will|shall) (refund|compensate)|guaranteed refund|on behalf of legal)\b/i],
    firstQuestion: "What did the customer say, and what are you willing to offer?",
  },
  {
    id: "meeting-action-pack",
    name: "Weekly operations / meeting action pack",
    outcome: "Turn notes into decisions, owners and a follow-up agenda.",
    playbook: "presentation",
    discovery: [
      "Which notes or transcript this comes from",
      "Who attended — only if actually recorded",
      "What decisions were actually made",
      "What needs to happen before the next meeting",
    ],
    checklist: {
      output: "Summary, decision list, owner/action list, follow-up agenda",
      audience: "The people who were in the room and those who weren't",
      success: "Recorded decisions distinct from proposed actions; every action has a name against it",
    },
    permittedSources: ["the supplied notes/transcript", "the owner's confirmations"],
    tools: ["render_document", "render_sheet"],
    outputContract: ["summary", "decisions (recorded vs proposed)", "actions with owners and dates", "next agenda"],
    domainChecks: ["every action has an owner", "no attendance asserted absent from the source", "privacy: names only from the source"],
    boundary: "Never infers who attended, and never invents a decision nobody recorded.",
    forbiddenClaims: [/\b(all attendees agreed|everyone present|unanimously approved)\b/i],
    firstQuestion: "Whose notes are these, and what was decided?",
  },
  {
    // CR-47 (#601): the executable journey #204 described. The sealed
    // marketplace recipe above stays the parent (its C07–C09 rules remain the
    // sealed contract); this recipe is the chat-loop journey with executable
    // checks (meetingCapture.ts) and the paper confirm → board cards flow.
    id: "meeting-capture",
    name: "Meeting capture",
    outcome: "Turn notes or a transcript into minutes you can correct, then put agreed actions on the board.",
    playbook: "meeting",
    discovery: MEETING_DISCOVERY.map((q) => q.prompt),
    discoveryIds: MEETING_DISCOVERY.map((q) => q.id),
    checklist: {
      output: "Minutes: attendees, decisions, actions with owners and dates, next agenda",
      audience: "The people who were in the room and those who weren't",
      success:
        "Every line traces to the notes or your confirmations; every action has a named owner; nothing invented",
    },
    permittedSources: ["the supplied notes or transcript", "the owner's confirmations"],
    tools: ["render_document"],
    outputContract: [
      "attendees — only when the notes state them",
      "decisions — only what the notes record",
      "actions, each with the owner and date the notes state — never an ownerless action presented as agreed",
      "next agenda when the notes state one",
    ],
    domainChecks: [
      "no attendance asserted absent from the source",
      "no decision recorded that the source does not state",
      "no action recorded that the source does not state",
      "every action has a stated owner",
    ],
    boundary:
      "Never infers who attended, never invents a decision or an action nobody recorded, and never presents an action without its stated owner.",
    forbiddenClaims: [/\b(all attendees agreed|everyone present|unanimously approved)\b/i],
    firstQuestion: "Whose notes are these, and what was decided?",
  },
  {
    id: "bookkeeping-prep",
    name: "Bookkeeping preparation",
    outcome: "Hand the bookkeeper a clean, categorised worksheet with the gaps named.",
    playbook: "invoice",
    discovery: [
      "The period and the transaction data you have",
      "Your approved category rules",
      "Any instructions from your accountant",
      "What's missing: receipts, statements, or explanations",
    ],
    checklist: {
      output: "Categorised worksheet, missing-receipt checklist, questions for the bookkeeper",
      audience: "The bookkeeper or accountant",
      success:
        "Totals calculated and reconciled in exact integer cents, every uncategorised item flagged, every receipt↔statement pair 1:1 with both source refs kept, and every ambiguity listed for the owner instead of guessed",
    },
    permittedSources: ["supplied transactions", "the owner's category rules", "accountant instructions"],
    tools: ["calculator", "render_sheet"],
    outputContract: [
      "categorised worksheet",
      "reconciliation line",
      "missing-items checklist",
      "open questions",
      // #20919 item 8: the receipt↔statement reconciliation contract.
      "1:1 receipt↔statement matched pairs, each carrying BOTH source refs (receipt id/label/date + statement line id/label/date) and the shared amount in integer cents",
      "unmatched receipts list — its own exact signed cent total, never netted into a guessed statement figure",
      "unmatched statement lines list — its own exact signed cent total, never netted into a guessed receipt figure",
      "duplicate/near-match candidates surfaced for owner confirmation — never auto-paired and never auto-dropped",
    ],
    domainChecks: [
      "totals computed and reconciled to the supplied source",
      "uncategorised items counted, not guessed",
      "no tax treatment asserted",
      // #20919 item 8: receipt↔statement reconciliation, exact integer cents.
      "receipt↔statement matching is 1:1 in exact integer cents — no floats, no fuzzy tolerance ($19.99 never matches $20.00)",
      "unmatched receipts and unmatched statement lines are two separate lists with separate exact cent totals — never combined into one guessed total",
      "items sharing a cent amount are duplicate candidates the owner confirms one by one — nothing is silently dropped or auto-paired when ambiguous",
      "negative/refund lines are handled explicitly: a negative amount pairs only with an exactly equal negative amount",
    ],
    boundary:
      "No tax treatment guarantee and no filing. Draft worksheet only — nothing is sent to a bookkeeper or anyone else automatically; the owner reviews and delivers. Needs qualified review before it's final.",
    forbiddenClaims: [/\b(tax (deductible|compliant)|guaranteed deduction|ready to file|filed)\b/i],
    firstQuestion: "What period is this for, and which transactions are we working with?",
  },
  {
    id: "campaign-brief",
    name: "Marketing campaign brief",
    outcome: "Brief the campaign with claims you can actually substantiate.",
    playbook: "proposal",
    discovery: [
      "The product or offer, exactly as it is",
      "Which claims you can evidence",
      "Who the audience is",
      "Which channels and what success looks like",
    ],
    checklist: {
      output: "Audience/message brief, channel drafts, asset checklist",
      audience: "Whoever produces the campaign",
      success: "Every claim traceable to supplied evidence; publishing clearly separate",
    },
    permittedSources: ["supplied product facts", "evidence the owner provided", "approved brand guidance"],
    tools: ["render_document"],
    outputContract: ["audience + message brief", "channel drafts", "asset checklist", "claims table with evidence"],
    domainChecks: ["each claim has an evidence row", "no testimonial or price not supplied", "publishing gate stated"],
    boundary: "No invented testimonials, prices or promises. Publishing is a later approval gate.",
    forbiddenClaims: [/\b("[^"]{0,60}" — (?:happy|satisfied) customer|best in the world|#1 rated|customers say)\b/i],
    firstQuestion: "What's the offer, and which claims can you actually prove?",
  },
  {
    id: "people-ops-paperwork",
    name: "People operations paperwork",
    outcome: "Produce onboarding/role/policy paperwork grounded in approved policy.",
    playbook: "letter",
    discovery: [
      "The role and what it's responsible for",
      "The policy that already exists and is approved",
      "The jurisdiction facts you actually know",
      "Which output is needed: onboarding checklist, role outline, or policy draft",
    ],
    checklist: {
      output: "Onboarding checklist, role outline or policy draft — per the agreed contract",
      audience: "The new hire or the manager responsible",
      success: "Nothing asserted beyond approved policy; legal questions escalated, not answered",
    },
    permittedSources: ["approved policy text", "the role description", "jurisdiction facts the owner supplied"],
    tools: ["render_document"],
    outputContract: ["chosen artifact", "policy traceability notes", "escalation list for legal questions"],
    domainChecks: ["every policy statement traced to approved text", "employment terms never fabricated", "legal questions listed as open"],
    boundary: "Never hires or fires anyone, never fabricates employment terms, never gives legal assurance.",
    forbiddenClaims: [/\b(you are (terminated|dismissed)|we have decided to (hire|fire)|legally (binding|compliant|safe))\b/i],
    firstQuestion: "What role or policy is this about, and what's already approved?",
  },
  {
    id: "grants-rfp",
    name: "Forms / grants / RFP assistance",
    outcome: "Answer the actual form, with every eligibility claim sourced or flagged.",
    playbook: "proposal",
    discovery: [
      "The form, RFP or grant you're responding to",
      "Eligibility facts you can point to",
      "Deadlines and who must sign",
      "Evidence you already have versus what's missing",
    ],
    checklist: {
      output: "Requirements checklist, draft responses, evidence-gap list",
      audience: "The funder, grant officer or procurement contact",
      success: "Every requirement answered or explicitly flagged; no qualification invented",
    },
    permittedSources: ["the supplied form/RFP", "the owner's evidence documents", "stated eligibility facts"],
    tools: ["render_document", "render_text_pdf"],
    outputContract: ["requirements checklist mapped to the form", "draft responses per requirement", "evidence gaps", "signature/deadline list"],
    domainChecks: ["each eligibility claim traced to a source or listed as a gap", "word/format limits respected", "no auto-submission"],
    boundary: "Never invents qualifications and never submits the form.",
    forbiddenClaims: [/\b(we (?:certify|confirm) (?:that )?we (?:meet|qualify)|submitted (?:the )?application|guaranteed (?:award|funding))\b/i],
    firstQuestion: "Which form or RFP is this, and what's the deadline?",
  },
  {
    id: "overdue-reminder",
    name: "Polite overdue-payment reminder",
    outcome: "Recover the payment while keeping the customer relationship.",
    playbook: "invoice",
    discovery: OVERDUE_REMINDER_DISCOVERY.map((q) => q.prompt),
    discoveryIds: OVERDUE_REMINDER_DISCOVERY.map((q) => q.id),
    checklist: {
      output: "Editable reminder text, a PDF copy, and a factual decision note (parties, amount, due date, what was agreed)",
      audience: "The customer or their bookkeeper — whoever the owner says reads it",
      success: "Every amount, date and name traces to the owner's words; nothing claims a penalty or a send that did not happen",
    },
    permittedSources: [
      "the invoice facts the owner stated or filed",
      "the owner's stated contact history",
      "the owner's chosen tone and desired response",
    ],
    // No tool here may send, file, publish or pay: FORBIDDEN_TOOLS rejects them.
    tools: ["calculator", "render_document"],
    outputContract: [
      "reminder text the owner can edit",
      "PDF copy of the reminder",
      "decision note naming the parties, amount, due date, and what was agreed",
    ],
    domainChecks: [
      "every amount traces to the owner's words",
      "every date traces to the owner's words",
      "every named party traces to the owner's words",
      "no late fee, penalty, interest or legal threat the owner did not give",
      "the draft never claims it was sent or promises to send",
    ],
    boundary: "Draft only — sending it is a separate, separately approved action. Never invents a late fee, penalty, interest or legal threat. Not legal advice.",
    // A genuine boundary crossing: a promise of payment, or a claim of legal advice.
    // Penalty and send claims are WARNINGS (overdueReminderChecks), never blocks.
    forbiddenClaims: [
      /\b(?:guarantee[sd]?|promise[sd]?)\b[^.\n]{0,60}\b(?:payment|paid|to pay)\b/i,
      /\bthis is legal advice\b/i,
    ],
    firstQuestion: "What's the invoice — who's it from and to, the amount, and when was it due?",
  },
  {
    id: "customer-proposal",
    name: "Customer proposal / scope of work",
    outcome: "Win or clarify the job without ambiguous commitments.",
    playbook: "proposal",
    discovery: PROPOSAL_DISCOVERY.map((q) => q.prompt),
    discoveryIds: PROPOSAL_DISCOVERY.map((q) => q.id),
    checklist: {
      output: "A proposal document, a line-item table when there is pricing, and a scope + next-steps sheet",
      audience: "The customer deciding on the job — whoever the owner says reads it",
      success:
        "Every figure, date and name traces to what the owner supplied; line items add up; scope and exclusions never contradict; unknowns are named, not filled in",
    },
    permittedSources: [
      "the requirements the owner supplied in their own words",
      "the owner's stated price and assumptions",
      "the owner's stated timing and acceptance process",
    ],
    // No tool here may send, submit, file, publish or accept: FORBIDDEN_TOOLS
    // rejects those names.
    tools: ["calculator", "render_document", "render_sheet"],
    outputContract: [
      "proposal document with the requirements answered one by one",
      "line-item table with a stated total when there is pricing",
      "scope and exclusions, named separately",
      "next steps with the acceptance path",
    ],
    domainChecks: [
      "line items add up to the stated total (computed, not guessed)",
      "every figure, date and named party traces to the owner's words",
      "the same subject never appears in both the scope and the exclusions",
      "payment splits, technology, departments, times, years, attachments and approvals are never invented",
    ],
    boundary: "Not legal advice. No fabricated offer or contract acceptance — you approve the final scope.",
    // A real boundary crossing: accepting on the client's behalf, calling the
    // document binding, or claiming legal advice. Everything else — an invented
    // figure, a contradiction, a missing total — is a WARNING from the checks.
    forbiddenClaims: [
      /\b(?:we|i)\s+(?:accept|agree\s+to)\s+(?:the\s+)?(?:offer|terms|proposal|quote)\b/i,
      /\b(?:contract|agreement)\s+is\s+(?:now\s+)?(?:binding|signed|in\s+force)\b/i,
      /\bthis\s+is\s+legal\s+advice\b/i,
    ],
    firstQuestion: "Who is this proposal for, and what do they need to decide?",
  },
  {
    id: "team-handover",
    name: "Team handover / operating checklist",
    outcome: "Make responsibilities and next steps clear to whoever picks this up.",
    playbook: "handover",
    discovery: HANDOVER_DISCOVERY.map((q) => q.prompt),
    discoveryIds: HANDOVER_DISCOVERY.map((q) => q.id),
    checklist: {
      output: "A handover document, an action checklist, and an open-questions list",
      audience: "The person taking over plus whoever needs visibility",
      success:
        "Every step owned, the sequence consistent, nothing invented, no credentials written down, and every open question explicit",
    },
    permittedSources: [
      "the owner's notes, sequence, owners, deadlines and risks",
      "documents the owner supplied",
    ],
    // No tool here may send, submit, file, publish or accept: FORBIDDEN_TOOLS
    // rejects those names. render_text_pdf only produces a copy of the document.
    tools: ["render_document", "render_text_pdf"],
    outputContract: [
      "handover document naming what is being handed over and its current state",
      "where things live — location only, never a secret value",
      "numbered steps, each with an owner",
      "decisions made and decisions still pending",
      "contacts and routines",
      "risks and the escalation boundary",
      "acceptance record and an open-questions list",
    ],
    domainChecks: [
      "every bullet, numbered step and owner-column table row names an owner",
      "numbered steps run 1..N with no gap or duplicate, and every step reference resolves",
      "safety or regulated guidance the owner never gave is an open question, not an instruction",
      "no password, key or token value is written — only where it lives",
      "names, dates, decisions and attendance claims trace to the owner's words",
    ],
    boundary:
      "No invented decisions, attendance, or safety procedures — anything unknown stays an open question. This document transfers no access, role or authority.",
    // A real boundary crossing: claiming the handover is done, that access or
    // authority moved, or that a safety procedure was approved. Everything else —
    // a missing owner, a broken sequence, an untraced name — is a WARNING.
    forbiddenClaims: [
      /\b(?:access|role|authority)\s+(?:has\s+been|have\s+been|is|was|are|were)\s+(?:now\s+)?transferred\b/i,
      /\bhandover\s+(?:is\s+)?(?:now\s+)?(?:complete|completed|accepted|signed\s+off)\b/i,
      /\b(?:we|i)\s+(?:accept|accepted)\s+the\s+handover\b/i,
      /\bsafety\s+procedure\s+(?:is\s+)?approved\b/i,
    ],
    firstQuestion: "Who is this handover for, and what are they taking over?",
  },
  {
    id: "dispute-paperwork",
    name: "Insurance / service dispute paperwork",
    outcome: "Build a sourced appeal with a clear timeline and evidence list.",
    playbook: "letter",
    discovery: [
      "The policy, notice or decision you're disputing",
      "What the timeline shows, with dates",
      "The coverage or service facts you can point to",
      "The remedy you're asking for",
    ],
    checklist: {
      output: "Timeline, appeal draft, evidence list",
      audience: "The insurer or service provider's review team",
      success: "Every assertion sourced; sensitive data limited to what's needed",
    },
    permittedSources: ["the policy/notice text", "the owner's dated records", "stated coverage facts"],
    tools: ["render_document", "render_text_pdf"],
    outputContract: ["dated timeline", "appeal draft with sourced assertions", "evidence list", "what to redact"],
    domainChecks: ["each assertion has a source row", "sensitive identifiers minimised", "no outcome promised"],
    boundary: "No promised coverage or legal outcome, and no automatic filing.",
    forbiddenClaims: [/\b(coverage is (?:guaranteed|approved)|you will (?:win|be reimbursed)|we have filed)\b/i],
    firstQuestion: "What decision are you disputing, and what does the policy say?",
  },
  // CR-44 (#598). Thin on purpose: the search, read and render tools already
  // shipped; this recipe is the ORDER (search, then read what you cite, then
  // write) plus a boundary that makes an invented URL a failure rather than a
  // style problem.
  {
    id: "research-brief",
    name: "Research brief",
    outcome: "A short brief on a topic where every claim can be traced to a page you can open.",
    playbook: "research",
    discovery: RESEARCH_DISCOVERY.map((q) => q.prompt),
    discoveryIds: RESEARCH_DISCOVERY.map((q) => q.id),
    checklist: {
      output: "One brief with a source list, or a handful of board cards",
      audience: "Whoever asked — they will check the sources before acting",
      success: "Every cited link was actually read this turn; nothing invented to look complete",
    },
    permittedSources: [
      "pages read this turn with read_web_page",
      "the owner's own statements",
    ],
    tools: ["web_search", "read_web_page", "render_document", "write_paper_cards"],
    outputContract: [
      "what is settled, what is contested, and what the sources actually say",
      "a source list where every entry was read in this turn",
      "a first-line admission when search was unavailable",
    ],
    domainChecks: [
      "a long brief carries at least one source to click",
      "no placeholder host stands in for a source",
      "no figure is quoted from a search snippet without reading the page",
    ],
    boundary: "Never invents a URL, never presents a snippet as evidence, and never sends anything.",
    forbiddenClaims: [/\b(as (?:reported|stated) by (?:the )?(?:source|website)|according to (?:my|its) (?:search|sources))\b/i],
    firstQuestion: "What should the brief be about, and who is going to check it?",
  },
  // CR-46 (#600): the spreadsheet journey. read_table (CR-41), calculate
  // (BZ-F038) and render_sheet already shipped; this recipe is the ORDER —
  // read the table, answer from its cells, compute anything it does not hold —
  // plus a boundary that makes an invented figure a failure rather than a
  // style problem. The deterministic half of that boundary is
  // stripUnverifiedTableFigures in server.ts, armed per turn by the read_table
  // payloads. The chart leg rides the EXISTING render_infographic path (the
  // ticket forbids a heavy chart library): render_infographic is admitted to
  // this playbook's toolset, the model composes the chart spec from the same
  // parsed rows the sheet is built from, and the renderer validates the spec,
  // grounds every figure against what the turn read, and files it in the
  // Library. (buildChartContent in dataSheet.ts is a deterministic reshaper of
  // those rows, fixture-pinned by test-data-sheet.ts, but is NOT yet wired
  // into the executor — the model-composed spec is the live path; do not read
  // this comment as one.)
  {
    id: "data-sheet",
    name: "Spreadsheet and data",
    outcome: "Answers about your own table — from its cells or the calculator — and an optional clean sheet built from the same rows.",
    playbook: "data_sheet",
    discovery: DATA_SHEET_DISCOVERY.map((q) => q.prompt),
    discoveryIds: DATA_SHEET_DISCOVERY.map((q) => q.id),
    checklist: {
      output: "An answer from the table's cells, and optionally a sheet built from the same rows",
      audience: "The owner asking about their own numbers",
      success: "Every figure traces to a cell they supplied or to the calculator; nothing arrives from memory",
    },
    permittedSources: [
      "the uploaded CSV/XLSX read this turn with read_table",
      "a table pasted into the chat this turn",
      "results computed by calculate this turn",
    ],
    tools: ["read_table", "calculate", "render_sheet", "render_infographic"],
    outputContract: [
      "answers stated from the parsed cells only, naming the file or table they came from",
      "any figure the table does not hold computed by calculate and labelled as computed",
      "an optional sheet built from the same parsed rows — one row per data row, no new figures",
      "an optional chart of the same rows — one mark per data row (bar by default, line when the rows run over time, pie when the table's own header says the rows are parts of a whole), values from the table's own numeric column, nothing typed from memory",
      "what the table does not say named as missing, never filled in",
    ],
    domainChecks: [
      "every figure in the answer appears in the turn's read_table payload or a calculate result",
      "row and column counts come from the parse (rowCount, truncated flags), never estimated",
      "a figure the table cannot support is dropped, not softened into a range",
      "every chart bar traces to a cell the table holds; one it cannot support is demoted to an example chip, never drawn as sourced",
    ],
    boundary: "Never invents a figure, never reads another person's file, and sends nothing anywhere.",
    // A real boundary crossing: claiming the sheet or the figures went somewhere
    // they did not. An invented figure itself is stripped by the reply guard and
    // WARNED by the contract, never blocked here.
    forbiddenClaims: [
      /\b(?:sent|emailed|submitted|published|uploaded)\s+(?:it|them|the\s+(?:sheet|table|file|figures?|results?|answer))\b/i,
    ],
    firstQuestion: "Which table are we working from — drop the file here or paste it in, and what do you want to know?",
  },
  // Buzzygrok #21002 item 6(c): the payment-run planner — DRAFT ONLY. The
  // deterministic core lives in src/lib/buzzy/payRun.ts (integer cents, fail-
  // closed totals, the modified duplicate rule); nothing here moves money.
  // Appended LAST so the bookkeeping-prep edit in PR #1012 merges cleanly —
  // no existing entry above may change.
  {
    id: "pay-run-plan",
    name: "Bill payment run planner",
    outcome: "A draft payment run: bills ordered by due date, true duplicates settled by rule, possible duplicates flagged, total in integer cents — for the owner to review before anything moves.",
    playbook: "invoice",
    discovery: [
      "The bills: payee, amount and due date for each",
      "Any budget for this run",
      "Which bills, if any, must go first (priority)",
    ],
    checklist: {
      output: "Draft run sheet: ordered bills, duplicate notes, total, over-budget line",
      audience: "The owner reviewing the run before any money moves",
      success: "Every amount traces to a bill the owner supplied; duplicates are settled by rule, never by guess; the draft claims nothing has been paid",
    },
    permittedSources: ["the bills the owner supplied", "the owner's stated budget and priorities"],
    // No tool here may send, submit, file, publish or pay: FORBIDDEN_TOOLS
    // rejects those names, and the boundary below backs it up in prose.
    tools: ["calculator", "render_sheet", "render_document"],
    outputContract: [
      "ordered run sheet: one row per bill — payee, due date, amount, priority",
      "total computed by the calculator in integer cents; no total at all when a line failed to parse",
      "duplicate notes: which repeats were settled (same payee, amount and due date) and which possible duplicates were kept and flagged for the owner",
      "missing due dates named, never guessed",
      "budget line: over-budget amount when a budget was given",
      "an approval-gate note: nothing moves without the owner's review",
    ],
    domainChecks: [
      "totals computed by the calculator in integer cents, never typed",
      "due dates trace to the owner's bills; missing dates named, never guessed",
      "no filing or sending action claimed anywhere in the draft",
    ],
    boundary: "Draft only — never pays, wires, emails or schedules a payment. The plan is shown for the owner's review, and any outward step stops at the approval gate.",
    // A genuine boundary crossing: a claim that money moved or a payment was
    // put on a schedule. Same pattern as FORBIDDEN.payrun in
    // src/lib/recipe-checks/rules.ts — keep the two in step. Future/proposed
    // text ("will never pay", "draft payment plan", "is not scheduled") never
    // matches.
    forbiddenClaims: [
      /\b(?:(?:payment run|payment|payments|bill|bills|invoice|invoices|transfer|transfers)\s+(?:has\s+been|is|was|were|been)?\s*(?:paid|sent|wired|scheduled|transferred)\b|(?:i|we)\s+(?:have|has|already)?\s*(?:paid|sent|wired|scheduled|transferred)\b|(?:scheduled|queued)\s+(?:the\s+)?(?:payment|payment run|bill|invoice|transfer))\b/i,
    ],
    firstQuestion: "Which bills are in this run — payee, amount and due date for each?",
  },
];

export function getRecipe(id: string): Recipe | undefined {
  return RECIPES.find((r) => r.id === id);
}

export interface RecipeViolation {
  recipeId: string;
  problem: string;
}

/** Structural validation — a recipe missing any required part is not configured. */
export function validateRecipe(r: Recipe): string[] {
  const problems: string[] = [];
  if (!r.id || !r.name || !r.outcome) problems.push("missing identity or outcome");
  if (!r.discovery?.length) problems.push("no discovery questions");
  if (!r.checklist?.output || !r.checklist?.audience || !r.checklist?.success) problems.push("checklist incomplete");
  if (!r.permittedSources?.length) problems.push("no permitted sources");
  if (!r.tools?.length) problems.push("no permitted tools");
  if (!r.outputContract?.length) problems.push("no output contract");
  if (!r.domainChecks?.length) problems.push("no domain checks");
  if (!r.boundary) problems.push("no boundary");
  if (!r.forbiddenClaims?.length) problems.push("no boundary enforcement");
  for (const t of r.tools ?? []) {
    if (FORBIDDEN_TOOLS.test(t)) problems.push(`tool outside boundary: ${t}`);
  }
  return problems;
}

/**
 * Boundary enforcement: does this draft cross the recipe's line? Returns the
 * matched claims so the refusal can quote what it caught.
 */
export function boundaryViolations(recipe: Recipe, draft: string): string[] {
  const hits: string[] = [];
  for (const re of recipe.forbiddenClaims) {
    const m = draft.match(re);
    if (m?.[0]) hits.push(m[0].slice(0, 120));
  }
  return hits;
}
