/**
 * BZ-F028 — three fully working starter journeys.
 *
 * The owner starts from an OUTCOME, not an expert shelf or a taxonomy quiz.
 * Each starter declares its human outcome, the discovery questions that
 * actually change the work, the outputs that get retained, the checks that
 * must pass, and the boundary (what this never does by itself). Checks reuse
 * the existing playbook implementations (src/lib/buzzy/playbooks.ts) rather
 * than duplicating them.
 */

import { OVERDUE_REMINDER_DISCOVERY } from "./overdueReminder";
import { PROPOSAL_DISCOVERY } from "./customerProposal";
import { HANDOVER_DISCOVERY } from "./teamHandover";
import { QUOTE_DISCOVERY } from "./quoteComparison";
import { MEETING_DISCOVERY } from "./meetingCapture";
import { RESEARCH_DISCOVERY } from "./researchBrief";
import { DATA_SHEET_DISCOVERY } from "./dataSheet";
import { COMPLAINT_DISCOVERY } from "./complaintResolution";

export interface Starter {
  id: string;
  name: string;
  outcome: string;
  /** Playbook type whose guidance/checks apply (see TYPE_PLAYBOOKS). */
  playbook: string;
  discovery: string[];
  outputs: string[];
  requiredChecks: string[];
  boundary: string;
  /** First question shown when the journey starts. */
  firstQuestion: string;
}

/** A journey's discovery question with the stable id its answers persist under. */
export interface JourneyDiscoveryQuestion {
  id: string;
  prompt: string;
}

/**
 * The discovery questions for a journey id, whether the work item was started
 * as a starter (`/api/buzzy/starters/:id/start`) or as a recipe
 * (`/api/buzzy/recipes/:id/start`). ONE lookup, because the same journey can
 * arrive through either door and the answers must persist under the same ids.
 *
 * Returns [] for an id that is not a configured journey — the generic path.
 */
export function discoveryFor(id: string | null | undefined): JourneyDiscoveryQuestion[] {
  if (!id) return [];
  if (id === "overdue-reminder") return OVERDUE_REMINDER_DISCOVERY;
  if (id === "customer-proposal") return PROPOSAL_DISCOVERY;
  if (id === "team-handover") return HANDOVER_DISCOVERY;
  // #202: the comparison arrives through /api/buzzy/recipes/quote-comparison/start
  // (the browse pane's Start) and through the starter door, and both must persist
  // answers under the same five ids.
  if (id === "quote-comparison") return QUOTE_DISCOVERY;
  // CR-47 (#601): the meeting journey arrives through either door and persists
  // its answers under the same five ids.
  if (id === "meeting-capture") return MEETING_DISCOVERY;
  // CR-46 (#600): the data-sheet journey arrives through either door and
  // persists its answers under the same three ids.
  if (id === "data-sheet") return DATA_SHEET_DISCOVERY;
  // CR-44 (#598): research-brief shipped in #697 and registered its discovery
  // questions on BOTH the recipe and the starter, but this lookup never learned
  // the id — so the journey started with no questions through either door while
  // its own recipe declared four. Found by the #203 starter test, which asserts
  // the three views of the ids agree.
  if (id === "research-brief") return RESEARCH_DISCOVERY;
  // #203 (BZ-J05): the complaint journey arrives through either door — the
  // browse pane's Start posts to /api/buzzy/recipes/complaint-resolution/start
  // and the starter door posts to /api/buzzy/starters/complaint-resolution/start
  // — and both must persist answers under the same five ids.
  if (id === "complaint-resolution") return COMPLAINT_DISCOVERY;
  return [];
}

/** The journey id on a work item, from either key. Never both: don't guess. */
export function journeyIdFromData(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (typeof d.starter === "string" && d.starter) return d.starter;
  if (typeof d.recipe === "string" && d.recipe) return d.recipe;
  return null;
}


