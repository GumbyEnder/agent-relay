/**
 * Buzzy per-type playbooks (plan doc 23, "per-type depth").
 *
 * DATA, not code paths: each job type declares its extra discovery questions,
 * preferred artifact shape, and built-in approval-time checks. Adding a type
 * is adding an entry — never a branch. No playbook can grow special-case
 * behavior that skips the approval gate.
 *
 * The four core decisions (challenge/difficulties/who_involved/end_goal)
 * stay universal and FIRST; playbook questions slot in after them.
 */

import { ownerAssignedCheck } from "./ownerCoverage";
import {
  HANDOVER_DISCOVERY,
  ownersOnStepsCheck,
  sequenceConsistentCheck,
  unsupportedGuidanceCheck,
  credentialsNotWrittenCheck,
  handoverFactsCheck,
} from "./teamHandover";
import {
  QUOTE_DISCOVERY,
  comparableBasisCheck,
  computedTotalsCheck,
  figuresSourcedCheck,
  missingTermsCheck,
  recommendationGroundedCheck,
} from "./quoteComparison";
import { RESEARCH_DISCOVERY, RESEARCH_RULE, researchShapeCheck } from "./researchBrief";
import { DATA_SHEET_DISCOVERY, DATA_SHEET_RULE } from "./dataSheet";
import { COMPLAINT_DISCOVERY, COMPLAINT_RULE, complaintChecks } from "./complaintResolution";
import {
  MEETING_DISCOVERY,
  attendanceSourcedCheck,
  decisionsSourcedCheck,
  actionsSourcedCheck,
  actionsOwnedCheck,
} from "./meetingCapture";

export interface PlaybookQuestion {
  /** Slot id for memory (extends REQUIRED/DEEPENING slots for this job only). */
  id: string;
  prompt: string;
}

export interface PlaybookCheck {
  /** Run at approval time; verdict surfaces in the "I checked" lines. */
  id: string;
  label: string;
  /** Deterministic check against the draft + owner text. */
  run: (draft: string, ownerText: string) => { verdict: "verified" | "stated" | "warning"; detail: string };
}

export interface Playbook {
  /** Civilian name the harness uses for this kind of work. */
  name: string;
  /** Extra discovery questions, asked after the core four. */
  extraQuestions: PlaybookQuestion[];
  /** Preferred artifact shape for render_document/render_sheet/render_presentation. */
  artifactHint: string;
  /** Mandatory draft language (e.g. the not-a-lawyer note). */
  requiredPhrases?: Array<{ phrase: RegExp; note: string }>;
  /** Optional per-type checks beyond the universal three. */
  checks?: PlaybookCheck[];
  /** Recipient register hint for the draft (artifact register, not harness register). */
  registerHint?: string;
}

/** Deterministic per-type checks — same standard as reviewDraft's universal three. */
function moneyMathCheck(draft: string): { verdict: "verified" | "stated" | "warning"; detail: string } {
  // Price math in the draft is renderer-computed when produced via render_sheet;
  // in plain drafts, flag amounts that look like totals the model may have summed.
  const totals = draft.match(/\btotal(?:ing)?[^.\n]*\$?\s?[0-9][0-9,]*(?:\.[0-9]{2})?/gi);
  return {
    verdict: totals && totals.length > 0 ? "warning" : "stated",
    detail: totals?.length
      ? "Draft states totals in prose — prefer the Excel renderer so the math is computed, not typed."
      : "No prose totals — price math is safe.",
  };
}

function clausesTracedCheck(draft: string, ownerText: string): { verdict: "verified" | "stated" | "warning"; detail: string } {
  // A contract clause is 'traced' when its key nouns appear in what the owner said.
  const clauseWords = draft.match(/\b([A-Z][a-z]+(?:ty|ment|nce|tion))\b/g) ?? [];
  const owner = ownerText.toLowerCase();
  const untraced = clauseWords.filter((w) => !owner.includes(w.toLowerCase()));
  return {
    verdict: untraced.length > 6 ? "warning" : "verified",
    detail:
      untraced.length > 6
        ? "Several terms don't trace to anything you said — review each before signing anything."
        : "Clauses trace to your statements.",
  };
}

function payRangeCheck(draft: string, ownerText: string): { verdict: "verified" | "stated" | "warning"; detail: string } {
  const hasPay = /\$\s?[0-9]|[0-9]+k\b/i.test(draft);
  const ownerStated = /\$\s?[0-9]|[0-9]+k\b|salary|pay range|hourly/i.test(ownerText);
  return {
    verdict: !hasPay ? "stated" : ownerStated ? "verified" : "warning",
    detail: !hasPay
      ? "No pay figures included."
      : ownerStated
        ? "Pay figures came from you."
        : "Pay figures appear without you stating them — remove or confirm them.",
  };
}

