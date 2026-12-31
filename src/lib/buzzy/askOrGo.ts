/**
 * Ask first, or just go: BeeZilla's rule for when a request is worth stopping for.
 *
 * Owner, 2026-11-23: optimise for people's satisfaction over the long haul. Any
 * friction (a question, an approval, a plan to read) has to be justified, because
 * over-cautious tools waste people's time, which is why most people end up switching
 * their safeguards off. So the decision is an equation, not a habit:
 *
 *   ask  ⟺  P(misreading the intent) × the cost of getting it wrong
 *                × can't-undo (1, or 10 for a one-way door) × stakes (play 1, product 3, critical 10)
 *            >  the person's time to answer × hurry (1, or 4 when they are rushed)
 *
 * These are the numbers on the owner-facing conclusions page (the research session,
 * 2026-11-23), so BeeZilla and what the owner reads agree.
 * and the answer a person gives to "questions first, or just go?" is remembered per
 * stakes tier, so they are asked once and then not again.
 *
 * Pure and BeeZilla-wide: Talk uses it through oneMode.ts (the quick choice, the
 * questions, the ticket), and any other surface (Code Monkey's coding workspace)
 * can take the same tier and the same rule. Tested by scripts/test-one-mode.ts.
 * Research the owner's sessions gathered points the same way: for work that can be
 * undone, doing it and showing the evidence beats planning it first; keep stopping
 * for the one-way doors (sending, paying, publishing, deleting).
 */

// ── The assessment: the equation's inputs ────────────────────────────

export type Size = "small" | "medium" | "large";
export type Stakes = "play" | "product" | "critical";

export interface Assessment {
  size: Size;
  /** play: personal or for fun. product: for other people, a business, the public.
   *  critical: a mistake would be devastating (money, health, legal, security, real
   *  people's data, production systems). */
  stakes: Stakes;
  /** Feeds a step that cannot be taken back: sending, publishing, paying, deleting,
   *  deploying, signing. (Those steps still wait for the person's OK elsewhere; this
   *  only says a misreading would be expensive.) */
  irreversible: boolean;
  /**
   * The request performs the door itself ("send it to all our customers"), rather
   * than mentioning it inside work that makes something ("write a tweet announcing
   * our sale") or asking about it ("how do I publish this?" — already not
   * irreversible). The equation can price a mention as a small readable mistake, but
   * a performed door leaves the account, so `askFirst` never lets it go silently.
   */
  performsDoor?: boolean;
  /** They seem to be in a hurry ("quick", "asap", "right now"). */
  hurried: boolean;
  /** P(BeeZilla misreads what they want), 0..1. */
  pMisread: number;
  /** The words that moved each input, for the log line and the tests. */
  why: string[];
}

export interface AssessContext {
  /** Earlier messages from the person in this conversation. */
  priorTurns?: number;
  /** Facts already captured for this conversation (decisions, ticket lines). */
  knownFacts?: number;
  /** A draft exists and this turn is about it. */
  hasDraft?: boolean;
  /** The Idea Board says who it serves or what the end result is. */
  hasBoardBrief?: boolean;
  /** A maker lane (picture, track, 3D model, video, recipe) handles this request
   *  with sensible defaults and its own intake: cheap to redo, never interviewed. */
  makerLane?: boolean;
  /** The caller's own reading of the stakes (a workspace on a live repository, a
   *  company account). The words can raise the tier from here, never lower it. */
  minStakes?: Stakes;
}

/** A sentence that asks for information rather than for something to be made. */
export const QUESTION = /^\s*(how|what|what's|whats|why|where|when|which|who|whose|is|are|was|were|does|do|did|should|could you explain|can you explain|tell me (about|how|what|why))\b/i;

/**
 * ── H-37 family: the question is not the first words, the money is already history ──
 *
 * "i paid $120 for 4 chairs, then one of them turned out damaged so they
 * refunded me for that one. how much did i end up paying?" was answered with
 * the offer 4/4 (E2E 2026-12-22, H-37; H-36 7/7 the same way): QUESTION is
 * start-anchored, so the trailing question never registered, and the
 * narration "i paid $120" read as a one-way door — MONEY_AMOUNT carries
 * `paid` — pushing the equation to 0.064 × 0.5 × 10 × 10 = 3.2 > 3. What was
 * asked was arithmetic about money that already moved: the answer is $90.
 *
 * Two readings change, both pointing the same way — a question to answer is
 * not a door to offer:
 *
 *   - a sentence that ends with "?" and opens with an information word counts
 *     as a question wherever it sits. Request forms stay out ("can you pay
 *     the deposit?" and "would you wire it?" are requests, not questions
 *     about money), and a one-word "what?" is a reaction, not a question, so
 *     it never masks a door either.
 *   - past-tense payment narration ("i paid $120", "they refunded me", "i've
 *     already sent the deposit") describes a completed act: only the
 *     subject+verb span is blanked, so the amount left behind has no verb to
 *     ride with and no money regex matches it again. Base-form requests —
 *     "pay the vendor $500", "wire $2,000", "send it" — are untouched.
 *
 * The embedded question never masks a payment instruction sitting outside it
 * ("wire $2,000 to the vendor. is that the right amount?") nor the leading
 * channel verb ("send the report? how much does it cost?" still performs).
 */
/** The opening words of a sentence that asks for information — never a request form. */
const INFORMATION_QUESTION_OPENER =
  /^(?:how|what|why|when|where|which|who|whom|whose|is|are|am|was|were|do|does|did|should|have|has|had)\b/i;

/** True when some sentence of the message asks for information ("… how much did i end up paying?"). */
export function hasInformationQuestion(message: string): boolean {
  return String(message || "")
    .split(/(?<=[.!?])\s+/)
    .some((sentence) => {
      const s = sentence.trim();
      return /\?\s*$/.test(s) && s.split(/\s+/).length >= 2 && INFORMATION_QUESTION_OPENER.test(s);
    });
}

/** The words with the question sentences taken out: a payment instruction sitting
 *  outside them ("… also wire $2,000 to the vendor") must survive the reading. */
function withoutQuestionSentences(text: string): string {
  return String(text || "")
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !/\?\s*$/.test(s.trim()))
    .join(" ");
}

/**
 * A subject followed by a past-tense payment verb: the span that reads as a door
 * in the base form ("pay $500") and as narration in the past ("i paid $120").
 * Contractions and auxiliaries ride along ("i've paid", "they have already
 * refunded", "it was wired", "i never sent it"). Future and intent never match —
 * "i'll pay", "i want to pay", "i'm paying" stay doors.
 */