export const STARTERS: Starter[] = [
  {
    id: "overdue-reminder",
    name: "Polite overdue-payment reminder",
    outcome: "Recover the payment while keeping the customer relationship.",
    playbook: "invoice",
    discovery: OVERDUE_REMINDER_DISCOVERY.map((q) => q.prompt),
    outputs: [
      "Editable reminder text",
      "A PDF copy of the reminder",
      "A factual decision note: amount, date, parties, what was agreed",
    ],
    requiredChecks: [
      "Amount and date accuracy against the invoice you filed",
      "Parties named correctly",
      "No invented penalty, late fee, or promise",
    ],
    boundary: "Draft only — sending it is a separate, separately approved action. Not legal advice.",
    firstQuestion: "What's the invoice — who's it from and to, the amount, and when was it due?",
  },
  {
    id: "customer-proposal",
    name: "Customer proposal / scope of work",
    outcome: "Win or clarify the job without ambiguous commitments.",
    playbook: "proposal",
    discovery: PROPOSAL_DISCOVERY.map((q) => q.prompt),
    outputs: [
      "A proposal document",
      "A line-item table when there is pricing",
      "A scope + next-steps sheet",
    ],
    requiredChecks: [
      "Line items add up to the stated total (computed, not guessed)",
      "Supplied facts stay as supplied — no invented numbers",
      "Scope and exclusions agree with each other",
      "Unknowns are named, not fabricated",
      "A delivery day, cadence or working-day convention the owner did not state stays one bracketed placeholder — [Delivery date] — never \"the fifth business day\"",
      "A sparse brief makes a sparse document: add no service, metric, duration, contract term or \"ongoing / no end date\" status the owner did not state — bracket it instead",
      "Scope and exclusions are bullet lists, one subject per bullet — never a prose paragraph that names several",
    ],
    boundary: "Not legal advice. No fabricated offer or contract acceptance — you approve the final scope.",
    firstQuestion: "Who is this proposal for, and what do they need to decide?",
  },
  {
    id: "team-handover",
    name: "Team handover / operating checklist",
    outcome: "Make responsibilities and next steps clear to whoever picks this up.",
    playbook: "handover",
    discovery: HANDOVER_DISCOVERY.map((q) => q.prompt),
    outputs: [
      "A handover document",
      "An action checklist",
      "An open-questions list",
    ],
    requiredChecks: [
      "Every step has an owner",
      "The sequence is complete and consistent",
      "Unsafe or regulated guidance is excluded, not improvised",
      "No password, key or token value is written — only where it lives",
      "Names, dates, decisions and attendance trace to your words",
    ],
    boundary: "No invented decisions, attendance, or safety procedures — anything unknown stays an open question.",
    firstQuestion: "Who is this handover for, and what are they taking over?",
  },
  {
    id: "quote-comparison",
    name: "Supplier / vendor quote comparison",
    outcome: "Choose between quotes on comparable terms, with the gaps named.",
    // #202: the buyer-side playbook. The seller's `quote` playbook is untouched.
    playbook: "quote_comparison",
    discovery: QUOTE_DISCOVERY.map((q) => q.prompt),
    outputs: [
      "A sourced comparison table",
      "A missing-terms list",
      "A recommendation with its stated basis",
      "An open-decisions list",
    ],
    requiredChecks: [
      "Every quote is compared on the same quantity and unit — a conversion is shown in the row, never applied silently",
      "Every extended price and total is computed, and a stated total that disagrees names both numbers",
      "Every figure carries the quote it came from — a figure with no source is not a row",
      "A term a quote leaves out is named as missing for THAT quote, never filled from another supplier's terms",
      "The recommendation cites your criteria and the numbers — never a guaranteed or best price, a supplier confirmation, or an order placed",
    ],
    boundary: "Never invents a price or a term. No supplier is contacted and nothing is ordered.",
    firstQuestion: "Which quotes are you comparing, and what do you need them judged on?",
  },
  {
    // CR-47 (#601): the executable journey #204 described. The sealed
    // marketplace recipe (meeting-action-pack) stays the parent; this starter
    // is the chat-loop journey with executable checks (meetingCapture.ts).
    id: "meeting-capture",
    name: "Meeting capture",
    outcome: "Turn notes or a transcript into minutes you can correct, then put agreed actions on the board.",
    playbook: "meeting",
    discovery: MEETING_DISCOVERY.map((q) => q.prompt),
    outputs: [
      "Minutes: attendees, decisions, actions with owners and dates, next agenda",
      "Action cards on the board for the confirmed actions",
    ],
    requiredChecks: [
      "No attendance asserted absent from the notes",
      "No decision recorded that the notes do not state",
      "No action recorded that the notes do not state",
      "Every action has a stated owner",
    ],
    boundary:
      "Never infers who attended, never invents a decision or an action nobody recorded, and never presents an action without its stated owner.",
    firstQuestion: "Whose notes are these, and what was decided?",
  },
  // CR-44 (#598): the same journey through the starter door.
  {
    id: "research-brief",
    name: "Research brief",
    outcome: "Search the web, read what you cite, and get a brief whose sources you can open.",
    playbook: "research",
    discovery: RESEARCH_DISCOVERY.map((q) => q.prompt),
    outputs: [
      "A short brief: what is settled, what is contested, what the sources say",
      "A source list, each link read this turn",
    ],
    requiredChecks: [
      "Every cited link was read in this turn",
      "No placeholder host stands in for a source",
      "Search unavailable is stated, not papered over",
    ],
    boundary:
      "Never invents a URL or a figure, never presents a snippet as evidence, and never sends the brief anywhere.",
    firstQuestion: "What should the brief be about, and who is going to check it?",
  },
  // CR-46 (#600): the same journey through the starter door.
  {
    id: "data-sheet",
    name: "Spreadsheet and data",
    outcome: "Ask questions about your own CSV or Excel file and get answers from its cells — plus an optional clean sheet built from the same rows.",
    playbook: "data_sheet",
    discovery: DATA_SHEET_DISCOVERY.map((q) => q.prompt),
    outputs: [
      "Answers from the parsed cells, or from calculate when the table does not hold the figure",
      "An optional .xlsx sheet built from the same rows",
    ],
    requiredChecks: [
      "Every figure comes from a cell of the table read this turn, or from the calculator — never from memory",
      "A figure the table does not hold is dropped before the owner sees it, not softened into a range",
      "Row and column limits are reported from the parse, never estimated",
      "Another account's file is refused, not read around",
    ],
    boundary: "Never invents a figure, never reads another person's file, and sends nothing anywhere.",
    firstQuestion: "Which table are we working from — drop the file here or paste it in, and what do you want to know?",
  },
  // #203 (BZ-J05): the complaint journey through the starter door. Same id and
  // the same five discovery ids as the recipe, so either door persists one
  // answer set. The four checks are executable in complaintResolution.ts.
  {
    id: "complaint-resolution",
    name: "Customer complaint resolution",
    outcome:
      "Answer a complaint with the facts you can support and the options you actually have — no promise you have not authorised.",
    playbook: "complaint_resolution",
    discovery: COMPLAINT_DISCOVERY.map((q) => q.prompt),
    outputs: [
      "A response draft you can edit, in your voice",
      "An issue timeline with every date sourced",
      "A proposed-options list, each with what it requires of you",
    ],
    requiredChecks: [
      "Facts and suggestions are labelled separately — a proposed remedy is never written as a decision",
      "Every refund, credit or compensation amount traces to the authority you stated",
      "Every date traces to the history you supplied",
      "The draft never claims the reply was sent and never admits liability on your behalf",
    ],
    boundary:
      "Draft only — sending it, and granting any refund or credit, are separate, separately approved actions. No invented admission, promise or compensation. Not legal advice.",
    firstQuestion: "What did the customer say, and what are you willing to offer?",
  },
  // #204 (BZ-J06, umbrella #165): the weekly operations meeting action pack
  // through the starter door. It shares the sealed recipe's id, so both start
  // routes resolve one journey with no route edits — the pattern #203 set for
  // complaint-resolution. It complements meeting-capture (#601), not it: that
  // starter is the minutes-and-board-cards journey; this one is the data-only
  // pack (summary, recorded decisions apart from proposed actions, owners,
  // follow-up agenda) on the presentation playbook.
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
    outputs: [
      "A summary of what the meeting covered",
      "A decision list — recorded decisions kept apart from proposed actions",
      "An action list with the owner and date each was given",
      "A follow-up agenda and an open-questions list",
    ],
    requiredChecks: [
      "Every action carries the owner the notes name — an ownerless action is flagged, never assigned to a guess",
      "Every date traces to the notes; a date nobody stated stays a bracketed placeholder or an open question",
      "Recorded decisions are listed apart from proposed actions — a proposal is never written as a decision",
      "No attendance asserted absent from the source, and names come only from the notes",
      "Open questions are listed, not answered with invented facts",
    ],
    boundary:
      "Draft pack only — it never sends messages, never books the calendar and never invites anyone; sending and booking are separate, separately approved actions.",
    firstQuestion: "Whose notes are these, and what was decided?",
  },
];