function lengthCheck(maxWords: number) {
  return (draft: string): { verdict: "verified" | "stated" | "warning"; detail: string } => {
    const words = draft.split(/\s+/).filter(Boolean).length;
    return {
      verdict: words <= maxWords ? "verified" : "warning",
      detail:
        words <= maxWords
          ? `Length is fine (${words} words).`
          : `This runs ${words} words — letters that go on are letters that get skimmed. Tighten it.`,
    };
  };
}

export const TYPE_PLAYBOOKS: Record<string, Playbook> = {
  quote: {
    name: "a quote",
    extraQuestions: [
      { id: "scope_exclusions", prompt: "What is NOT included in this price?" },
      { id: "payment_schedule", prompt: "How do you want to be paid — deposit, milestones, on completion?" },
      { id: "price_holds", prompt: "How long does this price hold?" },
    ],
    artifactHint: "One-page .docx plus a line-item .xlsx — use render_sheet for the numbers so the math is computed.",
    checks: [{ id: "price_math", label: "Price math", run: moneyMathCheck }],
  },
  // #202: the BUYER's playbook. `quote` above stays exactly as it was (it is
  // the seller's interview: what is excluded, how you want to be paid, how long
  // the price holds). A comparison asks different questions and runs different
  // checks, so it gets its own key — the same split #201 made for `handover`.
  quote_comparison: {
    name: "a quote comparison",
    extraQuestions: QUOTE_DISCOVERY.map((q) => ({ id: q.id, prompt: q.prompt })),
    artifactHint:
      ".docx comparison document plus an .xlsx via render_sheet: a comparison table with one row per item (quantity and unit), one column per supplier, and a source column naming each quote; each supplier's computed total; a missing-terms section (delivery, tax basis, validity, lead time, payment) that says \"Not stated in <quote>\" where a quote is silent; a recommendation with its stated basis; and the open decisions. Never assume a tax rate or a currency rate: if a quote is ex tax and the rate is not stated, say the like-for-like total cannot be computed and leave it open. No offer, no order, no supplier contact.",
    // The five checks the starter promises in prose, executable and warning —
    // they never block the owner's approval.
    checks: [
      { id: "comparable_basis", label: "Comparable basis", run: comparableBasisCheck },
      { id: "computed_totals", label: "Computed totals", run: computedTotalsCheck },
      { id: "figures_sourced", label: "Figures sourced", run: figuresSourcedCheck },
      { id: "missing_terms", label: "Missing terms", run: missingTermsCheck },
      { id: "recommendation_grounded", label: "Recommendation grounded", run: recommendationGroundedCheck },
    ],
  },
  contract: {
    name: "an agreement",
    extraQuestions: [
      { id: "signing_parties", prompt: "Who signs this — you, and who on their side?" },
      { id: "cancellation", prompt: "What happens if either side cancels?" },
    ],
    artifactHint: "Formal .docx in the recipient's register — this document speaks to a lawyer, not to you.",
    requiredPhrases: [{ phrase: /not a lawyer|not legal advice/i, note: "The 'I'm not a lawyer' note is mandatory on agreements." }],
    checks: [{ id: "clauses_traced", label: "Clauses", run: clausesTracedCheck }],
    registerHint: "Formal, precise, recipient-facing.",
  },
  proposal: {
    name: "a proposal",
    extraQuestions: [
      { id: "decision_maker", prompt: "Who makes the final call on this?" },
      { id: "deadline", prompt: "When do they need to decide by?" },
      { id: "alternatives", prompt: "What else are they considering, if you know?" },
    ],
    artifactHint: "Multi-section .docx; offer a .pptx summary when the audience will present it.",
    // #200: the customer proposal's own four executable checks live in
    // customerProposal.ts and are wired by the journey, not this table. These
    // two stay exactly as they were; the handover has its own playbook now.
    checks: [
      { id: "price_math", label: "Price math", run: moneyMathCheck },
      { id: "owners_assigned", label: "Owners", run: ownerAssignedCheck },
    ],
  },
  handover: {
    name: "a handover",
    extraQuestions: HANDOVER_DISCOVERY.map((q) => ({ id: q.id, prompt: q.prompt })),
    artifactHint:
      ".docx handover document with what is being handed over, current state, where things live (location, never secrets), numbered steps with owners, decisions made vs pending, contacts, routines, risks, boundaries/escalation, acceptance record and open questions. No pricing, no offer, no presentation.",
    // #201: the five checks are the ones the starter promised in prose. They are
    // executable and warn — they never block the approval.
    checks: [
      { id: "owners_on_steps", label: "Owners on steps", run: ownersOnStepsCheck },
      { id: "sequence_consistent", label: "Sequence consistent", run: sequenceConsistentCheck },
      { id: "unsupported_guidance", label: "Unsafe guidance", run: unsupportedGuidanceCheck },
      { id: "credentials_not_written", label: "Credentials not written", run: credentialsNotWrittenCheck },
      { id: "handover_facts", label: "Handover facts", run: handoverFactsCheck },
    ],
  },
  // CR-47 (#601): the meeting capture journey's own playbook. The four checks
  // are the ones the starter promises in prose — executable and warning, they
  // never block the owner's approval.
  meeting: {
    name: "meeting minutes",
    extraQuestions: MEETING_DISCOVERY.map((q) => ({ id: q.id, prompt: q.prompt })),
    artifactHint:
      ".docx minutes document: attendees only when the notes state them, decisions only what the notes record, actions each with the owner and date the notes state, and the next agenda when the notes state one. Never invent attendance, a decision, an action, an owner or a date; an action with no stated owner is an open question. No calendar, no email, no send.",
    checks: [
      { id: "attendance_sourced", label: "Attendance sourced", run: attendanceSourcedCheck },
      { id: "decisions_sourced", label: "Decisions sourced", run: decisionsSourcedCheck },
      { id: "actions_sourced", label: "Actions sourced", run: actionsSourcedCheck },
      { id: "actions_owned", label: "Actions owned", run: actionsOwnedCheck },
    ],
  },
  invoice: {
    name: "an invoice",
    extraQuestions: [
      { id: "tax_treatment", prompt: "How do you handle tax on this — rate and what it applies to?" },
      { id: "due_date", prompt: "When is payment due?" },
      { id: "late_fee", prompt: "Any late-fee policy to state?" },
    ],
    artifactHint: ".xlsx primary via render_sheet (the renderer computes tax and totals — never type totals in prose), .docx cover note optional.",
    checks: [{ id: "price_math", label: "Price math", run: moneyMathCheck }],
  },
  letter: {
    name: "a letter",
    extraQuestions: [
      { id: "recipient_relationship", prompt: "How well do you know the recipient?" },
      { id: "desired_outcome", prompt: "What should they do after reading it?" },
    ],
    artifactHint: "Plain .docx — short enough to read on a phone.",
    checks: [{ id: "length", label: "Length", run: lengthCheck(350) }],
  },
  job_posting: {
    name: "a job description",
    extraQuestions: [
      { id: "posting_venue", prompt: "Where will this be posted?" },
      { id: "must_haves", prompt: "Must-haves versus nice-to-haves?" },
    ],
    artifactHint: ".docx with clear sections.",
    checks: [{ id: "pay_range", label: "Pay range", run: payRangeCheck }],
  },
  // CR-44 (#598): a brief is a different promise from a letter — the deliverable
  // is provenance, not prose. The check is about the SHAPE of a brief (a long
  // piece with nothing to click, or a placeholder host) because the read-set rule
  // is already enforced once, for every reply, by stripUnreadCitations.
  research: {
    name: "a research brief",
    extraQuestions: RESEARCH_DISCOVERY.map((q) => ({ id: q.id, prompt: q.prompt })),
    artifactHint: `${RESEARCH_RULE} One page unless the owner asked for more: what is settled, what is contested, what the sources actually say, and a source list. Read a page before quoting a figure from it; a snippet is a lead, never evidence. If search is unavailable, say so in the first line.`,
    checks: [{ id: "brief_shape", label: "Sources in the brief", run: researchShapeCheck }],
  },
  // CR-46 (#600): a data job answers from the person's own table or the
  // calculator — nothing arrives from memory. The deterministic half of that
  // rule lives in server.ts (stripUnverifiedTableFigures), armed per turn by the
  // read_table payloads; this block is the prompt-side companion, the same
  // divide the research playbook keeps (its guard runs on every reply).
  data_sheet: {
    name: "a spreadsheet and data job",
    extraQuestions: DATA_SHEET_DISCOVERY.map((q) => ({ id: q.id, prompt: q.prompt })),
    artifactHint: `${DATA_SHEET_RULE} Name the file or table each answer comes from. A sheet you offer is built from the same rows read_table returned — one row per data row, no new figures — and its totals are the renderer's computed ones, never typed. A chart you offer is the same rows in chart shape — render_infographic from the table's own numeric column, never a figure typed from memory.`,
    checks: [],
  },
  presentation: {
    name: "a presentation",
    extraQuestions: [
      { id: "audience", prompt: "Who will see this?" },
      { id: "occasion", prompt: "What's the occasion?" },
      { id: "length", prompt: "How long should it run — how many slides or minutes?" },
      { id: "decision", prompt: "What must the audience decide or do after?" },
    ],
    artifactHint: ".pptx via render_presentation — respect the stated slide count (hard cap 30).",
    checks: [],
  },
  // #203 (BZ-J05): the complaint's own playbook. `letter`'s single check was a
  // word count; a complaint reply is judged on whether an offer reads as a
  // decision, whether an amount was authorised, whether a date is in the record,
  // and whether the draft claims it was sent. The four checks are executable and
  // warn — they never block the owner's approval.
  complaint_resolution: {
    name: "a customer complaint reply",
    extraQuestions: COMPLAINT_DISCOVERY.map((q) => ({ id: q.id, prompt: q.prompt })),
    artifactHint: `.docx reply with three labelled sections: Facts (what the record and your account show, each with the date the record gives), Options (each remedy you could choose, labelled as a suggestion and noting what it needs — your authority, an amount you stated, or someone else's approval), and Next step. ${COMPLAINT_RULE} No send, no submission, no credit note issued: sending and granting anything are separate decisions the owner makes.`,
    checks: [
      { id: "facts_labelled", label: "Facts and suggestions labelled", run: (draft: string) => complaintChecks(draft)[0] },
      { id: "refund_authority", label: "Amounts trace to your authority", run: (draft: string, owner: string) => complaintChecks(draft, owner)[1] },
      { id: "dates_sourced", label: "Dates traced", run: (draft: string, owner: string) => complaintChecks(draft, owner)[2] },
      { id: "no_send_or_admission", label: "Not sent, nothing admitted", run: (draft: string) => complaintChecks(draft)[3] },
    ],
  },
};