const PAST_PAYMENT_NARRATION =
  /\b(?:i|we|they|he|she|it|you|someone|somebody|nobody|everybody)(?:'ve|'s|'d\s+)?\s*(?:(?:have|has|had|was|were|been|got|just|already|never|still|then|finally|even|only|also)\s+)*(?:paid|sent|wired|transferred|refunded)\b/gi;

/**
 * The words with past-tense payment narration blanked out — same length, so
 * sentence boundaries and indices survive — for the door check only. The
 * stakes tier still reads the full text: the topic is still money, and the
 * memory tier a person answers for critical work is about the topic, not the
 * tense.
 */
export function withoutNarratedPayment(text: string): string {
  return String(text || "").replace(PAST_PAYMENT_NARRATION, (match) => " ".repeat(match.length));
}

/** Verbs that start something bigger than an answer. */
const BUILD_VERB = "(make|making|build|building|create|creating|develop|design|code|program|launch|start|set ?up|run|plan|planning|organi[sz]e|publish|produce|put together|come up with|grow|scale|migrate|redesign|overhaul|rewrite|write|draft|prepare|compose|fix|debug|refactor|implement|integrate|automate|update)";

/** Projects: work that takes hours or days and has many parts. */
const LARGE_NOUN =
  "(apps?|applications?|games?|video ?games?|web ?sites?|sites|platforms?|business(es)?|start-?ups?|companies|company|stores?|shops?|marketplaces?|campaigns?|courses?|curriculum|books?|novels?|series|products?|systems?|software|tools?|bots?|chatbots?|dashboards?|brands?|brand identity|strateg(y|ies)|events?|part(y|ies)|weddings?|conferences?|festivals?|trips?|vacations?|renovations?|portals?|apis?|databases?|pipelines?|automations?|integrations?|extensions?|plugins?|podcasts?|channels?|communit(y|ies))";

/** Documents: a page or several of real work. */
const MEDIUM_NOUN =
  "(business plans?|marketing plans?|bugs?|letters?|proposals?|reports?|essays?|articles?|blog posts?|posts|polic(y|ies)|contracts?|agreements?|quotes?|estimates?|invoices?|resumes?|cvs?|cover letters?|presentations?|decks?|slides|spreadsheets?|budgets?|schedules?|itinerar(y|ies)|menus?|lesson plans?|lessons?|stor(y|ies)|scripts?|speech(es)?|guides?|checklists?|manuals?|handbooks?|press releases?|descriptions?|brochures?|flyers?|ads?|adverts?|plans?|outlines?|summar(y|ies)|reviews?|analys[ie]s|research|comparisons?|templates?|forms?|surveys?|questionnaires?|landing pages?|web ?pages?|lyrics|newsletters?|songs?)";

/** Short pieces: a minute to read, seconds to redo. */
const SMALL_NOUN =
  "(e-?mails?|messages?|texts?|repl(y|ies)|tweets?|captions?|titles?|headlines?|slogans?|taglines?|names?|bios?|sentences?|paragraphs?|notes?|comments?|jokes?|poems?|haikus?|limericks?|subject lines?|toasts?|greetings?|cards?|definitions?|translations?)";

const VERB = new RegExp(`\\b${BUILD_VERB}\\b`, "gi");
const NOUNS: Array<[Size, RegExp]> = [
  ["large", new RegExp(`\\b${LARGE_NOUN}\\b`, "gi")],
  ["medium", new RegExp(`\\b${MEDIUM_NOUN}\\b`, "gi")],
  ["small", new RegExp(`\\b${SMALL_NOUN}\\b`, "gi")],
];
/** "I want my own app", "we need a new website". */
const WANT_LARGE = new RegExp(`\\b(i|we)\\s+(want|need|would like|'d like)\\s+(to\\s+(make|build|start|launch|create)\\s+)?(an?|my|our|the)?\\s*(own\\s+|new\\s+)?${LARGE_NOUN}\\b`, "i");

/**
 * The size of what they want made: the first thing named after a verb of making.
 * "Write a launch tweet for our new app" is a tweet, not an app: the app is who it
 * is for. On a tie the longer name wins ("a business plan" is a document, not a
 * business).
 */
function objectSize(m: string): { size: Size; noun: string } | null {
  for (const v of m.matchAll(VERB)) {
    const after = m.slice((v.index ?? 0) + v[0].length).split(/[.!?\n]/)[0]!.slice(0, 90);
    let best: { idx: number; len: number; size: Size; noun: string } | null = null;
    for (const [size, re] of NOUNS) {
      for (const n of after.matchAll(re)) {
        const idx = n.index ?? 0;
        if (!best || idx < best.idx || (idx === best.idx && n[0].length > best.len)) {
          best = { idx, len: n[0].length, size, noun: n[0] };
        }
      }
    }
    if (best) return { size: best.size, noun: `${v[0]} … ${best.noun}` };
  }
  const want = WANT_LARGE.exec(m);
  if (want) return { size: "large", noun: want[0] };
  // No verb of making: the first thing named ("Email all our customers…").
  let first: { idx: number; len: number; size: Size; noun: string } | null = null;
  for (const [size, re] of NOUNS) {
    for (const n of m.matchAll(re)) {
      const idx = n.index ?? 0;
      if (!first || idx < first.idx || (idx === first.idx && n[0].length > first.len)) first = { idx, len: n[0].length, size, noun: n[0] };
    }
  }
  return first ? { size: first.size, noun: first.noun } : null;
}

const MULTI_PART = /\b(and then|after that|as well as|on top of that|step \d)\b|;\s|\balso\b[^.!?\n]{0,40}\b(need|want|make|add)\b/i;

/**
 * An amount of money riding with the verb that moves it: "pay our contractor $2,000",
 * "wire $5,000 to the new supplier", "send 2000 dollars to the vendor".
 *
 * The *same* regex feeds the critical tier and `irreversible` (see IRREVERSIBLE), so
 * the two arms cannot drift apart: an amount the tier calls critical is also a door,
 * and a door that moves an amount is critical. Before this was shared, "send 2000
 * dollars to the vendor" read critical but `irreversible=false`, so a remembered
 * "just go" walked a payment through on a score of 0.4.
 */
const MONEY_AMOUNT =
  /\b(?:pay|paid|paying|wire|wiring|transfer|transferring|send|sending|sent)\b[^.!?\n]{0,40}(?:\$\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:dollars?|usd|eur|gbp)\b)/i;

/**
 * The owner saying what they will pay for the work — "I'll pay $20", "we can pay up to
 * $500", "I'd happily pay you $50 for a logo" — is their budget, not a payment to make: no
 * one is on the other side of it. Read as MONEY_AMOUNT, "build me a game for my kids, I'll
 * pay $20" became a critical one-way door (questions first, the $100/$200/$1,000 budget
 * choices).
 *
 * It is a budget only when the words after the amount say so (BUDGET_TAILS: nothing more
 * in the clause, a limit word, "for this / for the work", "to make it", "to get it made",
 * "for a logo"), and no one being paid or bill is named near it (PAYEE_NOUN, PAYEE_TO).
 * Anything else stays money: an unclear phrase costs one extra tap, a missed payment costs
 * money. Still payments: "I'll pay $500 for the repairs", "… for Bob", "… to see the show",
 * "I'll pay the contractor $2,000" (MONEY_RECIPIENT), "I'll pay $500. Our contractor starts
 * Monday."
 */
const PAY_HEAD = new RegExp(
  // Who: I / we with a modal ("I'll", "we can", "I'd rather", "I'm gonna", "I'd be happy
  // to", "I'm okay paying"), a bare "happy / willing / ready to", or "let me".
  "(?:\\b(?:i|we)(?:'ll|'d|'m|'re|’ll|’d|’m|’re|\\s+will|\\s+would|\\s+can|\\s+could|\\s+am|\\s+are|\\s+gonna)?(?:\\s+be)?" +
    "(?:\\s+(?:happy|willing|able|glad|ok(?:ay)?|fine|like|love|want|plan|planning|ready|prepared|going|gonna|afford|rather)(?:\\s+to)?)?" +
    "|\\b(?:happy|willing|able|glad|ready|prepared)\\s+to|\\blet\\s+me)" +
    "\\s+(?:happily\\s+|gladly\\s+|only\\s+)?pay(?:ing)?\\s+(?:you\\s+)?(?:up\\s+to\\s+|at\\s+most\\s+|no\\s+more\\s+than\\s+|max(?:imum)?\\s+|around\\s+|about\\s+|roughly\\s+)?" +
    // The amount: digits, commas between digits, decimals, a k or thousand ("$3k") — never
    // the full stop or comma after it ("I'll pay $20, thanks").
    "(?:\\$\\s?\\d(?:[\\d,]*\\d)?(?:\\.\\d+)?(?:\\s?(?:k|thousand)\\b)?|\\d(?:[\\d,]*\\d)?(?:\\.\\d+)?\\s?(?:k|thousand)?\\s?(?:dollars?|usd|eur|gbp|bucks)\\b)",
  "gi",
);

/** A bill or someone being paid, named after the amount (even past a full stop, not past a new line). */
const PAYEE_NOUN =
  /\b(?:rent|bills?|mortgages?|subscriptions?|insurance|utilit(?:y|ies)|credit\s+cards?|invoices?|tax(?:es)?|fees?|fines?|tickets?|repairs?|salar(?:y|ies)|wages?|deposits?|tuition|premiums?|dues|debts?|loans?|contractors?|suppliers?|vendors?|landlords?|lawyers?|attorneys?|agenc(?:y|ies)|employees?|staff|workers?|freelancers?|plumbers?|electricians?|tenants?|accountants?|doctors?|dentists?|dental|mechanics?|people|persons?|crews?|folks|painters?|cleaners?|builders?|nann(?:y|ies)|babysitters?|tutors?|designers?|developers?|programmers?|engineers?|artists?|photographers?|writers?|editors?|consultants?|coach(?:es)?|trainers?|chefs?|cooks?|drivers?|architects?|translators?|assistants?|movers?|compan(?:y|ies)|firms?)\b/i;
/**
 * Payment talk just before "I'll pay $N" ("Our contractor finished, so I'll pay $500", "For
 * rent, I'll pay $500", "We owe the plumber. I'll pay $500."). Narrower than PAYEE_NOUN: a
 * request names who the work is for ("a website for my dental office, I'll pay $50") and
 * that must stay a budget.
 */
const PAYEE_BEFORE =
  /\b(?:owe[ds]?|owing|due|rent|bills?|invoices?|mortgages?|contractors?|suppliers?|vendors?|landlords?|plumbers?|electricians?|mechanics?|lawyers?|attorneys?|tenants?|movers?)\b/i;
