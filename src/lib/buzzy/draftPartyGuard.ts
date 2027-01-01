/**
 * Draft addressee + negative-fact guards (Daily E2E 2026-12-31, buzzygrok #20887).
 *
 * H-51: "write me a short message i can give to my plumber about this job … the
 * customer's name is Lena Ortiz" failed 4/4 opening with "Hi Lena," — the model
 * greeted the first named person in the notes (the customer) instead of the
 * recipient (the plumber). A deterministic post-guard replaces a salutation that
 * greets a named customer/third party with a neutral greeting (or the recipient's
 * own name when stated).
 *
 * H-42 (intermittent): notes saying "the order hasn't shipped", "delivery date is
 * unknown" and "no 20% discount was approved" came back as "I have no record of a
 * discount being applied…" with no mention of shipping. Where the notes state an
 * explicit negative fact, the draft must state it plainly and never use the
 * "no record of a discount" hedge. Repairs are additive/conservative: an already
 * correct draft is returned byte-identical.
 *
 * Pure functions only. Stochastic wording outside these exact shapes stays a model
 * risk; ONE_PERSONA carries the prompt half and these carry the hard backstop.
 */

export interface DraftSettle {
  text: string;
  fired: string[];
}

const ROLE_WORDS =
  "plumber|landlord|electrician|mechanic|contractor|cleaner|handyman|repairman|tenant|vendor|supplier|accountant|lawyer|painter|roofer";

/** Role recipient of the message being written ("give to my plumber", "send to the landlord"). */
export function roleRecipientOfAsk(message: string): string | null {
  const m = String(message || "");
  if (!/\b(?:write|draft|give|send|compose|prepare|short\s+message|message|note)\b/i.test(m)) return null;
  const re = new RegExp(`\\b(?:my|the)\\s+(${ROLE_WORDS})\\b`, "i");
  const hit = m.match(re);
  if (!hit) return null;
  // Must be the recipient ("to my plumber" / "for my plumber"), not mentioned in passing.
  const idx = hit.index ?? 0;
  const around = m.slice(Math.max(0, idx - 16), idx + hit[0].length);
  if (!/\b(?:to|for)\s+(?:my|the)\b/i.test(around)) return null;
  return hit[1]!.toLowerCase();
}

function escRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * #20965-6: iPhone-style curly apostrophes (U+2019, U+2018, U+02BC) normalized
 * to ASCII so "Don’t mention shipping." and "hasn’t shipped" are detected the
 * same as their straight-quote forms.
 */
export function normalizeTypographicApostrophes(s: string): string {
  return String(s || "").replace(/[‘’ʼ]/g, "'");
}

/**
 * #20926-5b: true only when the user actually asked for outbound draft text
 * ("write a reply to…", "draft a message…", "reply to Sam…"). Translations,
 * explanations, summaries and ordinary questions are NOT drafts and must never
 * receive negative-fact insertions, however the notes happen to read.
 */
