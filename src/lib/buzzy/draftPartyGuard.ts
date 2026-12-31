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

export function settleDraftAddressee(text: string, message: string): DraftSettle {
  const body = String(text || "");
  const m = String(message || "");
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

  // If the message explicitly says to reply/write TO that person by name ("reply to Lena"),
  // they ARE the recipient — keep their greeting.
  if (new RegExp(`\\b(?:reply|write|respond|message)\\s+to\\s+${escRe(first)}\\b`, "i").test(m)) {
    return { text: body, fired: [] };
  }

  const namedRole = m.match(new RegExp(`\\bmy\\s+${role}\\s+(?:named\\s+)?([A-Z][a-z]+)\\b`));
  const greeting = namedRole ? `Hi ${namedRole[1]},` : "Hello,";

  const replaced = greeting + body.slice(sal[0].length).replace(/^[ \t]*,/, "");
  return replaced === body ? { text: body, fired: [] } : { text: replaced, fired: ["draft_addressee"] };
}

// ── H-42: negative-fact notes stay true in the draft ─────────────────────────

function negativeNotes(message: string): { unshipped: boolean; noDisc: boolean; pct: string | null; unknownDate: boolean; orderNum: string | null } {
  const m = String(message || "");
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
  const n = negativeNotes(message);
  if (!n.unshipped && !n.noDisc && !n.unknownDate) return { text, fired: [] };

  let out = String(text || "");
  const before = out;
  const orderLabel = n.orderNum ? `order ${n.orderNum}` : "this order";
  const capOrder = n.orderNum ? `Order ${n.orderNum}` : "The order";

  // 1. The "no record of a discount" hedge directly contradicts "no discount was approved".
  if (n.noDisc) {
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
  if (n.unshipped && !saysUnshipped) {
    parts.push(n.unknownDate ? `${capOrder} hasn't shipped yet, and I don't have a confirmed delivery date for it.` : `${capOrder} hasn't shipped yet.`);
  } else if (n.unknownDate && !saysNoDate) {
    parts.push(`I don't have a confirmed delivery date for ${orderLabel} yet.`);
  }
  if (n.noDisc && !saysNoDisc) {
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

  if (n.unknownDate && promisesUnconfirmedDelivery(out, message)) {
    out = out
      .replace(/[ \t]*\b(?:It|They|The order)\s+(?:should|will|can)\s+arrive\s+(?:tomorrow|today)\.?/gi, "")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .trim();
  }

  return out === before ? { text: before, fired: [] } : { text: out, fired: ["draft_negative_facts"] };
}