/** Recipe-specific guidance: the reminder's own interview replaces the playbook's. */
export interface RecipeGuidance {
  name: string;
  outputContract: string[];
  boundary: string;
  /** The recipe's discovery questions, in order. */
  questions: string[];
  /** Answers already captured (id → owner's words). */
  answers?: Record<string, string>;
  /**
   * The journey's own "never state this" sentence. Omitted for the overdue
   * reminder, whose penalty sentence below is unchanged byte for byte; the
   * proposal supplies its own list instead of inheriting the reminder's.
   */
  neverState?: string;
}

/** Civilian guidance block appended to the system prompt for this job type. */
export function playbookGuidance(
  jobType: string,
  opts: { questions?: boolean; recipe?: RecipeGuidance } = {},
): string {
  // A configured recipe owns its interview and its deliverable shape. The
  // invoice playbook's extra questions (tax, due date, late fee) must never
  // replace the reminder interview — `late_fee` is the invented-penalty trap.
  if (opts.recipe) {
    const r = opts.recipe;
    let out = `\n\nThis is ${r.name} work.`;
    if (opts.questions !== false && r.questions.length) {
      out += ` Its discovery questions, in order: ${r.questions.join(" ")}`;
    }
    const answers = Object.entries(r.answers ?? {}).filter(([, v]) => v && v.trim());
    if (answers.length) {
      out += ` Already answered (use these, do not ask again): ${answers.map(([id, v]) => `${id}: ${v}`).join("; ")}.`;
    }
    out += ` Deliverable shape: ${r.outputContract.join("; ")}.`;
    out += ` Boundary: ${r.boundary}`;
    out += r.neverState
      ? ` ${r.neverState}`
      : ` Never state a late fee, penalty, interest, legal threat or promise of payment that is not in the answers above.`;
    return out;
  }
  const pb = TYPE_PLAYBOOKS[jobType];
  if (!pb) return "";
  let out = `\n\nThis is ${pb.name} work.`;
  // One mode (oneMode.ts) never runs an interview the person did not choose, so the
  // turn that writes the deliverable takes the shape and the required lines only.
  if (opts.questions !== false && pb.extraQuestions.length) {
    out += ` After the four core decisions, also find out: ${pb.extraQuestions.map((q) => q.prompt).join(" ")}`;
  }
  out += ` Deliverable shape: ${pb.artifactHint}`;
  if (pb.registerHint) out += `. Register: ${pb.registerHint}`;
  for (const rp of pb.requiredPhrases ?? []) {
    out += ` REQUIRED in the draft: ${rp.note}`;
  }
  return out;
}

/** Extra approval-time checks for this type, run alongside the universal three. */
export function playbookChecks(jobType: string): PlaybookCheck[] {
  return TYPE_PLAYBOOKS[jobType]?.checks ?? [];
}

/** Extra slot ids this playbook wants captured (for memory keying). */
export function playbookSlotIds(jobType: string): string[] {
  return (TYPE_PLAYBOOKS[jobType]?.extraQuestions ?? []).map((q) => q.id);
}