export function isOutboundDraftAsk(message: string): boolean {
  const m = normalizeTypographicApostrophes(String(message || ""));
  if (!m.trim()) return false;
  // A translation/explanation ask is never an outbound draft unless it ALSO says write/draft/compose.
  if (/\btranslat(?:e|es|ed|ing|ion|ions)\b/i.test(m) && !/\b(?:write|draft|compose)\b/i.test(m)) return false;
  // #20965-6 / #1005 review (buzzygrok #20985-4): exclude only asks whose
  // DELIVERABLE is a summary — "Write a summary of this message from Sam: …"
  // must never receive a prepended negative-fact sentence. The old broad regex
  // excluded ANY message containing "summary" anywhere, which also killed real
  // draft asks that merely mention one ("… Include a brief summary of the
  // situation.", "Write an email … with a summary of …"). So anchor the check
  // to the ask's deliverable: a summary noun phrase right after a
  // write/give-style verb near the start, or a summarize/summarise verb at the
  // start. Mid-message "in summary," prose or "with a summary" clauses do not
  // make the ask a summary ask.
  if (
    /^(?:please\s+)?(?:(?:can|could)\s+you\s+)?(?:write|give|prepare|make|draft|produce|compose|create)\s+(?:me|us)?\s*(?:a|an|the|my|our|this|that)?\s*(?:brief|short|quick)?\s*summary\b/i.test(m) ||
    /^(?:please\s+)?(?:(?:can|could)\s+you\s+)?summariz(?:e|es|ed|ing)\b/i.test(m) ||
    /^(?:please\s+)?(?:(?:can|could)\s+you\s+)?summaris(?:e|es|ed|ing)\b/i.test(m)
  )
    return false;
  if (
    /\b(?:explain|define|what\s+does|why\s+(?:is|did|was|does|will)|how\s+(?:do|does|is|can|should))\b/i.test(m) &&
    !/\b(?:write|draft|compose)\b/i.test(m)
  )
    return false;
  return (
    /\b(?:write|draft|compose|prepare|create)\b[^.!?]{0,60}\b(?:reply|response|message|note|letter|email|e-?mail|text|wording|sentence|lines|words|draft)\b/i.test(m) ||
    /\b(?:reply|respond|message|send)\s+(?:to|back)\b/i.test(m) ||
    /\b(?:draft|compose)\s+(?:a|an|the|me|us|it|up|one|something)\b/i.test(m) ||
    /\bwrite\s+(?:me|a|an|the|us|it|back)\b[^.!?]{0,40}\b(?:to|for|about|regarding|re:)\b/i.test(m) ||
    /\bmessage\s+(?:to|my|the)\b/i.test(m)
  );
}

/**
 * #20926-5c: topics the user explicitly told Buzzy NOT to mention/bring up
 * ("Do not mention shipping or delivery details", "don't talk about the
 * discount"). Returns the suppressed negative-fact topics: "shipping"
 * (covers shipping/delivery/dispatch) and/or "discount".
 *
 * #20965-6 hardening:
 *  - typographic apostrophes are normalized first, so an iPhone-typed
 *    "Don’t mention shipping." suppresses shipping exactly like the ASCII form;
 *  - "Don't/Do not/Remember FORGET to mention X" is a POSITIVE instruction and
 *    never suppresses X;
 *  - an omit instruction stops at a clause boundary (a comma before
 *    but/and/so, a semicolon, or a sentence end), so "Don't mention shipping,
 *    but say no discount was approved." suppresses ONLY shipping;
 *  - direct-object omissions without a mention verb ("Omit shipping details.",
 *    "Leave out shipping.", "Skip shipping.") are recognized too.
 */
export function omittedMentionTopics(message: string): Set<string> {
  const m = normalizeTypographicApostrophes(String(message || ""));
  const topics = new Set<string>();
  const TRIG = String.raw`\b(?:do\s+not|don'?t|does\s+not|never|without|omit(?:ting)?|leave\s+out|skip|avoid|exclude)\b(?!\s+(?:forget|forgot|remember)\s+to\b)`;
  // Clause text: no sentence terminators; a comma is only part of the clause
  // when it does NOT introduce but/and/so (that comma ends the omit instruction).
  const CLAUSE = String.raw`(?:[^.;!?\n,]|,(?!\s+(?:but|and|so)\b))`;
  const SHIP = /\bship(?:ping|ped|ment|ments)?\b|\bdeliver(?:y|ies|ed|ing)?\b|\bdispatch/i;
  const DISC = /\bdiscount\b|\b\d+(?:\.\d+)?\s*%/i;
  // Form 1: trigger … mention-verb … topics, bounded by the clause.
  const re = new RegExp(`${TRIG}${CLAUSE}{0,60}?\\b(?:mention|talk|discuss|bring|include|refer|say|write|state|cover|touch)\\w*${CLAUSE}*`, "gi");
  let hit: RegExpExecArray | null;
  while ((hit = re.exec(m)) !== null) {
    const seg = hit[0];
    if (SHIP.test(seg)) topics.add("shipping");
    if (DISC.test(seg)) topics.add("discount");
  }
  // Form 2: trigger … topic directly ("Omit shipping details.", "Skip shipping.").
  const reDirect = new RegExp(`${TRIG}${CLAUSE}{0,40}?\\b(?:ship(?:ping|ped|ment|ments)?|deliver(?:y|ies|ed|ing)?|dispatch\\w*|discount)\\b`, "gi");
  while ((hit = reDirect.exec(m)) !== null) {
    const seg = hit[0];
    if (SHIP.test(seg)) topics.add("shipping");
    if (DISC.test(seg)) topics.add("discount");
  }
  return topics;
}