export function getStarter(id: string): Starter | undefined {
  return STARTERS.find((s) => s.id === id);
}

/**
 * The starter's own rules, for the turn's system prompt.
 *
 * Until this existed, `requiredChecks` and `discovery` were display metadata only:
 * the start route stored `{starter, outcome, boundary}` in `buzzy_jobs.data` and no
 * server code read any of it, so a starter turn ran on the generic BeeZilla prompt.
 * Measured on `c37aaa45`: all three starter documents invented specifics the person
 * never supplied — a 50/25/25 payment schedule, "mobile-responsive web application",
 * an "EOD" cutoff, a "finance department", and "I've attached a copy of the invoice"
 * with no attachment (#199/#200/#201, Pippin review 2026-12-02).
 *
 * Returns "" for an unknown id, so a caller can append it unconditionally.
 */
export function starterRulesBlock(id: string | null | undefined): string {
  const s = id ? getStarter(id) : undefined;
  if (!s) return "";
  return (
    "\n\nThis conversation is the customer's own **" + s.name + "** journey. Its outcome: " +
    s.outcome +
    "\nThe rules this journey is judged by — they outrank your general habits:\n- " +
    s.requiredChecks.join("\n- ") +
    "\nAny detail the person has not given you stays a bracketed placeholder that names the missing fact and nothing else — [Amount], [Payment schedule], [Start date] — or an open question in the document. Never put an example, a percentage, a split, a range, a price or any other value inside the brackets: an example in a placeholder reads to the client as a term they agreed to. Do not invent a number, a payment schedule, a " +
    "technology, a department, a time of day, a year, an attachment or an approval — if it " +
    "was not said, it does not appear as fact. A milestone the person stated relative to the start (\"week four\") stays relative — never turn it into a calendar date you worked out. A system, platform or connection method they did not name stays unnamed or bracketed. A shorter truthful document beats a complete " +
    "invented one.\nBoundary to respect and to repeat when asked: " + s.boundary
  );
}
