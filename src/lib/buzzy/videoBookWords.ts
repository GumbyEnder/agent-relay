/**
 * What a sentence in Talk does to a video book: order one, change one, or only ask about one. Pure words,
 * shared by the turn (videoBookTurn.ts) and the job (videoBookJob.ts).
 *
 * Live, 25 December 2026: "Is my audiobook finished?" ordered a new 10-minute book and began to spend. A
 * question never orders, never sets a limit and never starts a stopped book again.
 */
const CHANGE = "(?:make|change|use|give|add|remove|drop|redo|remake|replace|fix|let|turn|set|put|keep|draw|record|re-?record|read|try|switch|swap|start|stop|pause|continue)";
const CHANGE_FIRST = new RegExp(String.raw`^(?:(?:please|ok(?:ay)?|and|now|then|also|yes|no|actually|just)[,\s]+)*(?:${CHANGE}|do (?:it|the|that|this|them)\b(?![^.]*\?\s*$))\b`, "i");
const CHANGE_TOO = new RegExp(String.raw`\b(?:and|then|but)\s+(?:(?:also|please|then|now|just)\s+)*${CHANGE}\b`, "i");
/** "Can we make Naomi older?", "Why not make her older?", "How about making it longer?" */
const SUGGESTS = /^(?:(?:can|could|shall|should|may|might) (?:we|i)|why (?:not|don['’]t (?:we|you))|(?:how|what) about|what if|let['’]?s)\b.*\b(?:mak|chang|us(?:e|ing)\b|giv|add|remov|redo|remak|replac|turn|set|put|keep|draw|record|start|stop|continu)/i;
const TELL_ME = /^(?:please\s+)?(?:give me (?:an? |the )?(?:\w+ )?(?:summary|update|status|overview|link|list|rundown|idea|estimate|price|costs?)|let me (?:know|see|hear)|show me|list|summari[sz]e|describe|remind me|tell me|explain)\b/i;

function asksOnly(sentence: string): boolean {
  // "It's for children, ok?" says something; only the little word at its end asks.
  const m = sentence.trim().replace(/[,\s]+(?:ok(?:ay)?|please|all ?right|right|yes|yeah|thanks|thank you)\s*\?+\s*$/i, "");
  if (SUGGESTS.test(m)) return false;
  if (CHANGE_TOO.test(m)) return false;
  if (TELL_ME.test(m)) return true;
  if (CHANGE_FIRST.test(m)) return false;
  if (/^(?:please\s+)?(?:can|could|would|will)\s+you\b/i.test(m)) return /^(?:please\s+)?(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:tell|say|explain|show|describe|remind|let me know)\b/i.test(m);
  return /\?\s*$/.test(m) || /^(?:what|why|how|when|where|who|which|whose)\b/i.test(m)
    || /^(?:is|are|was|were|does|did|has|have|do (?:you|we|i|they))\s+[\w$]+/i.test(m);
}

/**
 * Are these words only asking something about the book? One sentence that wants a change makes the whole
 * message a change ("Show me the sheet. Make her older."), as "Can you make Ruth older?" and "Make Ruth older, ok?" are.
 */
export function asksSomething(message: string): boolean {
  const parts = message.split(/(?<=[.!?;])\s+|\n+/).filter((x) => /\p{L}/u.test(x));
  return parts.length > 0 && parts.every(asksOnly);
}

const A_BOOK = String.raw`(?:audio|video)[\s-]?books?`;
/** "my audiobook", "the Ruth video book": one that is there already ("the story into an audiobook" is not). */
const THEIR_BOOK = new RegExp(String.raw`\b(?:my|our|your|his|her|their|the|this|that|these|those)\s+(?:(?!(?:into|as|an?|in|for|with|of|to|and|on|about|from|by|be|is)\b)[\w'’-]+\s+){0,2}${A_BOOK}\b`, "i");
/** "start my audiobook about bees", "I want the audiobook of Ruth": a new one all the same. */
const NEW_OF_IT = new RegExp(String.raw`\b(?:make|create|produce|build|generate|render|start|begin|write|do|want|need|(?:i|we)(?:['’]d| would) like)\b[^.!?]*?\b${A_BOOK}\s+(?:(?:to be|that is|that['’]s)\s+)?(?:of|about|on|for|from|covering|based on|called|named)\b`, "i");

/** Words about a book that exists already, not an order for a new one. */
export function aboutTheirBook(text: string): boolean {
  return THEIR_BOOK.test(text) && !NEW_OF_IT.test(text);
}

/** "I ordered an audiobook yesterday", "I made a documentary once": telling, not ordering. */
export const TELLS = /^\s*(?:i|we)(?:['’]ve| have)? (?:just |already |really |once )?(?:watched|saw|heard|listened to|read|liked?|loved?|enjoy(?:ed)?|ordered|paid|made|bought|got|tried|asked|started|finished|lost)\b/i;
/** "Is there an audiobook of Ruth?", "Does it make audiobooks?", "Will my audiobook be saved?" */
export const QUESTION_FIRST = /^\s*(?:(?:hey|hi|ok(?:ay)?|so|and|but|beezilla)[,!\s]+)*(?:(?:is|are|was|were|does|did|has|had)\b|(?:do|have|will|would|should|can|could|may|might)\s+(?:i|we|they|it|he|she|there|this|that|these|those|my|our|your|his|her|their|the|audio\s?books?|video\s?books?)\b|do you\b)/i;