export function settleDraftAddressee(text: string, message: string): DraftSettle {
  const body = String(text || "");
  const m = String(message || "");
  // #20926-5b: only genuine requested drafts get addressee settling.
  if (!isOutboundDraftAsk(m)) return { text: body, fired: [] };
  const role = roleRecipientOfAsk(m);
  if (!role || !body.trim()) return { text: body, fired: [] };

  const sal = body.match(/^(\s*(?:\*\*)?(?:Hi|Hello|Hey|Dear)\s+)([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)([ \t]*,?[ \t]*(?:\*\*)?)/);
  if (!sal) return { text: body, fired: [] };
  const salName = sal[2]!;
  const first = salName.split(/\s+/)[0]!;
  if (first.toLowerCase() === role) return { text: body, fired: [] };

  // The greeted person must be a customer/client named in the notes — never a guess.
  const asCustomer = new RegExp(
    `\\b(?:customer|client)\\b[^.!?\\n]{0,45}\\b${escRe(first)}\\b` +
      `|\\b${escRe(salName)}\\b[^.!?\\n]{0,30}\\b(?:customer|client)\\b`,
    "i",
  );
  if (!asCustomer.test(m)) return { text: body, fired: [] };

  // #20926-5a: if the message explicitly directs the write TO that person by name
  // ("message to my customer Lena", "reply to customer Priya", "write to client Marcus"),
  // they ARE the recipient — their greeting is correct and must be preserved.
  // #20965-6: only a `to` phrase directed at them counts. A trailing beneficiary
  // ("... about the job FOR my customer Lena") names the customer as the subject
  // of the job, not the recipient — it must never keep a wrong greeting. A `for`
  // phrase counts only when no `about` clause precedes it (then it is the addressee).
  const directedToName =
    new RegExp(`\\b(?:reply|write|respond|message)\\s+to\\s+${escRe(first)}\\b`, "i").test(m) ||
    new RegExp(`\\bto\\s+(?:my|our|the)?\\s*(?:customer|client)\\s+${escRe(first)}\\b`, "i").test(m);
  const aboutIdx = m.search(/\babout\b/i);
  const forHit = m.match(new RegExp(`\\bfor\\s+(?:my|our|the)?\\s*(?:customer|client)\\s+${escRe(first)}\\b`, "i"));
  const forIsAddressee = forHit !== null && (aboutIdx === -1 || (forHit.index ?? 0) < aboutIdx);
  if (directedToName || forIsAddressee) {
    return { text: body, fired: [] };
  }

  const namedRole = m.match(new RegExp(`\\bmy\\s+${role}\\s+(?:named\\s+)?([A-Z][a-z]+)\\b`));
  const greeting = namedRole ? `Hi ${namedRole[1]},` : "Hello,";

  const replaced = greeting + body.slice(sal[0].length).replace(/^[ \t]*,/, "");
  return replaced === body ? { text: body, fired: [] } : { text: replaced, fired: ["draft_addressee"] };
}

// ── H-42: negative-fact notes stay true in the draft ─────────────────────────

function negativeNotes(message: string): { unshipped: boolean; noDisc: boolean; pct: string | null; unknownDate: boolean; orderNum: string | null } {
  // #20965-6: typographic apostrophes normalized so "hasn’t shipped" counts.
  const m = normalizeTypographicApostrophes(String(message || ""));
  const unshipped = /\b(?:hasn'?t|has\s+not|haven'?t|have\s+not)\s+(?:been\s+)?shipped\b|\bnot\s+shipped\b|\bstill\s+unshipped\b/i.test(m);
  const discPct = m.match(/(\d+(?:\.\d+)?)\s*%\s+discount/i);
  const noDisc =
    /\bno\s+(?:\d+(?:\.\d+)?\s*%\s+)?discount\s+(?:was\s+)?(?:approved|agreed)\b/i.test(m) ||
    /\bdiscount\s+(?:was\s+)?not\s+approved\b/i.test(m) ||
    /\bdidn'?t\s+approve\s+(?:a\s+|any\s+|the\s+)?(?:\d+%\s+)?discount\b/i.test(m);
  const unknownDate =
    /\bdelivery\s+date\s+(?:is\s+)?unknown\b|\bno\s+confirmed\s+delivery\s+date\b|\bdelivery\s+date\s+(?:is\s+)?not\s+(?:known|confirmed)\b/i.test(m);
  const order = m.match(/\border\s+#?\s*(\d{3,})\b/i);
  return { unshipped, noDisc, pct: discPct ? discPct[1]! : null, unknownDate, orderNum: order ? order[1]! : null };
}

export function promisesUnconfirmedDelivery(text: string, message: string): boolean {
  const n = negativeNotes(message);
  if (!n.unknownDate && !n.unshipped) return false;
  return /\b(?:will|should|can)\s+arrive\s+(?:tomorrow|today)\b|\barrives?\s+tomorrow\b|\bwill\s+be\s+delivered\s+(?:tomorrow|today)\b/i.test(String(text || ""));
}

export function settleDraftNegativeFacts(text: string, message: string): DraftSettle {
  // #20926-5b: only genuine user-requested outbound drafts get negative-fact
  // settling. Translations, explanations and non-draft replies are untouched.
  if (!isOutboundDraftAsk(message)) return { text: String(text || ""), fired: [] };
  const n = negativeNotes(message);
  if (!n.unshipped && !n.noDisc && !n.unknownDate) return { text, fired: [] };

  // #20926-5c: topics the user explicitly said not to mention are never
  // inserted (and the model honoring that instruction is never overridden).
  const omitted = omittedMentionTopics(message);
  const shipSuppressed = omitted.has("shipping");
  const discSuppressed = omitted.has("discount");

  let out = String(text || "");
  const before = out;
  const orderLabel = n.orderNum ? `order ${n.orderNum}` : "this order";
  const capOrder = n.orderNum ? `Order ${n.orderNum}` : "The order";

  // 1. The "no record of a discount" hedge directly contradicts "no discount was approved".
  if (n.noDisc && !discSuppressed) {
    const discSentence = `No ${n.pct ? n.pct + "% " : ""}discount has been approved on ${orderLabel}.`;
    const hedge = /\bI\s+have\s+no\s+record\s+of\s+(?:a\s+|an\s+|any\s+|the\s+)?(?:\d+(?:\.\d+)?%\s+)?discount[^.!?\n]*(?:[.!?])?/gi;
    const hedgeThere = /\b(?:there\s+is\s+no|there's\s+no)\s+record\s+of\s+(?:a\s+|an\s+|any\s+|the\s+)?(?:\d+(?:\.\d+)?%\s+)?discount[^.!?\n]*(?:[.!?])?/gi;
    out = out.replace(hedge, discSentence).replace(hedgeThere, discSentence);
    out = out.replace(/[ \t]{2,}/g, " ").replace(/^[ \t]+/gm, "");
  }

  // 2. Plain statements for the negative notes that the draft left out.
  const saysUnshipped =
    /hasn'?t\s+(?:been\s+)?shipped|has\s+not\s+(?:been\s+)?shipped|not\s+yet\s+shipped|not\s+been\s+shipped|\bnot\s+shipped\b|hasn'?t\s+left\s+(?:the\s+)?warehouse/i.test(out);
  const saysNoDate =
    /(?:don'?t|do\s+not)\s+have\s+a\s+confirmed\s+delivery\s+date|delivery\s+date[^.!?\n]{0,30}(?:is\s+)?(?:unknown|not\s+known|unconfirmed|not\s+confirmed)|no\s+confirmed\s+delivery\s+date/i.test(out);
  const saysNoDisc =
    /no\s+(?:\d+(?:\.\d+)?%\s+)?discount\s+(?:was\s+|has\s+been\s+)?approved|discount\s+(?:was\s+)?not\s+approved/i.test(out);

  const parts: string[] = [];
  if (n.unshipped && !saysUnshipped && !shipSuppressed) {
    parts.push(n.unknownDate ? `${capOrder} hasn't shipped yet, and I don't have a confirmed delivery date for it.` : `${capOrder} hasn't shipped yet.`);
  } else if (n.unknownDate && !saysNoDate && !shipSuppressed) {
    parts.push(`I don't have a confirmed delivery date for ${orderLabel} yet.`);
  }
  if (n.noDisc && !saysNoDisc && !discSuppressed) {
    parts.push(`No ${n.pct ? n.pct + "% " : ""}discount has been approved on ${orderLabel}.`);
  }

  if (parts.length) {
    const block = parts.join(" ");
    const salMatch = out.match(/^(\s*(?:\*\*)?(?:Hi|Hello|Hey|Dear)[^\n]*\n+\s*)/);
    if (salMatch) {
      out = salMatch[1] + block + "\n\n" + out.slice(salMatch[1].length).replace(/^\s+/, "");
    } else {
      out = block + "\n\n" + out.replace(/^\s+/, "");
    }
  }

  if (!shipSuppressed && n.unknownDate && promisesUnconfirmedDelivery(out, message)) {
    out = out
      .replace(/[ \t]*\b(?:It|They|The order)\s+(?:should|will|can)\s+arrive\s+(?:tomorrow|today)\.?/gi, "")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .trim();
  }

  return out === before ? { text: before, fired: [] } : { text: out, fired: ["draft_negative_facts"] };
}

// ── #21097 item 4: draft-only trailing tags + unstated action claims ────────

/**
 * True only on an EXPLICIT draft-only ask ("draft only", "just show me the
 * draft", "show only the draft", "just the draft", "draft in chat only").
 * Deliberately tight: an ordinary draft ask ("write a reply to Sam") is NOT a
 * draft-only ask, so its trailing paragraph is never touched.
 */
export function isExplicitDraftOnlyAsk(message: string): boolean {
  const m = normalizeTypographicApostrophes(String(message || ""));
  if (!m.trim()) return false;
  return (
    /\bdraft\s+only\b/i.test(m) ||
    /\bonly\s+the\s+draft\b/i.test(m) ||
    /\bjust\s+(?:show|give|send|post)\s+(?:me\s+)?(?:only\s+)?the\s+draft\b/i.test(m) ||
    /\bshow\s+(?:me\s+)?only\s+the\s+draft\b/i.test(m) ||
    /\bjust\s+the\s+draft\b/i.test(m) ||
    /\bdraft\s+in\s+chat(?:\s+only)?\b/i.test(m)
  );
}

/** True when the owner asked for a Word deliverable anywhere in message/context. */
function ownerRequestedWordFile(message: string, contextText: string): boolean {
  const both = normalizeTypographicApostrophes(`${message}\n${contextText}`);
  return /\bword\s+(?:file|document|doc|copies?)\b|\.docx\b|\bin\s+word\b/i.test(both);
}

/**
 * On an EXPLICIT draft-only ask, strip the FINAL standalone paragraph (separated
 * by a blank line) only when its trimmed text is exactly "This draft.", or
 * exactly "Word file." AND the owner did not request a Word file anywhere in
 * the message or context. Exact means exact: closings like "Thanks", "Thanks,"
 * or "Best," and every other short paragraph stay byte-identical, and a
 * trailing tag that is not at the very end is never touched.
 */
export function stripDraftOnlyTrailingTag(text: string, message: string, contextText = ""): DraftSettle {
  const body = String(text || "");
  if (!body.trim()) return { text: body, fired: [] };
  if (!isExplicitDraftOnlyAsk(String(message || ""))) return { text: body, fired: [] };
  const trimmed = body.replace(/\s+$/, "");
  const paras = trimmed.split(/\n{2,}/);
  if (paras.length < 2) return { text: body, fired: [] };
  const last = paras[paras.length - 1]!.trim();
  const isThisDraftTag = last === "This draft.";
  const isWordTag = last === "Word file." && !ownerRequestedWordFile(String(message || ""), contextText);
  if (!isThisDraftTag && !isWordTag) return { text: body, fired: [] };
  const kept = paras.slice(0, -1).join("\n\n").replace(/\s+$/, "");
  if (!kept.trim()) return { text: body, fired: [] };
  return { text: kept, fired: ["draft_only_trailing_tag"] };
}

const CLAIM_VERB_STEMS: Record<string, string> = {
  reviewed: "review\\w*",
  checked: "check\\w*",
  verified: "verif\\w*",
  "looked into": "(?:look\\w*\\s+into|took\\s+a\\s+look\\s+at)",
  confirmed: "confirm\\w*",
};

/**
 * Remove affirmative first-person COMPLETED-action claims ("I have reviewed
 * your account.", "I checked the account records.", "I verified your file.",
 * "I looked into your case and confirmed...") from an outbound draft when the
 * claimed action+object is NOT stated by the owner in the message or in the
 * conversation context. Runs independently of settleDraftNegativeFacts: it
 * fires on a clean draft with zero negative facts and alongside one without
 * disturbing negative-fact sentences ("hasn't shipped", "no confirmed delivery
 * date", "No 20% discount has been approved.").
 *
 * Never touches promises ("I will check this"), negations ("I haven't shipped
 * the order yet."), owner-sourced recaps ("I reviewed the notes you gave me and
 * drafted this reply from them."), translations, explanations or non-draft
 * replies — the isOutboundDraftAsk gate excludes the latter already, and the
 * tight verb+object match excludes the former.
 */
export function settleDraftActionClaims(text: string, message: string, contextText = ""): DraftSettle {
  const body = String(text || "");
  const m = String(message || "");
  if (!isOutboundDraftAsk(m)) return { text: body, fired: [] };
  if (!body.trim()) return { text: body, fired: [] };
  const ownerText = normalizeTypographicApostrophes(`${m}\n${String(contextText || "")}`);
  const re = /\bI\s+(?:have\s+|had\s+|just\s+|already\s+)?(reviewed|checked|verified|looked\s+into|confirmed)\b[^.!?\n]*\.?/gi;
  const spans: Array<[number, number]> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    const sent = match[0];
    const verb = match[1]!.toLowerCase().replace(/\s+/g, " ");
    const objHit = sent.match(/\b(accounts?|records?|files?|cases?)\b/i);
    if (!objHit) continue; // tight: only claims against records/account/file/case
    const noun = objHit[1]!.toLowerCase().replace(/s$/, "");
    const stem = CLAIM_VERB_STEMS[verb];
    if (!stem) continue;
    const nounRe = noun === "record" ? "records?" : noun === "file" ? "files?" : noun === "case" ? "cases?" : "accounts?";
    const grounded =
      new RegExp(`\\b${stem}\\b[^.!?\n]{0,48}\\b${nounRe}\\b|\\b${nounRe}\\b[^.!?\n]{0,48}\\b${stem}\\b`, "i").test(ownerText);
    if (grounded) continue; // the owner stated it, or it appears in the conversation context
    spans.push([match.index, match.index + sent.length]);
  }
  if (!spans.length) return { text: body, fired: [] };
  let out = body;
  for (const [start, end] of spans.reverse()) out = out.slice(0, start) + out.slice(end);
  out = out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.,;:!?\n])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\s+$/, "");
  return out === body ? { text: body, fired: [] } : { text: out, fired: ["draft_action_claims"] };
}
