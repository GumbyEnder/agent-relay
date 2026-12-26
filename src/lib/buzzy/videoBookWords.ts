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
const SUGGESTS = /^(?:(?:can|could|shall|may|might) (?:we|i)|why (?:not|don['’]t (?:we|you))|(?:how|what) about|what if|let['’]?s)\b.*\b(?:mak|chang|us(?:e|ing)\b|giv|add|remov|redo|remak|replac|turn|set|put|keep|draw|record|start|stop|continu)|^(?:can|could)\b.*\bbe (?:more|less|a (?:bit|little)|\w+er)\b/i;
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
    || /^(?:is|are|was|were|does|did|has|have|do (?:you|we|i|they)|(?:would|could|will|can|should|may|might)(?!\s+you\b))\s+[\w$]+/i.test(m);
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
/** Everything that names one: a book to hear or watch, a drama, a documentary, an illustrated story. */
const THING = String.raw`(?:${A_BOOK}|(?:audio|radio)\s+(?:drama|play)s?|(?:narrated|illustrated|animated)\s+(?:book|story|stories|history|chapter|bible|video)|(?:full|whole|entire|feature)[\s-]+(?:length\s+)?(?:movie|film)|documentary|docu-?series|mini-?series)`;
/** "my audiobook", "the Ruth video book": one that is there already ("the story into an audiobook" is not). */
const THEIR_BOOK = new RegExp(String.raw`\b(?:my|our|your|his|her|their|the|this|that|these|those)\s+(?:(?!(?:into|as|an?|in|for|with|of|to|and|on|about|from|by|be|is)\b)[\w'’-]+\s+){0,2}${A_BOOK}\b`, "i");
const TOPIC = String.raw`(?:(?:to be|that is|that['’]s)\s+)?(?:of|about|on|for|from|covering|based on|called|named)\b`;
const MAKING = String.raw`(?:make|create|produce|build|generate|render|write|record|do|start|begin|turn|put together|give (?:me|us)|get (?:me|us)|have|want|need|(?:i|we)(?:['’]d| would) (?:like|love)|let['’]?s)`;
/** "start my audiobook about bees", "I want the audiobook of Ruth": a new one all the same. */
const NEW_OF_IT = new RegExp(String.raw`\b${MAKING}\b[^.!?]*?\b${A_BOOK}\s+${TOPIC}`, "i");

/** Words about a book that exists already, not an order for a new one. */
export function aboutTheirBook(text: string): boolean {
  return THEIR_BOOK.test(text) && !NEW_OF_IT.test(text);
}

const HELLO = String.raw`(?:(?:hey|hi|hello|ok(?:ay)?|so|and|but|now|then|yes|please|beezilla)[,!\s]+)*`;
const TELLS = /^\s*(?:i|we)(?:['’]ve| have)? (?:just |already |really |once )?(?:watched|saw|heard|listened to|read|liked?|loved?|enjoy(?:ed)?|ordered|paid|made|bought|got|tried|asked|started|finished|lost)\b|^\s*tell me about\b/i;
/** "Is there an audiobook of Ruth?", "Does it make audiobooks?", "Will my audiobook be saved?" */
const QUESTION_FIRST = new RegExp(String.raw`^\s*${HELLO}(?:how|what|why|where|when|which|who|whose|is|are|was|were|does|did|has|had|do you|(?:do|have|will|would|should|can|could|may|might)\s+(?:i|we|they|it|he|she|there|this|that|these|those|my|our|your|his|her|their|the|${A_BOOK}))\b`, "i");
/** "Can I have an audiobook about bees?", "Could we do a documentary on Rome?" */
const MAY_I = new RegExp(String.raw`^\s*${HELLO}(?:can|could|may|might)\s+(?:i|we)\s+(?:please\s+)?(?:have|get|make|do|order|create|hear|watch)\b[^.!?]*\b${THING}\s+${TOPIC}`, "i");
/** "make me an audiobook …", "Turn the story into an audiobook", "I love documentaries. Make me one about bees". */
const ORDER = new RegExp(String.raw`\b${MAKING}\b[^.!?\n]*\b(?:${THING}|one)\b`, "i");
const NOT_WANTED = new RegExp(String.raw`\b(?:don['’]?t|do not|didn['’]?t|did not|never|no longer|can['’]?t|cannot|won['’]?t|will not|not)\s+(?:\w+\s+){0,2}${MAKING}\b[^.!?\n]*\b${THING}\b`, "i");
/** Named first, with what it is about: "An audiobook of Psalm 23, please", "audiobook about bees", "Audiobook: Ruth 1". */
const NAMED_FIRST = new RegExp(String.raw`^\s*${HELLO}(?:an?\s+|another\s+|one\s+|new\s+)?(?:(?!(?:any|no|is|are|was|has|had|does|did)\b)[\w'’-]+\s+){0,3}?${THING}(?:\s*[:–—-]\s*\S|\s+${TOPIC}|\s+(?:with|without|telling|explaining|please)\b|\s+(?:chapter\s+)?(?:\d\s+)?\p{L}+\s+(?:chapter\s+)?\d)`, "iu");

/**
 * Does this ask for a book, a documentary or a drama to be made? It costs money, so it has to be asked for:
 * naming one is not enough ("Audiobook done yet?", "audiobook has no sound"), and neither is a question.
 */
export function ordersABook(text: string): boolean {
  if (MAY_I.test(text)) return true;
  if (QUESTION_FIRST.test(text) || aboutTheirBook(text) || NOT_WANTED.test(text)) return false;
  const rest = text.replace(/^\s*tell me about\s*/i, "");
  if (TELLS.test(text)) return ORDER.test(rest.split(/(?<=[.!?])\s+/).slice(1).join(" "));
  if (ORDER.test(text)) return true;
  return NAMED_FIRST.test(text) && !/\?\s*$/.test(text);
}