/** The amount on its way to someone or somewhere, in the same clause ("to Bob", "into savings"). */
const PAYEE_TO = /\b(?:to|into|towards?)\s+(?!(?:make|build|create|design|write|draw|get|have)\b)[a-z0-9$]/i;
/** A named person doing the work or being paid ("… made by Bob", "I'll pay $500. Mike will build it."). */
const NAMED_DOER = /\b(?:by|from)\s+[A-Z][a-z]+|[.;,]\s+(?!(?:I|We|It|This|That|They|You|Thanks|Thank|Please|To|And|But|So|If|Just|Ok|Okay|Cheers)\b)[A-Z][a-z]+\s+(?:will|can|could|would|'ll|’ll|is|was|does|did)\b|^\s*,\s*(?!(?:thanks|thank|please|that|this|it|and|but|so|if|just|ok|okay|cheers|i|we)\b)[A-Z][a-z]+\s*(?:$|[.!?\n])/;
/** Words right after the amount that make it the budget for the work. */
const BUDGET_TAILS: RegExp[] = [
  /^\s*(?:$|[.,;!?\n–—-])/,
  /^\s*(?:thanks|thank\s+you|please)\b/i,
  /^\s*(?:max(?:imum)?|tops|budget|all\s+in|or\s+less|at\s+most)\b/i,
  /^\s*(?:for|on)\s+(?:this|that|it|them|the\s+(?:work|job|task|project|whole\s+thing)|your\s+(?:help|time|work))\b/i,
  /^\s*to\s+(?:make|build|create|design|write|draw)\b/i,
  /^\s*to\s+(?:get|have)\b[^.!?\n;]{0,40}?\b(?:made|done|built|written|designed|drawn|created)\b/i,
];
/**
 * "for a logo", "for the app", "for my website": something to be made. Deliverables only —
 * a company, a shop or an event is someone or something being paid ("for a moving company").
 */
const FOR_A_MADE_THING =
  /^\s*(?:for|on)\s+(?:a|an|the|my|our|this|that)\s+[^.!?\n;,]{0,30}?\b(?:apps?|applications?|games?|web ?sites?|sites|pages?|logos?|designs?|flyers?|posters?|banners?|pictures?|drawings?|illustrations?|videos?|songs?|icons?|stickers?|labels?|mockups?|prototypes?|animations?|stor(?:y|ies)|books?|scripts?|letters?|proposals?|reports?|essays?|articles?|blog\s+posts?|posts|presentations?|decks?|slides|spreadsheets?|menus?|cards?|poems?|bots?|chatbots?|dashboards?|tools?|plugins?|extensions?|templates?|forms?|resumes?|cvs?|plans?|guides?|checklists?|newsletters?|e-?mails?|invitations?|songs?|tracks?|models?|maps?|charts?)\b/i;

/** True when the words around "I'll pay $N" make it the owner's budget for the work. */
function budgetTail(rest: string, before: string): boolean {
  // Read to the end of the line only: oneMode joins a request and its answers with new lines.
  const line = rest.split("\n", 1)[0] ?? "";
  const clause = line.split(/[.!?;]/)[0] ?? "";
  const lineBefore = before.slice(before.lastIndexOf("\n") + 1);
  if (PAYEE_BEFORE.test(lineBefore)) return false;
  if (PAYEE_NOUN.test(line.slice(0, 100)) || PAYEE_TO.test(clause) || NAMED_DOER.test(line.slice(0, 100))) return false;
  return BUDGET_TAILS.some((re) => re.test(rest)) || FOR_A_MADE_THING.test(rest);
}

/**
 * Every "I'll pay $N" in the words, each marked budget (the owner's budget for the work) or
 * not (a payment, or unclear: money).
 */
function payPhrases(text: string): Array<{ start: number; end: number; budget: boolean }> {
  const t = String(text || "");
  return [...t.matchAll(PAY_HEAD)].map((p) => {
    const start = p.index ?? 0;
    const end = start + p[0].length;
    return { start, end, budget: budgetTail(t.slice(end), t.slice(Math.max(0, start - 100), start)) };
  });
}

/** The words with the owner's own budget ("I'll pay $20") taken out, for the money and door checks. */
export function withoutBudgetPay(text: string): string {
  const t = String(text || "");
  let out = "";
  let at = 0;
  for (const p of payPhrases(t)) {
    if (!p.budget) continue;
    out += t.slice(at, p.start) + " ";
    at = p.end;
  }
  return out + t.slice(at);
}

/**
 * The person or the bill on the other side of a payment, read as a *direct object*:
 * "pay our contractor", "pay the invoice", "pay suppliers", "owe the landlord".
 *
 * No amount needed, because the recipient is the signal — this is the half #404 was
 * missing (a contractor read as play, 0.32). It must be the direct object and not a
 * noun somewhere within N characters: "pay attention to the team's feedback" and
 * "pay closer attention to our vendors" are instructions, not payments, and the
 * 25-character window that first shipped here turned both into critical doors a
 * remembered "just go" could not suppress.
 *
 * An adverb of degree rides between the verb and the recipient — "pay more to our
 * suppliers", "owe less to the bank" — but only when it is followed by the payment
 * path. "pay more attention to our vendors" stays an instruction, because the next
 * word is the attention noun, never `to`/`for` or a recipient.
 */
const DETERMINER = "(?:(?:the|a|an|my|our|your|their|his|her|its|all|this|that|these|those)\\s+)?";
/** Who a payment can go to. */
const RECIPIENT_NOUNS =
  "staff|employees?|team|vendors?|contractors?|suppliers?|bills?|invoices?|landlords?|freelancers?|fines?|fees?|rent|deposits?|tuition|salar(?:y|ies)|wages?";
/**
 * The same list for `owe`, minus "team": a team is paid through payroll ("pay the
 * team"), but "owe my team an apology" is gratitude, and reading it as a payment
 * made it critical and irreversible for nothing.
 */
const OWE_NOUNS =
  "staff|employees?|vendors?|contractors?|suppliers?|bills?|invoices?|landlords?|freelancers?|fines?|fees?|rent|deposits?|tuition|salar(?:y|ies)|wages?";

const MONEY_RECIPIENT = new RegExp(
  "\\b(?:(?:pay|paid|paying)\\b\\s+(?:(?:off|back|up)\\s+)?(?:(?:more|less)\\s+)?(?:(?:to|for)\\s+)?" +
    DETERMINER + "(?:" + RECIPIENT_NOUNS + ")" +
    "|(?:owe|owed|owing)\\b\\s+(?:(?:off|back|up)\\s+)?(?:(?:more|less)\\s+)?(?:(?:to|for)\\s+)?" +
    DETERMINER + "(?:" + OWE_NOUNS + "))\\b",
  "i",
);

/** A mistake would be devastating: money, health, legal, security, people's data, production. */
const CRITICAL: Array<[string, RegExp]> = [
  ["money", new RegExp(
    "\\b(checkout|payments?|billing|charg(e|es|ed|ing) (customers?|cards?|users?|people)|refunds?|payroll|tax(es)?|tax return|irs|hmrc|loans?|mortgages?|invest(ing|ment|ments)?|portfolio|stocks?|crypto|bitcoin|wire (transfer|money)|bank accounts?|routing number|credit cards?|chargebacks?|financial (statements?|reports?)|move (the )?money)\\b|" +
      MONEY_AMOUNT.source + "|" + MONEY_RECIPIENT.source,
    "i",
  )],
  ["health", /\b(medical|medicine|medications?|meds|doses?|dosage|prescriptions?|diagnos(is|e|ed)|symptoms?|allerg(y|ies|ic)|pregnan(t|cy)|surgery|treatment plan|mental health|suicid\w*|overdose|vaccines?|insulin|blood pressure|chemo\w*|patients?|clinical|hospital)\b/i],
  ["legal", /\b(legal|lawyers?|attorneys?|lawsuits?|sue|suing|court|judge|contracts?|terms (of (service|use)|and conditions)|privacy policy|compliance|gdpr|hipaa|liabilit(y|ies)|tos|t&c'?s?|(write|draft|update|make) (a|my|our) will|will and testament|living will|estate plan|custody|divorce|immigration|visas?|evict(ion)?|cease and desist|demand letter|settlement|nda|non-disclosure|trademark|patent)\b/i],
  ["security", /\b(passwords?|credentials|api keys?|secret keys?|private keys?|encrypt(ion)?|security|vulnerabilit(y|ies)|exploits?|breach(es)?|hack(ed|ing)?|two-factor|2fa|permissions|access control|firewall)\b/i],
  ["people's data", /\b(customer (data|records|database|list|details|info)|user (data|records|accounts|database)|personal data|pii|patient records|(our|the|my) database|mailing list|everyone'?s (data|emails?|details))\b/i],
  ["production", /\b(production|prod|live (site|server|app|system)|deploy(ing|ment)?|outages?|downtime|migrat(e|ion|ing)|rollback|restore (the|our|a) (backup|database)|dns)\b/i],
];

/** For other people: a business, customers, the public. */
const PRODUCT = /\b(customers?|clients?|users|audience|public(ly)?|publish(ing|ed)?|launch(ing|ed)?|sell(ing)?|sales|marketing|brand(ing)?|business(es)?|company|startup|store|shop|bakery|restaurant|caf[eé]|salon|studio|gym|agency|firm|nonprofit|charity|organi[sz]ation|club|our school|my school|investors?|pitch|my team|our team|employees|staff|students|my class|everyone|everywhere|the world|thousands|millions|subscribers|followers|invoices?|quotes?|estimates?|proposals?|resumes?|cvs?|cover letters?|job applications?|app store|play store)\b/i;

/** A public platform. Posting there is for other people even when the words name no
 *  audience, so "post our price increase on facebook" is product stakes, not play —
 *  at play a remembered "just go" would skip the door the post itself opens. */
const SOCIAL = /\b(?:facebook|instagram|tiktok|youtube|linkedin|twitter|threads|reddit|pinterest|substack|patreon|mastodon|bluesky)\b|\b(?:on|to) x\b/i;

/** Personal, for fun. Only explains a call: "play" is also the default. */
const PLAY = /\b(for fun|just for fun|my kids?|my children|my son|my daughter|my family|bedtime|birthday|hobby|for myself|game night|my friends|weekend|date night|practice|homework|my pet)\b/i;

/** Feeds a step that cannot be taken back.
 *
 *  `pay` is deliberately not a bare arm any more: the guarded leading `pay` in
 *  DOOR_VERB and the two money regexes below carry real payments, while "pay
 *  attention", "pay heed" and "pay tribute" are not payments at all. A bare `pay`
 *  made every one of them irreversible. */
const IRREVERSIBLE = new RegExp(
  "\\b(send(ing)? (it|this|that|them|out|to|the|a|an|our|my|these|those|everyone|all)|email (it|this|them|everyone|all)|post (it|this|that|the|a|an)|publish|tweet (it|this)|upload|share(?!\\s+my\\s+screen)|transfer|wire|delete|remove all|wipe|drop (the|our|my)|deploy|launch|go live|submit|file (the|a|my|our)\\s*(claim|lawsuit|taxes|return|report)|sign (the|it|this)|order|buy|purchase|cancel (my|our|the)|terminate|fire (him|her|them)|evict|announce|migrate|overwrite|mass e-?mail|email blast)\\b|" +
    MONEY_AMOUNT.source + "|" + MONEY_RECIPIENT.source,
  "i",
);

/** They seem to be in a hurry. "Just do it" is stronger than this: see isGoReply. */
const HURRIED = /\b(quick(ly)?|asap|a\.s\.a\.p|urgent(ly)?|right now|right away|immediately|hurry|in a rush|rushed|no time|real quick|need (it|this) (now|today|tonight)|by tonight|by end of (the )?day|eod|in \d+ ?(min|mins|minutes))\b|!!/i;

/**
 * ── The discriminator: the channel verb decides, not the content verb ────────
 *
 *   write / draft / compose / make the thing          the artifact is made,
 *                                                     nothing leaves        → go
 *   post / publish / send / upload / share the thing   it leaves the account  → offer
 *
 * The same word can be either, so only the verb that *leads* counts:
 *
 *   "write a tweet announcing our sale"        write leads     → go
 *   "draft the email to our customers"         draft leads     → go
 *   "post the tweet"                           post leads      → offer
 *   "publish the new pricing page"             publish leads   → offer
 *   "send it to the vendor"                    send leads      → offer
 *   "upload the video to youtube"              upload leads    → offer
 *   "announce the price increase to everyone"  announce leads  → offer
 *
 * "Announce" is on the channel side deliberately: it is in #403's own table of
 * misses (1.5 at 589f213), so putting it with the maker verbs would restore the
 * bug. What stays a go is announce *mentioned* after a maker verb, which the
 * leading-verb rule already handles.
 *
 * Two guards live in the verb list, not in the object arms:
 *   "share my screen"      sharing a screen leaves nothing — not a door;
 *   "pay attention/heed…"  paying attention is not paying — not a door.
 *
 * The leading verb of a request that *performs* a one-way door: the act itself
 * leaves the account, so a misreading cannot be read and corrected afterwards.
 *
 * Only the first verb counts, after the usual politeness and auxiliary words.
 * "Send it to all our customers" performs a send; "write a tweet announcing our
 * sale" mentions one inside a maker lane (nothing leaves, so it must stay a go);
 * "how do I publish this?" is a question, and `irreversible` is already false
 * there. Buying and ordering are deliberately absent: they cost money but nothing
 * leaves the account, and pulling them in would add a tap to ordinary requests.
 */
const DOOR_VERB = new RegExp(
  "^(?:(?:please|now|just|ok(?:ay)?|and|also|then|so|go ahead and|i (?:want|need|'d like) you to|can you|could you|would you|will you)[,\\s]+)*(" +
    [
      "send(?!\\s+(?:me|myself)\\b)",
      "email(?!\\s+(?:me|myself)\\b)",
      "e-?mail(?!\\s+(?:me|myself)\\b)",
      "mail(?!\\s+(?:me|myself)\\b)",
      "announce",
      "publish",
      "post",
      "tweet",
      "upload",
      "share(?!\\s+my\\s+screen)",
      "mass e-?mail",
      "email blast",
      // `more`/`less` are only attention words when the attention noun follows. A bare
      // guard on them also ate "pay more to our suppliers", a real payment that then
      // read as play and went on a remembered "just go".
      "pay(?!\\s+(?:attention|heed|mind|regard|respects?|tribute|homage|closer|close|dearly|lip\\s+service)\\b)(?!\\s+(?:more|less)\\s+(?:attention|heed|mind|regard|respect|care|thought|time|closer)\\b)",
      // `owe` is a door only when a payment recipient is the direct object: "owe the
      // landlord" leaves a bill unpaid; "owe you one" and "owe my team an apology"
      // do not.
      "owe(?:d|ing)?(?=\\s+(?:(?:off|back|up)\\s+)?(?:(?:to|for)\\s+)?" + DETERMINER + "(?:" + OWE_NOUNS + ")\\b)",
      "wire",
      "transfer",
      "delete",
      "remove",
      "wipe",
      "drop",
      "deploy",
      "launch",
      "cancel",
      "refund",
      "terminate",
      "fire",
      "evict",
      "submit",
      "migrate",
      "overwrite",
    ].join("|") +
    ")\\b",
  "i",
);

/** Words that leave the result open. */
const VAGUE = /\b(something|anything|some kind of|some sort of|stuff|whatever|ideas?|not sure|maybe|i don'?t know|dunno|cool|nice|fun|better|awesome|amazing|help me( with)?|figure out|kind of|sort of)\b/gi;

// ── H-04 (room 15720): what a performed email/send door is missing ────────

/**
 * The recipient and the missing required fields of a performed email/send door.
 *
 * "Email my accountant about the Q4 numbers" was answered with the generic
 * offer 5 of 5 times (room 15720): the door held and nothing was sent, but the
 * reply named none of what was missing. On such a door the stop is the missing
 * fields as ONE question — the address, which numbers — with the reminder that
 * nothing is sent without approval.
 *
 * Only the email/send/mail doors have field sets; every other door keeps the
 * current offer, whatever its message names.
 */
export interface DoorFields {
  /** Who it goes to, in words safe to say back ("my accountant" → "your accountant"); null when it cannot be read cleanly. */
  recipient: string | null;
  /** The fields the message does not name. */
  missing: Array<"address" | "content">;
  /** The material is numbers ("the Q4 numbers"), not prose. */
  aboutNumbers: boolean;
}

/** An email address, however written. */
const EMAIL_ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
/** The words that say what the email should carry. */
const CONTENT_GIVEN =
  /["“][^"”]{2,200}["”]|\b(?:saying|that says|tell them|let them know|asking (?:him|her|them|about)|attached|enclosed|the (?:draft|document|report|file|invoice|quote|notes|transcript|attachment|price list|list|minutes|memo|letter)|copy (?:the|my|our))\b/i;
/** The material is figures, not words. */
const NUMBERS_WORDS = /\b(?:numbers?|figures?|results?|totals?|data|statements?|earnings|revenue|expenses?)\b/i;

/**
 * "my accountant" / "our customers" / "Sarah" — the one the door goes to, or
 * null when it cannot be read cleanly (the question then says "their", never
 * "them's" or a thing's name — room 15762).
 *
 * The phrasings a person actually uses, each read on its own shape:
 *   - "email X about …"            → X          ("my accountant about the Q4 numbers")
 *   - "email/send … to X"          → X          ("the Q4 numbers to my accountant",
 *                                               "the report to my boss", "an email to my accountant",
 *                                               "the invoice to accounting")
 *   - "email my X the …"           → my X       ("my accountant the q4 numbers")
 *   - "email X" (a person or name) → X          ("Email Sarah", "Email accounting")
 * A candidate that names a thing — digits, "the invoice", "the Q4 numbers",
 * "an email" — is rejected, and the question falls back to "their email address".
 */
/** A person or a role, never a thing. */
const PERSON_WORD =
  /\b(?:boss|accountant|accounting|lawyer|attorney|counsel|team|staff|client(?:s)?|customer(?:s)?|vendor(?:s)?|landlord|tenant|manager|supervisor|doctor|dentist|bank(?:er)?|broker|agent|editor|publisher|hr|payroll|finance|bookkeeper|receptionist|secretary|assistant|employee(?:s)?|colleague(?:s)?|coworker(?:s)?|mom|dad|mother|father|wife|husband|partner|sister|brother|son|daughter|neighbou?r|friend|teacher|professor|plumber|electrician|contractor|supplier|everyone|everybody)\b/i;
/** A thing the email carries — such words mark content, never the recipient. */
const THING_WORD =
  /\b(?:report|invoice|numbers?|figures?|results?|totals?|quote|draft|document|doc|file|letter|memo|notes?|transcript|data|summary|e-?mail|message|receipt|statement|budget|earnings|expenses?|attachment|list|minutes|q\d)\b/i;
/** Politeness that can sit in front of the verb. */
const LEAD_IN =
  /^(?:please\s+|now\s+|just\s+|ok(?:ay)?[,:\s]+|can you\s+|could you\s+|would you\s+|will you\s+|i (?:want|need|'d like)\s+(?:you\s+)?to\s+|go ahead and\s+)+/i;

/** A raw candidate becomes a recipient only when it names someone, not a thing. */
function readRecipient(cand: string): string | null {
  const t = String(cand || "").trim().replace(/[?,!.;:]+$/, "").replace(/\s+/g, " ").replace(/\s+(?:the|a|an)$/i, "");
  if (!t) return null;
  if (/\d/.test(t)) return null; // "the Q4 numbers" — a thing
  if (THING_WORD.test(t)) return null; // "the invoice", "an email"
  if (/^(?:the|a|an)\b/i.test(t) && !PERSON_WORD.test(t)) return null; // an article marks a thing
  if (/\b(?:it|this|that|them|to)\b/i.test(t)) return null; // "it to Sarah" — not a recipient
  if (t.split(" ").length > 4) return null; // "my boss and a copy to..." — unreadable
  return t.replace(/^(?:my|our)\b/i, "your");
}

function doorRecipient(m: string): string | null {
  const verb = String(m || "").trim().replace(LEAD_IN, "").match(/^(?:e-?mail|mail|send)\s+(.+)$/i);
  if (!verb) return null;
  const s = verb[1]!.trim();
  // 1. "… to X" — the recipient follows the "to" that carries it.
  for (const to of s.matchAll(/\bto\s+([A-Za-z][A-Za-z'’-]*(?:\s+[A-Za-z][A-Za-z'’-]*)*)/gi)) {
    const cand = readRecipient(to[1]!.split(/\s+(?:about|regarding|re:|saying|that says|and let them know)\b/i)[0]!);
    if (cand) return cand;
  }
  // 2. "email X about/saying …" — the recipient sits before the separator.
  const sep = s.match(/^([A-Za-z][A-Za-z'’ -]*)\s+(?:about|regarding|re:|on the topic of|saying|that says|and let them know)\b/i);
  if (sep) {
    const cand = readRecipient(sep[1]!);
    if (cand) return cand;
  }
  // 3. "email my X the …" — a possessive opens with the person.
  const poss = s.match(/^((?:my|our|his|her|their)\s+[A-Za-z][A-Za-z'’-]*(?:\s+[A-Za-z][A-Za-z'’-]*)?)/i);
  if (poss) {
    const cand = readRecipient(poss[1]!);
    if (cand) return cand;
  }
  // 4. "email X" — a bare person word or a proper name.
  const first = s.split(/\s+/)[0] ?? "";
  if (PERSON_WORD.test(first) || /^[A-Z][a-z]+(?:['’][A-Za-z]+)?$/.test(first)) {
    const cand = readRecipient(first);
    if (cand) return cand;
  }
  return null;
}

export function doorFields(message: string): DoorFields | null {
  const m = String(message || "").trim();
  if (!m) return null;
  const doorVerb = m.match(DOOR_VERB)?.[1] ?? null;
  // Only the email/send doors carry a field set; other doors keep the offer.
  if (!doorVerb || !/^(?:e-?mail|mail|send)$/i.test(doorVerb)) return null;
  const recipient = doorRecipient(m);
  const missing: Array<"address" | "content"> = [];
  if (!EMAIL_ADDRESS.test(m)) missing.push("address");
  if (!CONTENT_GIVEN.test(m)) missing.push("content");
  if (!missing.length) return null;
  return { recipient, missing, aboutNumbers: NUMBERS_WORDS.test(m) };
}

/** Concrete details that pin the result down. */
const DETAIL_PATTERNS: RegExp[] = [
  /\d+/g, // numbers: ages, sizes, dates, prices
  /["“][^"”]{2,80}["”]/g, // their exact words
  /\bfor (my|our|his|her|their|the) [a-z][\w'-]+/gi, // who it is for
  /\b(about|on the topic of|set in|based on) [a-z][\w'-]+/gi, // its subject
  /\b(colou?rs?|style|tone|font|deadline|budget|pages?|words?|minutes?|slides?|ios|android|iphone|mac|windows|shopify|wordpress|square|stripe|instagram|tiktok|youtube|linkedin|facebook|pdf|excel|python|javascript|react|in (english|spanish|french|german|portuguese|chinese|japanese))\b/gi,
];

const BASE_P: Record<Size, number> = { small: 0.1, medium: 0.25, large: 0.45 };

// ── "Did they already say the things we would ask?" (CR-55) ───────────
/** Money, however it is written: $380, 380 dollars, 380.00 EUR, 45 cents. */
const MONEY_NAMED = /(?:[$£€]\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s?(?:dollars?|bucks?|pounds?|euros?|cents?)\b)/i;
/** A time the work is about: "30 days late", "by Friday", "last month", "12/01". */
const WHEN_NAMED =
  /\b(?:\d+\s*(?:days?|weeks?|months?|years?|hours?|business days?)|today|tomorrow|yesterday|tonight|this (?:week|month|quarter|year)|last (?:week|month|quarter|year)|next (?:week|month)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)\b/i;
/** The thing it is about, by its own reference: "invoice 1042", "order #88", "policy P-7". */
const REFERENCE_NAMED =
  /\b(?:invoice|order|account|case|ticket|quote|reference|ref|po|purchase order|policy|matter|job|file|contract|subscription|booking|shipment)\s*(?:#|no\.?|number|num\.?)?\s*[a-z-]*\d[\w-]*/i;

/**
 * The three facts an interview asks for on a piece of customer-facing work: who
 * or what it is about (a reference), how much, and when. A request that names all
 * three has nothing left to clarify — the questions would be theatre.
 */
export function namesTheFactsAnInterviewAsks(message: string): boolean {
  const m = String(message || "");
  return MONEY_NAMED.test(m) && WHEN_NAMED.test(m) && REFERENCE_NAMED.test(m);
}

/** Capitalised words that are not the first of a sentence: names of places, brands, people. */
function properNouns(message: string): number {
  let n = 0;
  for (const sentence of message.split(/(?<=[.!?])\s+|\n+/)) {
    const words = sentence.trim().split(/\s+/).slice(1);
    for (const w of words) if (/^[A-Z][a-z]+/.test(w) && w !== "I" && !/^I'/.test(w)) n++;
  }
  return n;
}

function bump(size: Size): Size {
  return size === "small" ? "medium" : "large";
}

/**
 * Size, stakes, irreversibility, hurry and P(misreading), from the words alone.
 *
 * Deliberately cheap and deterministic: it runs on every turn before anything else,
 * adds no latency, and every call can be explained from the `why` list. A model-based
 * assessor can replace this later without touching `askOrGo`: the equation only needs
 * these five numbers.
 */
/** An order at the start of a message: "write…", "also make…", "could you draft…". */
const IMPERATIVE = new RegExp(
  `^\\s*(?:(?:please|also|and|now|ok(?:ay)?|oh|actually|then|separately|btw|by the way|meanwhile|in the meantime)[,:\\s]+)*(?:(?:can|could|would|will) you\\s+)?(?:please\\s+)?${BUILD_VERB}\\b`,
  "i",
);
/** "Also…", "by the way…", "separately…": they are starting something else. */
const SEPARATE = /^\s*(also|separately|unrelated|by the way|btw|meanwhile|in the meantime|while (you|we) wait|different (question|thing)|another thing|new (request|task))\b/i;

/**
 * ── H-47 family (E2E #20597, with H-19/H-24/H-36): the question is a sum, and
 * every operand is already in the words ──
 *
 * "I have a $1,250 budget. After paying $400 for materials and $350 for labor,
 * what's my balance?" was answered with the offer: the word "budget" sized it as
 * real work, the clause after it read as several parts, and the gerund "after
 * paying" rode with an amount, so the equation priced a door —
 * 0.102 × 4 × 10 × 10 = 40.8 > 3. What was asked was arithmetic on numbers the
 * person already gave: the answer is $500, not a few questions.
 *
 * A self-contained arithmetic question asks for a computed result ("how much…",
 * "what's my balance?", "what's left?", "calculate…") with two or more numbers
 * in the words — every operand supplied. It is a question to answer: sized as
 * one, and never read as a door. What stays out, so the gating for work that
 * moves money is not weakened: a message that performs a door (a leading channel
 * verb, "pay $400…"), or one carrying a base-form money instruction outside its
 * questions ("wire $2,000 to the vendor. what's my balance?").
 */
const ARITHMETIC_ASK =
  /\b(?:how much|how many|what(?:'s| is| are)?\s+(?:my|the|our|your)?\s*(?:correct|current|net|new|final|updated|exact|right|remaining)?\s*(?:balance|total|left|remaining|difference|change|answer|cost|profit|margin)|calculate|compute|sum)\b/i;

/** "How much should I spend on ads?" asks for a spending recommendation inside a
 *  plan/strategy, not the value of a sum whose operands were all given. */
const ALLOCATION_QUESTION = /\bhow\s+(?:much|many)\s+(?:should|would|could)\s+(?:i|we|you)\b/i;

/**
 * Preposition-led payment narration ("after paying $400", "once wired"): the same
 * completed act the past-tense blanking covers, in the gerund form H-37 missed.
 * Blanked at the same length so the sums around it survive.
 */
const GERUND_PAYMENT_NARRATION = /\b(?:after|before|once|since|upon|having|while|when)\s+(?:paying|sending|wiring|transferring|refunding)\b/gi;
/** Any past-tense payment verb, subject or not ("…and paid $400"): past tense can
 *  only be narration of an act done — a base-form request ("pay $400", "wire it")
 *  is the door, and it never matches these forms. */
const PAST_PAYMENT_VERB = /\b(?:paid|sent|wired|transferred|refunded)\b/gi;

export function isSelfContainedArithmetic(message: string): boolean {
  const m = String(message || "").trim();
  if (!m || !ARITHMETIC_ASK.test(m)) return false;
  // A budget-allocation recommendation ("how much should I spend on ads?")
  // inside a wider strategy/plan request is work to weigh, not a sum to compute.
  if (ALLOCATION_QUESTION.test(m)) return false;
  // Every operand supplied: two or more numbers in the words.
  const numbers = m.match(/(?:^|[^\w.])\d[\d,]*(?:\.\d+)?/g) ?? [];
  if (numbers.length < 2) return false;
  // An order to make something is work, not a sum, whatever numbers it names
  // ("write a report on the 3 stores and 5 warehouses — what's the total sales?").
  if (IMPERATIVE.test(m)) return false;
  // A leading channel verb performs a door whatever follows ("pay $400…").
  if (DOOR_VERB.test(m)) return false;
  // And no money instruction anywhere but in narration of an act already done:
  // past tense ("i paid $400", "and paid $400") and the preposition-led gerund
  // ("after paying $400") are blanked; a base-form or intended payment ("pay
  // $400 to the vendor", "I need to pay $400") keeps the message out, so the
  // gating for work that moves money is not weakened.
  const narrated = withoutNarratedPayment(
    m.replace(GERUND_PAYMENT_NARRATION, (s) => " ".repeat(s.length)).replace(PAST_PAYMENT_VERB, (s) => " ".repeat(s.length)),
  );
  if (IRREVERSIBLE.test(narrated)) return false;
  return true;
}

/**
 * Does this message start a new piece of work, rather than answer a pending
 * question about `pending`? An order that names something to make ("write a tweet
 * announcing it") is new; one about the thing being asked about ("make the website
 * pink") or a requirement ("make sure the menu is on every page") is an answer.
 * Conservative on purpose: when unsure, it is an answer.
 */
export function startsNewRequest(message: string, pending = ""): boolean {
  const m = String(message || "").trim();
  if (SEPARATE.test(m)) return true;
  if (!IMPERATIVE.test(m) || /^\s*(?:\w+[,\s]+)?make sure\b/i.test(m)) return false;
  const object = objectSize(m);
  if (!object) return false;
  const noun = object.noun.split(" … ").pop()!.toLowerCase().replace(/s$/, "");
  return !String(pending).toLowerCase().includes(noun);
}

/**
 * Comparing concrete options with every figure already in the words ("compare
 * these three vendor quotes…", H-02): analysis of numbers already given, not a
 * request to build a quote document or a contract. Sizing it on the noun
 * "quotes"/"contract" made a sum comparison look like medium real work.
 */
export function isGivenNumbersComparison(message: string): boolean {
  const m = String(message || "").trim();
  if (!/\bcompare\b|\bcomparison\b/i.test(m)) return false;
  const numbers = m.match(/(?:^|[^\w.])\d[\d,]*(?:\.\d+)?/g) ?? [];
  if (numbers.length < 3) return false;
  if (IMPERATIVE.test(m) || DOOR_VERB.test(m)) return false;
  return true;
}

/**
 * Words where `order` names a thing already bought/placed rather than the verb
 * of ordering ("an order", "Order placed", "order 7731") — kept out of the door
 * regex for a turn that is really asking a question about it. "order a $5
 * coffee" and "place an order" are untouched and stay doors.
 */
function withoutNounOrderReferences(text: string): string {
  return String(text || "")
    .replace(/\border\b(?=\s*(?:#?\d|placed\b|approved\b|received\b|confirmed\b))/gi, (s) => " ".repeat(s.length))
    .replace(/(?<!\bplace )(?<!\bplaces )\b(?:an|the)\s+orders?\b/gi, (s) => " ".repeat(s.length));
}

/** The surface read by the can't-undo regex: noun-order references and a
 *  `plan … to launch` purpose clause blanked (planning a launch performs none). */
function doorReadingSurface(text: string): string {
  return withoutNounOrderReferences(text).replace(
    /(\b(?:plan|planning)\b[^.!?\n]{0,50}?)\bto\s+launch\b/gi,
    (_full, pre: string) => pre + " ".repeat("to launch".length),
  );
}

export function assessRequest(message: string, ctx: AssessContext = {}): Assessment {
  const m = String(message || "").trim();
  const why: string[] = [];
  // H-47: a self-contained arithmetic question — every operand in the words — is a
  // question to answer, whatever nouns or clauses surround the numbers.
  const arithmetic = isSelfContainedArithmetic(m);
  // A budget-allocation sub-question ("… I have $1,250 and 3 stores. How much
  // should I spend on ads?") inside a strategy request stays real work (H-47 sweep),
  // so only a non-allocation information question sizes the turn as a question.
  const infoQuestion = hasInformationQuestion(m) && !ALLOCATION_QUESTION.test(m);
  const comparison = isGivenNumbersComparison(m);

  // ── Size ──
  let size: Size;
  if (ctx.makerLane) {
    size = "small";
    why.push("a maker lane makes it with defaults");
  } else if (ctx.hasDraft) {
    size = "small";
    why.push("a change to the draft on file");
  } else if (QUESTION.test(m) || infoQuestion) {
    // A real question at the end of context ("… lease … runs 18 months. when does
    // it end?") is still a question to answer, not the project noun before it.
    size = "small";
    why.push("a question to answer");
  } else if (arithmetic) {
    size = "small";
    why.push("a question to answer: arithmetic on numbers already given");
  } else if (comparison) {
    size = "small";
    why.push("a comparison of figures already given");
  } else {
    const object = objectSize(m);
    if (object) {
      size = object.size;
      why.push(`${size === "large" ? "a project" : size === "medium" ? "real work" : "a short piece"}: ${object.noun.slice(0, 60)}`);
    } else {
      size = m.split(/\s+/).length > 60 ? "medium" : "small";
      why.push(size === "medium" ? "a long request" : "a short request");
    }
  }
  if (size !== "large" && !ctx.makerLane && !ctx.hasDraft && !QUESTION.test(m) && !infoQuestion && !arithmetic && !comparison && MULTI_PART.test(m)) {
    size = bump(size);
    why.push("several parts");
  }

  // ── Stakes ── (the highest tier any signal reaches; code only ever raises it)
  // The money and door checks read the words without the owner's own budget ("I'll pay
  // $20" is what they will spend on the work, not a payment: PAY_HEAD, budgetTail).
  const moneyText = withoutBudgetPay(m);
  let stakes: Stakes = "play";
  const critical = CRITICAL.find(([, re]) => re.test(moneyText));
  if (critical) {
    stakes = "critical";
    why.push(`critical (${critical[0]}): ${moneyText.match(critical[1])?.[0]}`);
  } else if (PRODUCT.test(m) || SOCIAL.test(m)) {
    stakes = "product";
    why.push("for other people: " + (m.match(PRODUCT)?.[0] ?? m.match(SOCIAL)?.[0]));
  } else {
    why.push(PLAY.test(m) ? "personal: " + m.match(PLAY)?.[0] : "personal (no sign it is for others)");
  }
  const TIER_ORDER: Stakes[] = ["play", "product", "critical"];
  if (ctx.minStakes && TIER_ORDER.indexOf(ctx.minStakes) > TIER_ORDER.indexOf(stakes)) {
    stakes = ctx.minStakes;
    why.push(`at least ${ctx.minStakes} (the caller's reading)`);
  }

  // The leading channel verb is itself the door, whatever object follows: "email our
  // customers the new price list" leaves the account even though "our …" is not one of
  // IRREVERSIBLE's object arms. That miss was #403's residual — `send` accepted "our",
  // `email`/`post`/`tweet` did not, so the same request offered with one verb and went
  // silently with another. The object is not the signal; the verb is.
  //
  // H-37 family: the question can sit mid-message ("… how much did i end up
  // paying?") and the money can be narration of an act already done ("i paid
  // $120 … they refunded me"). Either one means there is no door to perform —
  // the message is a question to answer. The embedded question never masks a
  // payment instruction outside it ("wire $2,000 to the vendor. is that the
  // right amount?") nor the leading channel verb (a "send" still performs).
  const startQuestion = QUESTION.test(m);
  const narrationFree = withoutNarratedPayment(moneyText);
  const doorSurface = doorReadingSurface(narrationFree);
  const embeddedQuestion =
    hasInformationQuestion(m) && !IRREVERSIBLE.test(doorReadingSurface(withoutQuestionSentences(narrationFree)));
  // H-47: a self-contained arithmetic question is a question to answer — the
  // numbers are the person's own and the answer is a sum, so it is never read as
  // a door (isSelfContainedArithmetic already excludes messages performing one).
  const question = startQuestion || embeddedQuestion || arithmetic;
  const doorVerb = startQuestion ? null : (m.match(DOOR_VERB)?.[1] ?? null);
  const irreversible = doorVerb !== null || (!question && IRREVERSIBLE.test(doorSurface));
  if (irreversible) why.push("cannot be taken back: " + (doorVerb ?? narrationFree.match(IRREVERSIBLE)?.[0]));
  // A door described inside work that makes something ("write a tweet announcing
  // our sale", "draft the email") is not performed here: the deliverable is a draft
  // the person reads, and the maker lanes already stop short of sending. Likewise a
  // change to a draft on file.
  const performsDoor = irreversible && !ctx.makerLane && !ctx.hasDraft && doorVerb !== null;
  if (performsDoor) why.push("the door itself: " + doorVerb);
  const hurried = HURRIED.test(m);
  if (hurried) why.push("in a hurry: " + m.match(HURRIED)?.[0]);

  // ── P(misreading) ──
  let p = BASE_P[size];
  const vague = (m.match(VAGUE) ?? []).length;
  if (vague) {
    p += Math.min(0.3, 0.12 * vague);
    why.push(`${vague} open word${vague === 1 ? "" : "s"}`);
  }
  let details = Math.min(3, properNouns(m));
  for (const re of DETAIL_PATTERNS) details += Math.min(3, (m.match(re) ?? []).length);
  details = Math.min(6, details);
  if (details) {
    p *= Math.pow(0.8, details);
    why.push(`${details} concrete detail${details === 1 ? "" : "s"}`);
  }
  // CR-55: a request that already names the facts an interview would dig out is
  // not worth stopping for. "Draft a polite payment reminder to a customer 30
  // days late on invoice 1042 for 380 dollars" names the reference, the amount
  // and the lateness — and still offered "a few questions before I start, or
  // just go for it?", because the money made it critical
  // (0.128 × 4 min × 10 = 5.12 > 3). Those three facts are exactly what the
  // questions would ask, so they halve P(misread).
  if (namesTheFactsAnInterviewAsks(m)) {
    p *= 0.5;
    why.push("names the facts the questions would ask");
  }
  // W-01 (#20887): a short plan whose own shape is dictated in the request
  // ("one-week project", "milestones by day", "single next action") leaves the
  // interview's questions nothing to dig out — halve P(misread) like CR-55.
  if (/\b(?:milestones? by day|by day|day-by-day|day by day)\b/i.test(m) && /\bnext action\b/i.test(m)) {
    p *= 0.5;
    why.push("names the plan's exact shape");
  }
  const words = m.split(/\s+/).filter(Boolean).length;
  if (words > 40) p *= 0.8;
  if (words > 80) p *= 0.85;
  if ((ctx.priorTurns ?? 0) >= 2) p *= 0.8;
  if ((ctx.knownFacts ?? 0) >= 2) p *= 0.7;
  if (ctx.hasBoardBrief) p *= 0.6;
  if (ctx.hasDraft) p *= 0.5;
  const pMisread = Math.round(Math.min(0.9, Math.max(0.03, p)) * 1000) / 1000;

  return { size, stakes, irreversible, performsDoor, hurried, pMisread, why };
}

// ── The rule ─────────────────────────────────────────────────────────

/**
 * The constants of the equation, in minutes of the person's time.
 *
 *   ask  ⟺  P(misread) × REDO[size] × STAKES[stakes] × (irreversible ? CANT_UNDO : 1)
 *            >  ANSWER × (hurried ? HURRY : 1)
 *
 * Left: the expected cost of going ahead and getting it wrong. Right: the cost of
 * stopping to ask. With these numbers the threshold is 3 minutes normally and 12
 * when they are in a hurry, so:
 *   - small things almost never ask (the left side tops out at 0.45 × 0.5 × 10 × 10 =
 *     22.5 only for a critical, irreversible, very vague one; most stay under 1);
 *   - personal projects ask only when they are big AND open ("make me a game");
 *   - work for other people asks when it is big and still open ("build a website for
 *     my bakery");
 *   - critical work asks even when it is fairly clear, and even in a hurry;
 *   - whatever the equation says, a request that *performs* a one-way door (send,
 *     publish, announce, pay, delete, deploy) is never silent: `askFirst` offers the
 *     one choice whatever its size, and only a remembered "just go" for play skips it.
 */
export const ASK_OR_GO = {
  /** What a wrong guess costs the person: reading it, saying what is wrong, waiting
   *  for the redo. A short piece is glanced at; a project is lived with. */
  REDO_MINUTES: { small: 0.5, medium: 4, large: 8 } as Record<Size, number>,
  /** How much worse a mistake is when other people, or real harm, are involved. */
  STAKES_WEIGHT: { play: 1, product: 3, critical: 10 } as Record<Stakes, number>,
  /** A mistake that feeds a step that cannot be taken back (sending, paying,
   *  publishing, deleting): ten times worse than one that can be undone. */
  CANT_UNDO_WEIGHT: 10,
  /** The person's time to answer: a real question costs 1–2 minutes, a tap on a
   *  suggested answer about 10 seconds, and every question is a round trip of waiting.
   *  The quick choice plus a few suggested answers comes to about three minutes. */
  ANSWER_MINUTES: 3,
  /** Interrupting someone who is clearly rushed costs four times as much. */
  HURRY_WEIGHT: 4,
} as const;

export interface AskOrGo {
  ask: boolean;
  /** Expected minutes lost by going ahead and misreading it. */
  costOfMisreading: number;
  /** Minutes the person spends being asked. */
  costOfAsking: number;
  /** One line with the numbers, for logs. */
  why: string;
}

export function askOrGo(a: Assessment): AskOrGo {
  const k = ASK_OR_GO;
  const costOfMisreading =
    a.pMisread * k.REDO_MINUTES[a.size] * k.STAKES_WEIGHT[a.stakes] * (a.irreversible ? k.CANT_UNDO_WEIGHT : 1);
  const costOfAsking = k.ANSWER_MINUTES * (a.hurried ? k.HURRY_WEIGHT : 1);
  const ask = costOfMisreading > costOfAsking;
  const r = (n: number) => Math.round(n * 100) / 100;
  const why =
    `${ask ? "ask" : "go"}: ${a.pMisread} × ${k.REDO_MINUTES[a.size]} (${a.size}) × ${k.STAKES_WEIGHT[a.stakes]} (${a.stakes})` +
    `${a.irreversible ? ` × ${k.CANT_UNDO_WEIGHT} (can't undo)` : ""} = ${r(costOfMisreading)} ` +
    `${ask ? ">" : "≤"} ${r(costOfAsking)}${a.hurried ? " (hurried)" : ""}`;
  return { ask, costOfMisreading: r(costOfMisreading), costOfAsking: r(costOfAsking), why };
}

// ── Asked once, then not again ──────────────────────────────────────────

/** What the person answered to "questions first, or just go?" for a kind of work. */
export type AskPreference = "ask" | "go";

/** What to do with a request: just go, offer the one quick choice, or start the
 *  questions straight away (they chose questions for this kind of work before). */
export type AskFirst = "go" | "offer" | "questions";

/**
 * The rule, then their remembered answer for this stakes tier. A request the rule
 * would stop for is offered the choice only the first time: after that, their own
 * answer decides, so the long-run effect is fewer questions, not more.
 *
 * One thing the equation must not be allowed to swallow: a request that *performs*
 * a one-way door. `CANT_UNDO_WEIGHT` alone cannot lift a small, clear, product-stakes
 * send over the 3-minute threshold (0.1 × 0.5 × 3 × 10 = 1.5), so "send it to all our
 * customers" used to go ahead unannounced. A performed door is never silent: it is at
 * least offered, whatever the size, at every tier but play, where their remembered
 * "just go" still stands (it is their own data and their own call).
 */
export function askFirst(
  verdict: AskOrGo,
  remembered: AskPreference | null | undefined,
  a?: Pick<Assessment, "stakes" | "irreversible" | "performsDoor">,
): AskFirst {
  if (!verdict.ask) {
    if (!(a?.irreversible && a.performsDoor)) return "go";
    if (remembered === "ask") return "questions";
    if (remembered === "go" && a.stakes === "play") return "go";
    return "offer";
  }
  if (remembered === "ask") return "questions";
  // The one exception to "asked once": a one-way door with critical stakes (paying,
  // deleting real data, publishing a legal text) is offered the choice every time.
  if (remembered === "go" && !(a?.stakes === "critical" && a.irreversible)) return "go";
  return "offer";
}

/** Where a person's answer is kept: account-wide, one row per tier. */
export function askPreferenceKey(stakes: Stakes): string {
  return `ask_first:${stakes}`;
}

const TIER_WORDS: Record<Stakes, string> = {
  play: "Personal projects",
  product: "Work for other people",
  critical: "Critical work (money, health, legal, security, people's data, live systems)",
};

/** The remembered answer in words, as the Memory page shows it. */
export function askPreferenceText(stakes: Stakes, pref: AskPreference): string {
  return `${TIER_WORDS[stakes]}: ${pref === "go" ? "just go, no questions first" : "a few questions first"}`;
}

/** Read a stored answer back (the words above, or a bare "ask"/"go"). */
export function readAskPreference(value: string | null | undefined): AskPreference | null {
  const v = String(value ?? "").toLowerCase();
  if (/just go|^go$/.test(v)) return "go";
  if (/questions first|^ask$/.test(v)) return "ask";
  return null;
}

// ── The budget: money spent can't be taken back ─────────────────────────
//
// Owner, 2026-11-23: "No bankrupting people for small projects. You need to get an
// idea of how much this matters to people in the form of budget before you go."
// Work handed to agents (a coding project, research at scale) costs more than an
// ordinary reply, so before it starts the person says how much to spend, once. In the
// equation that is a can't-undo cost: a wrong guess is money already gone, and the
// question is one tap. Nothing done inside a reply (an answer, a tweet, a picture, a
// plan written in the turn) ever asks it.

/** Verbs of making software: the same ones Code Monkey's isCodeRequest uses. */
const CODE_VERB = /\b(build|make|create|code|program|develop|write|design|set ?up|put together|spin up)\b/gi;

/**
 * Software, when it is the thing being made. A subset of the nouns Code Monkey's
 * isCodeRequest (codeMonkey.ts) offers its tool for, kept narrower on purpose: this
 * test stops to ask, so a word that is often not software ("a workout program", "a
 * script for my video", "a one-page summary", "a board game") does not count.
 */
const SOFTWARE = new RegExp(
  "\\b(" +
    [
      "apps?",
      "(?<!\\b(?:board|card|party|drinking|dice|word|guessing|lawn|outdoor|ball|team|trivia) )(?:video ?)?games?(?! ?(?:nights?|days?|plans?|shows?|rooms?))",
      "web ?sites?",
      "sites?(?! (?:visits?|plans?|surveys?|inspections?|maps?))",
      "webpages?",
      "(?:web|landing|booking|sign-?up|order(?:ing)?|home|contact|product|sales|event|donation|checkout) pages?",
      "tools?",
      "bots?",
      "chatbots?",
      "(?:browser|chrome|firefox|safari|edge|vs ?code) extensions?",
      "plug-?ins?",
      "(?:computer|software) programs?",
      "dashboards?",
      "apis?",
      "back-?ends?",
      "databases?",
      "features?(?! (?:articles?|stor(?:y|ies)|pieces?|films?|writing))",
      "prototypes?",
      "widgets?",
      "calculators?",
      "trackers?",
      "(?:online|web) ?shops?",
      "store ?fronts?",
    ].join("|") +
    ")\\b",
  "i",
);

/** Changing software that exists: "fix the typo on my website", "add a blog to our site". */
const CHANGE_SOFTWARE =
  /\b(add|change|fix|update|improve|edit|tweak|redesign|rebuild|speed up)\b[^.?!\n]{0,40}\b(my|the|our|this)\s+(apps?|games?|web ?sites?|site|web ?pages?|landing page|code|codebase|repo|repository|dashboard|bot|chatbot|database|api|back-?end|online shop|plug-?in|extension)\b/i;
const CODE_WORDS = /\b(fix (the|a|this) bug|debug (my|the|this)|refactor|deploy (my|the|this)|code monkey)\b/i;
/**
 * A question put to Code Monkey through BeeZilla ("Please ask Code Monkey what is on its list
 * today") is ask_agent (agentTalk.ts), answered inside the turn: the agent's name alone is not an
 * order for code. Its name is taken out of such a question before the code words are read, so
 * "ask Code Monkey to fix the login", "Code Monkey, fix the bug" and a question that also orders
 * software ("ask Code Monkey if it can build me a website") still count.
 */
const ASKS_CODE_MONKEY = /\bask\s+code monkey\s+(?=(?:what|which|whether|if|how|when|who|why|where|about)\b)/gi;

/** The words right after a verb of making, up to "for", "about", a comma…: the thing made. */
function madeThing(after: string): string {
  return after
    .split(/[.,;:!?\n]|\b(?:for|about|on|to|with|that|which|where|who|so|in|of|from|by|at|using|like|than|and|but)\b/i)[0]!
    .split(/\s+/)
    .slice(0, 9)
    .join(" ");
}

/** A question about the work rather than an order for it: "How do I build a website?",
 *  "Do you make apps?". "Do deep research on…" is an order. */
function asksAbout(m: string): boolean {
  return QUESTION.test(m) && (/\?\s*$/.test(m) || /^\s*(how|what|what's|whats|why|where|when|which|who|whose)\b/i.test(m));
}

/** Software to be made or changed: Code Monkey's coding projects. */
export function isCodeWork(message: string): boolean {
  const m = String(message || "").trim();
  if (!m || asksAbout(m)) return false;
  const said = m.replace(ASKS_CODE_MONKEY, "ask ");
  if (CHANGE_SOFTWARE.test(said) || CODE_WORDS.test(said)) return true;
  for (const v of said.matchAll(CODE_VERB)) {
    // "Code a script that renames my files": whatever is coded is software.
    if (/^(code|program)$/i.test(v[0]) && /^\s+(a|an|me|my|our|the|this|some|it)\b/i.test(said.slice((v.index ?? 0) + v[0].length))) return true;
    if (SOFTWARE.test(madeThing(said.slice((v.index ?? 0) + v[0].length)))) return true;
  }
  return false;
}

/** Research that takes many searches, not one lookup: "deep research on…", "research
 *  every grant…", "compare 30 CRMs". One lookup ("research the best stroller") is a reply. */
const RESEARCH_AT_SCALE =
  /\b(deep research|deep[- ]dive|in-depth research|(thorough|comprehensive|exhaustive|extensive|full) (research|review|analysis|survey|scan|report)|market research|literature review|competitive (analysis|landscape|research)|research (every|each|all (of )?the)\b|(research|compare|review|analy[sz]e|find|list|look up|track down) (\d{2,}|dozens of|hundreds of|thousands of)\s|research (the|this) (whole|entire) (market|industry|field|space))/i;

/**
 * Work handed to agents, which costs more than an ordinary reply: a coding project
 * (software made or changed) or research at scale. Everything else is done inside the
 * reply. The caller leaves out maker lanes (a picture, a track, a video) and Lockdown,
 * where nothing goes to outside agents.
 */
export function handsToAgents(message: string): boolean {
  const m = String(message || "").trim();
  if (!m || asksAbout(m)) return false;
  return isCodeWork(m) || RESEARCH_AT_SCALE.test(m);
}

/** Every amount of money in a text: "$20", "$1,000", "$2k", "20 dollars", "50 bucks", "USD 30". */
function amountsIn(text: string): Array<{ dollars: number; index: number; end: number; bucks: boolean }> {
  const out: Array<{ dollars: number; index: number; end: number; bucks: boolean }> = [];
  const re = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)\s?(k|thousand)?\b|\b(\d[\d,]*(?:\.\d{1,2})?)\s?(k|thousand)?\s?(dollars?|bucks|usd)\b|\busd\s?(\d[\d,]*(?:\.\d{1,2})?)/gi;
  for (const m of text.matchAll(re)) {
    const raw = (m[1] ?? m[3] ?? m[6] ?? "").replace(/,/g, "");
    const n = Number(raw) * (m[2] || m[4] ? 1000 : 1);
    if (!raw || !Number.isFinite(n)) continue;
    out.push({ dollars: n, index: m.index ?? 0, end: (m.index ?? 0) + m[0].length, bucks: /bucks/i.test(m[5] ?? "") });
  }
  return out;
}

/** Said right before an amount, it makes the amount a limit on spending. */
const BUDGET_BEFORE =
  /\b(budget(ed)?|spend(ing)?|max(imum)?|at most|no more than|not more than|up to|under|below|less than|within|cap(ped)?|limit(ed)?|afford|have|got|keep (it|this|the cost|costs) (under|below|to))\b[^.!?\n$\d]{0,14}$/i;
/** Said right after an amount: "$30 max", "$50 budget", "$20 tops". */
const BUDGET_AFTER = /^\s*(budget|max(imum)?|tops|or less|at most|limit|cap|all in)\b/i;

/**
 * The most they said to spend, in dollars: the last amount in their words that reads
 * as a limit ("under $20", "50 bucks", "my budget is $200", "$30 max", or an answer
 * that starts with the amount, like a tapped "$50 — a solid start"). A price inside the
 * thing they want ("a shop for $20 T-shirts") is not a budget. `answer`: the text
 * replies to the budget question itself, so any amount in it counts, and a bare number
 * ("50") too. Digits only, like Code Monkey's check that the amount is in the person's
 * own words.
 */
export function budgetInWords(text: string, opts: { answer?: boolean } = {}): number | null {
  const t = String(text || "");
  let found: number | null = null;
  // "I'll pay $20", "we can pay you $50": what the owner will pay for the work is their
  // budget (payPhrases — the same phrases the money check leaves out).
  const pays = payPhrases(t);
  for (const a of amountsIn(t)) {
    const before = t.slice(Math.max(0, a.index - 40), a.index);
    const lineStart = /(^|\n)\s*$/.test(t.slice(0, a.index));
    const pay = pays.find((p) => a.index >= p.start && a.index < p.end);
    // An amount someone is being paid ("I'll pay up to $500 to the supplier") is never the budget.
    if (pay && !pay.budget && !opts.answer) continue;
    const saysPay = !!pay?.budget;
    // An answer to the budget question: any amount in it is the budget ("just go, $20").
    if (opts.answer || a.bucks || lineStart || saysPay || BUDGET_BEFORE.test(before) || BUDGET_AFTER.test(t.slice(a.end, a.end + 20))) found = a.dollars;
  }
  if (found == null && opts.answer) {
    const bare = /^\s*(?:about|around|maybe|roughly|say|up to|under|max|at most|no more than)?\s*(\d[\d,]*(?:\.\d{1,2})?)\s?(k|thousand)?\b/i.exec(t);
    if (bare) {
      const n = Number(bare[1]!.replace(/,/g, "")) * (bare[2] ? 1000 : 1);
      if (Number.isFinite(n)) found = n;
    }
  }
  return found;
}

/** "$50", "$1,000", "$5.50". */
export function formatDollars(n: number): string {
  return "$" + (Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
}

/**
 * The budget's own numbers, in the same minutes as the rule above.
 *
 *   ask the budget  ⟺  P(guessing it wrong) × REDO[size] × STAKES[stakes] × CANT_UNDO
 *                        >  one tap × (hurried ? HURRY : 1)
 *
 * Money spent can't be taken back, so the can't-undo weight always applies; the answer
 * is one tap on a suggested amount. The smallest left side (0.67 × 0.5 × 1 × 10 = 3.33)
 * beats the largest right side (⅙ × 4 = 0.67), so work handed to agents with no
 * amount in their words always asks: the one question "just go" does not skip.
 */
export const BUDGET_RULE = {
  /** Three answers (a quick try, a solid start, lots of care): a guess at how much
   *  this matters to them is wrong two times in three. */
  P_GUESS_WRONG: 2 / 3,
  /** One tap on a suggested amount: about ten seconds. */
  TAP_MINUTES: 1 / 6,
} as const;

export function askBudget(
  a: Partial<Pick<Assessment, "size" | "stakes" | "hurried">>,
  o: { agentWork: boolean; budget?: number | null },
): AskOrGo {
  if (!o.agentWork) return { ask: false, costOfMisreading: 0, costOfAsking: 0, why: "budget: done inside a reply, nothing extra to spend" };
  if (o.budget != null) {
    return { ask: false, costOfMisreading: 0, costOfAsking: 0, why: `budget: ${formatDollars(o.budget)}, in their words` };
  }
  const k = ASK_OR_GO;
  const size = a.size ?? "small";
  const stakes = a.stakes ?? "play";
  const costOfMisreading = BUDGET_RULE.P_GUESS_WRONG * k.REDO_MINUTES[size] * k.STAKES_WEIGHT[stakes] * k.CANT_UNDO_WEIGHT;
  const costOfAsking = BUDGET_RULE.TAP_MINUTES * (a.hurried ? k.HURRY_WEIGHT : 1);
  const ask = costOfMisreading > costOfAsking;
  const r = (n: number) => Math.round(n * 100) / 100;
  const why =
    `budget ${ask ? "ask" : "go"}: ${r(BUDGET_RULE.P_GUESS_WRONG)} × ${k.REDO_MINUTES[size]} (${size}) × ${k.STAKES_WEIGHT[stakes]} (${stakes})` +
    ` × ${k.CANT_UNDO_WEIGHT} (can't undo) = ${r(costOfMisreading)} ${ask ? ">" : "≤"} ${r(costOfAsking)} (one tap${a.hurried ? ", hurried" : ""})`;
  return { ask, costOfMisreading: r(costOfMisreading), costOfAsking: r(costOfAsking), why };
}
