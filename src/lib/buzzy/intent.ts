/**
 * What the person is asking FOR — intent detection that opens the draft gate.
 *
 * This lives in its own module because it is policy, not plumbing: whether a
 * message counts as "make me a file" decides whether the render tools are
 * offered at all. When it is wrong, the model has nothing to call and improvises
 * a limitation ("I can't save files"), which is the failure this file exists to
 * prevent.
 *
 * The rule: a person asking to save, keep, export or write something to a file
 * means a deliverable — even when they never name a format. "Research this and
 * save it in the file" is the canonical phrasing and it used to fall through.
 */

/** Any request that should produce a file in the Library. */
export function isFileRequest(message: string): boolean {
  const m = String(message || "");
  return (
    // save/put/write/export … (within a clause) … file/doc/library/format
    /\b(save|store|put|add|write|export|download|keep)\b[^.\n]{0,48}\b(file|files|library|doc|docs|documents?|pdf|docx?|word|markdown|md|csv|sheet|spreadsheet)\b/i.test(m) ||
    // "save it", "export this", "save the summary"
    /\b(save|export)\s+(it|this|that|the\s+(note|summary|result|list|report|research))\b/i.test(m) ||
    // "make/create/give me a file/document/report"
    /\b(make|create|produce|give me|put (it|this) in)\b[^.\n]{0,24}\b(a\s+)?(file|document|doc|report)\b/i.test(m) ||
    // "as a PDF", "in a .docx" — a named format is a file request on its own
    /\b(as|in)\s+(an?\s+)?\.?(md|markdown|pdf|docx?|word|csv|xlsx?|sheet)\b/i.test(m) ||
    /\bsave (a )?copy\b/i.test(m)
  );
}

/**
 * "Stop asking and do it."
 *
 * A person who has to say this twice has already lost an argument with the
 * product. The failure it names is real: the scripted next question and the
 * plan-then-confirm step both outranked the owner's own instruction, so a
 * complete brief still produced "got a budget in mind?" and "does this plan
 * look right?".
 *
 * This is deliberately its own signal rather than more regex in isDraftRequest:
 * it must ALSO end any questions (oneMode.ts goes straight to the work), not just
 * open the draft gate. Refusing to act on it is never the safer choice — a
 * half-brief with the unknowns marked beats a brief that never ships.
 */
export function isExecuteCommand(message: string): boolean {
  const m = String(message || "");
  return (
    /\b(no more (questions|confirmations?)|stop asking|quit asking|don'?t ask (me )?(any ?more|again)|no (further )?questions)\b/i.test(m) ||
    /\b(just do it|just do the work|do the work|get on with it|start (now|working|generating|building)|begin (now|working)|go ahead and (do|start|build|make))\b/i.test(m) ||
    /\b(i (already )?(told|gave|answered)|already (answered|provided|gave|done the planning)|as i (said|mentioned))\b/i.test(m) ||
    /\b(skip the (questions|interview|plan)|enough (questions|planning)|stop (planning|confirming))\b/i.test(m) ||
    // "Cut to the chase", "just get the job done" (owner, 2026-11-20: "If they say, just get
    // the job done, or cut to the chase… just immediately cut to the chase").
    /\b(cut to the chase|just get (it|the job|this) done|get the job done already|no questions,? just)\b/i.test(m)
  );
}

/**
 * Did they say NOT to make a file of this ("just chat", "don't save this", "no file"),
 * or use a saving word without ordering one?
 *
 *   "told"   : they said it stays in the chat. Nothing is made or filed this turn, not even
 *              when a draft is already on file or the same message says what to write.
 *   "no-ask" : a question about saving ("did you save this as a file?") or a request for
 *              Memory ("save this in your memory"). Not an order for a file, no more.
 *   null     : neither. Every detector here reads the message as it always did.
 *
 * It decides the Library only. The conversation itself is still kept in the history, and
 * what BeeZilla remembers is remember.ts's business.
 *
 * Narrow on purpose, because a false "told" swallows work: the refusal has to be said to
 * BeeZilla, at the start of a clause, about the thing itself. "Don't make the document
 * longer than a page", "tell Sam not to save it" and a quoted "don't save this" are not
 * refusals. "Not a PDF, a Word file" and "no document, draw it" name what they want
 * instead, so those are orders.
 */
export function refusesFile(message: string): "told" | "no-ask" | null {
  const clauses = withoutQuoted(message)
    .split(/[.!?;:\n]+(?=\s|$)|\s*[,—–]\s*|\s+-+\s+|\s+(?:but|and|then|so)\s+/i)
    .map((c) => c.trim())
    .filter(Boolean);
  const read = clauses.map((c) => ({ c, no: refusalIn(c), aside: SAVING_QUESTION.test(c) || (TO_MEMORY.test(c) && !OTHER_KIND.test(c)) }));
  if (read.some((r) => r.no === "any")) return "told";
  const asks = read.filter((r) => !r.no && !r.aside).map((r) => r.c);
  const refused = read.filter((r) => r.no).map((r) => r.no);
  if (refused.length) {
    const another = asks.some((c) => isFileRequest(c) || makesMedia(c) || OTHER_KIND.test(c) ||
      ((refused.includes("draft") || refused.includes("talk")) && isDraftRequest(c)));
    if (!another) return "told";
  }
  if (read.some((r) => r.aside) && !asks.some((c) => isFileRequest(c) || isDraftRequest(c))) return "no-ask";
  return null;
}

/** Quoted words, and what a piece of writing is to say, are material: not something said to BeeZilla. */
function withoutQuoted(message: string): string {
  return String(message || "")
    .replace(/"[^"]*"|“[^”]*”|«[^»]*»/g, "…")
    // A single quote opens only after a space and closes only before one: "don't" is a word.
    .replace(/(^|[\s(:,])['‘](?:[^'’]|['’](?=\p{L})){0,400}['’](?!\p{L})/gu, "$1…")
    .replace(/’/g, "'")
    .replace(/\b(?:write|draft|make|create|says?|saying|reads?|reading)\b([^.!?:\n]{0,80}):[^.!?\n]*/gi, "$1");
}

const FILE_KIND = "(?:files?|library|documents?|docs?|drafts?|pdfs?|docx?|word(?: (?:files?|documents?|docs?))?|spreadsheets?|cop(?:y|ies))";
/** The refused thing ends the thought: "don't make a file yet", never "don't make a file name up". */
const ENDS =
  "(?=\\s*(?:$|[^\\w\\s]|(?:please|thanks|thank you|yet|again|now|for now|this time|any ?more|anywhere|either|though|needed|necessary|required|" +
  "(?:for|of|from|out of|with) (?:this|that|it|me|now)|" +
  `as an? (?:\\w+ )?${FILE_KIND}|(?:to|in|into) (?:an?|the|my|your|our) (?:\\w+ )?(?:${FILE_KIND}|folder|project|computer|drive))\\b))`;
const TO_BEEZILLA =
  "^(?:(?:and|but|so|also|oh|ok|okay|hey|please|actually|just|well|btw)\\s+)*" +
  "(?:(?:can|could|would|will) you (?:please )?|you |i(?:'d| would) (?:rather|prefer)(?: that)? you |i (?:said|told you|asked you) |make sure (?:you |to )?)?";
const NOT_TO = "(?:please )?(?:do not|don'?t|never|not to|not|no need to)\\s+(?:ever |please )?";
const THE_THING = "(?:this|that|it|these|those|any(?:thing| of (?:this|that|it))|(?:this|our|the) (?:chat|conversation)|an? copy)";

const CHAT = "(?:chat|conversation|thread|session)";
/** "Answer in chat only", never "a bug that happens only in chat". */
const SAID_PLAINLY = "^(?:(?!\\b(?:which|who|about|happens?|appears?|is|are|was)\\b).)*?";

const NOT_SAVED = [
  `${TO_BEEZILLA}${NOT_TO}(?:save|store|keep|export|file)\\s+${THE_THING}${ENDS}`,
  `${TO_BEEZILLA}(?:avoid|mind not|please avoid)\\s+(?:saving|storing|keeping|exporting|filing)\\s+${THE_THING}${ENDS}`,
  `\\bwithout\\s+(?:saving|storing|keeping|exporting|filing)\\s+${THE_THING}${ENDS}`,
  `\\bi (?:do not|don'?t) (?:want|need) (?:you to (?:save|store|keep|file) ${THE_THING}|${THE_THING} (?:to be )?(?:saved|stored|kept|filed))${ENDS}`,
  // Kept to this chat. "for this chat" counts only beside a word for keeping.
  `${SAID_PLAINLY}\\b(?:in|to) (?:this |the |our )?${CHAT} only\\b`,
  `${SAID_PLAINLY}\\b(?:only|just) (?:here )?in (?:this |the |our )?${CHAT}\\b(?!')`,
  `\\b(?:save|store|keep|remember) (?:${THE_THING} )?(?:only |just )?(?:for|in|during) this ${CHAT}\\b(?!')`,
].map((s) => new RegExp(s, "i"));

/** Refused by kind, so another kind in the same message is still an order. */
const NO_KIND = [
  `${TO_BEEZILLA}(?:with )?no\\s+(?:new |actual |separate )?(${FILE_KIND})${ENDS}`,
  `\\b(?:without|with no)\\s+(?:(?:making|creating|writing) )?(?:an? |any )?(?:new |separate )?(${FILE_KIND})${ENDS}`,
  `${TO_BEEZILLA}${NOT_TO}(?:make|create|write|produce|generate|give me|start|open)\\s+(?:me )?(?:an? |any |another )(?:new |separate |library )?(${FILE_KIND})${ENDS}`,
  `${TO_BEEZILLA}${NOT_TO}(?:make|turn|put)\\s+${THE_THING}\\s+(?:in|into)\\s+(?:an? |any |the |my )?(${FILE_KIND})${ENDS}`,
  `${TO_BEEZILLA}${NOT_TO}(?:overwrite|replace|touch|update)\\s+(?:the |my |our |that )(?:existing |current |saved |old )?(${FILE_KIND})${ENDS}`,
  `\\bi (?:do not|don'?t) (?:want|need) (?:an? |any |another )(?:new |separate )?(${FILE_KIND})${ENDS}`,
].map((s) => new RegExp(s, "i"));

/** "Let's just chat", "I only want to talk it through". */
const ONLY_TALK = new RegExp(
  "^(?:(?:and|but|so|ok|okay|hey|please|actually|no|let'?s|let us|can we|could we|i|we|i'd|we'd|would|like to|want to)\\s+)*" +
    "(?:just|only)\\s+(?:want(?:ed)? to |wanna |like to |here to )?(?:chat|talk)(?:ing)?" +
    "(?=\\s*(?:$|[^\\w\\s]|(?:about|through|with (?:you|me)|to (?:you|me)|it|this|for|please|now|first|here)\\b))",
  "i",
);
/** Another thing to make, named by its kind. */
const OTHER_KIND = /\b(?:pdf|docx?|word|markdown|csv|xlsx?|spreadsheet|infographic|slides?)\b/i;

/** What this one clause refuses: "any" file at all, one kind of document, or nothing. */
function refusalIn(clause: string): "any" | "kind" | "draft" | "talk" | null {
  // "Don't save it to memory" says where not to keep a fact: remember.ts, not the Library.
  if (/\bmemory\b/i.test(clause)) return null;
  if (NOT_SAVED.some((re) => re.test(clause))) {
    return /\bas an? (?:\w+ )?(?:pdf|docx?|word|spreadsheet|draft)/i.test(clause) ? "kind" : "any";
  }
  for (const re of NO_KIND) {
    const kind = re.exec(clause)?.[1]?.toLowerCase();
    if (kind) return /^(?:file|library|cop)/.test(kind) ? "any" : /^draft/.test(kind) ? "draft" : "kind";
  }
  return ONLY_TALK.test(clause) ? "talk" : null;
}

/** "Did you save this as a file?", "how do I export it?": about saving, not an order to. */
const SAVING_QUESTION = new RegExp(
  "^(?:(?:and|but|so|ok|okay|hey)\\s+)*(?:" +
    "(?:how (?:do|can|would|should|to)|where|when|why(?! not\\b)|(?:did|have|has|had) you)\\b.{0,60}\\b(?:sav(?:e|es|ed|ing)|stor(?:e|es|ed|ing)|kept|export(?:ed|ing)?|download(?:ed|ing)?|filed?)|" +
    "(?:will|is|was|does|has) (?:this|that|it)\\b.{0,30}\\b(?:saved|stored|kept|filed|exported))\\b",
  "i",
);
/** The thing goes to Memory, which is not the Library. */
const TO_MEMORY =
  /\b(?:save|store|keep|put|add|commit)\b.{0,40}\b(?:in|to|into) (?:(?:my|your|our|the|long[- ]term) ){0,2}memory\b(?! (?:card|stick|lane|book))/i;

/** A picture, a track, a model, a video, a chart or a diagram, asked for in this clause. */
function makesMedia(clause: string): boolean {
  return isImageRequest(clause) || isMusicRequest(clause) || is3dRequest(clause) || isVideoRequest(clause) ||
    isDiagramRequest(clause) || isChartRequest(clause);
}

/**
 * A request to actually MAKE audio — not to talk about it.
 *
 * Strict on purpose: the verb and the audio noun have to be in the same clause, so
 * "what tempo should a pad be?" asks a question while "make me a pad at 60 BPM"
 * asks for a file. The model cannot be trusted to notice the difference often
 * enough: it answered "the player is attached below" twice with nothing generated.
 */
export function isMusicRequest(message: string): boolean {
  const m = String(message || "");
  // The noun list is deliberately wide: "just make me a lullaby about ducks"
  // matched nothing, so the music pre-pass never ran and the model answered
  // "I can't save audio files directly here" — a denial of a capability we sell.
  const NOUN = "(song|track|music|jingle|score|beat|soundtrack|instrumental|pad|loop|soundscape|melody|lullaby|tune|ballad|hymn|anthem|serenade|ditty|sting|underscore|theme|ambient|drone|remix|rap|chorus|riff)";
  if (new RegExp(`\\b(make|create|generate|produce|compose|write|build|give me|sing)\\b[^.\\n]{0,60}\\b${NOUN}\\b`, "i").test(m)) return true;
  // "let's start now the lyrics should be about a sad little duck" — the request was
  // in the previous turn; this one only says "begin". A start verb plus a music noun
  // in the same sentence is the same instruction in fewer words.
  if (new RegExp(`\\b(let'?s (start|begin|do it|go)|start now|go ahead|do it now|make it now)\\b[^.\\n]{0,80}\\b${NOUN}\\b`, "i").test(m)) return true;
  // "I want a song about my dog", "I need some background music for the shop".
  // Talk has no Music button any more, so wanting the thing is asking for it. Only
  // the plainly musical nouns, and only a few plain words between — "I need a theme
  // for my site" is not a song, and "I want to learn music" is not an order.
  const PLAIN = "(song|songs|music|jingle|soundtrack|instrumental|melody|lullaby|tune|ballad|anthem|beat)";
  const FILLER = "((a|an|some|the|me|my|our|new|short|little|quick|original|custom|catchy|happy|sad|fun|calm|upbeat|relaxing|background|theme|birthday|wedding|holiday|christmas)\\s+){0,3}";
  const NOT_AN_ORDER = "(?!\\s+(recommendations?|suggestions?|ideas?|names?|titles?|lyrics|list|playlists?|lessons?|teachers?|licen[cs]es?|licensing|rights))";
  const WANT = new RegExp(`\\b(want|need|would like|[’']d like|can i (get|have)|could i (get|have)|play me|let me hear)\\s+${FILLER}${PLAIN}\\b${NOT_AN_ORDER}`, "i");
  return orders(m).some((s) => WANT.test(s));
}

/** A question about a thing is not an order for it. "Can you make…" is an order. */
const QUESTION = /^\s*(how|what|why|where|when|which|who|whose|is|are|was|were|does|do|did|should)\b/i;

/** The sentences of a message that could be orders: questions are dropped. */
function orders(message: string): string[] {
  return String(message || "")
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((s) => s.trim() && !QUESTION.test(s));
}

/**
 * A request to MAKE a 3D model — not to talk about 3D.
 *
 * Same discipline as music and pictures: a verb of making and "3D" in the same
 * sentence. "make me a 3D model of a duck" asks for a file; "how do I make a 3D
 * model in Blender?" and "write a post about 3D printing" do not. Talk has no 3D
 * button any more, so this is the only way in: a miss here means the person asked
 * and nothing was made.
 */
export function is3dRequest(message: string): boolean {
  const D3 = "(3-?d|three[- ]d(imensional)?)";
  // 3D as a subject or a device, not an object to make. Taken out before the
  // request is read, so "make a document about 3D printing" is not a model and
  // "make a 3D model of a 3D printer" still is.
  // "Make the button look 3D" and "a 3D pie chart" are about how something looks.
  const TOPIC = new RegExp(
    `\\b${D3}\\s+(print(er|ers|ing)|glasses|movies?|films?|cinema|games?|gaming|software|apps?|programs?|modell?ing|animation|artists?|designers?|courses?|class(es)?|lessons?|tutorials?|scann(er|ers|ing)|tv|effects?|graphics)\\b` +
      `|\\b${D3}\\s+(\\w+\\s+)?(charts?|graphs?|diagrams?|plots?)\\b` +
      `|\\b(look|looks|feel|feels|seem|seems|appear|appears|more|less)\\s+${D3}\\b`,
    "gi",
  );
  const MAKE = new RegExp(`\\b(make|create|generate|produce|build|design|sculpt|render|give me|get me)\\b.{0,60}\\b${D3}\\b`, "i");
  const WANT = new RegExp(`\\b(want|need|would like|[’']d like|can i (get|have)|could i (get|have))\\s+((a|an|some|the|my|our|this|that)\\s+)?${D3}\\b`, "i");
  // "3D model of a red sports car": the noun phrase alone is the order.
  const NOUN_ONLY = new RegExp(`^\\s*((a|an)\\s+)?${D3}\\s+(model|object|asset|mesh|version|figure|figurine|sculpture|statue|character)\\b`, "i");
  const D3_ALL = new RegExp(`\\b${D3}\\b`, "gi");
  return orders(message)
    .map((s) => s.replace(TOPIC, " "))
    .some((s) =>
      [MAKE, WANT, NOUN_ONLY].some((re) => {
        // Every match in the sentence, not just the first: a refusal of one 3D
        // model must not hide an order for another in the same sentence.
        for (const m of s.matchAll(new RegExp(re.source, `${re.flags.replace("g", "")}g`))) {
          // The order is only an order where the 3D word it matched is not being
          // refused. "I don't want a 3D model" matched WANT on "want … 3D" and
          // started a paid Meshy job on a refusal — the person said no and the
          // credits went anyway. The 3D word inside this match is the trigger.
          const from = m.index ?? 0;
          const to = from + m[0].length;
          for (const d of s.matchAll(D3_ALL)) {
            if ((d.index ?? -1) >= from && (d.index ?? -1) < to && !refused(s, d.index ?? 0)) return true;
          }
        }
        return false;
      }),
    );
}

/** Negation words that turn a "3D" in their clause into a refusal. */
const NEGATE =
  /\b(no|not|never|none|don[’']?t|doesn[’']?t|didn[’']?t|do not|does not|did not|won[’']?t|wouldn[’']?t|shouldn[’']?t|can[’']?t|cannot|isn[’']?t|aren[’']?t|wasn[’']?t|weren[’']?t|without|instead of|rather than|skip|forget)\b/i;
/** "Don't forget to make a 3D model" is an order, not a refusal. */
const NOT_A_REFUSAL = /\b(don[’']?t forget|do not forget|not only|no problem|no worries)\b/i;
/** Where a clause starts: a negation before one of these does not reach past it. */
const CLAUSE_BREAK = /[,;:—–]|\bbut\b/gi;

/**
 * Is the word at `at` inside a refusal? Only the clause that holds it counts, so
 * "I don't want a picture, I want a 3D model" stays an order and "I don't want
 * a 3D model, just a picture" does not.
 */
function refused(sentence: string, at: number): boolean {
  const prefix = sentence.slice(0, at);
  let cut = -1;
  CLAUSE_BREAK.lastIndex = 0;
  for (let b = CLAUSE_BREAK.exec(prefix); b; b = CLAUSE_BREAK.exec(prefix)) cut = b.index;
  const clause = cut >= 0 ? prefix.slice(cut + 1) : prefix;
  return NEGATE.test(clause) && !NOT_A_REFUSAL.test(clause);
}

/** A deliverable request in the owner's own words (not only "file" phrasing). */
export function isDraftRequest(message: string): boolean {
  if (isFileRequest(message)) return true;
  // "stop asking, just do it" is a request to execute, not a question to answer.
  if (isExecuteCommand(message)) return true;
  const m = String(message || "");
  // Only an instruction addressed to BeeZilla starts a new written deliverable.
  // Questions about how, third-person reports and refusals stay ordinary answers.
  // CR-52: an infographic is a written deliverable, not a conversational answer.
  // Without this the draft gate stayed shut for "make me an infographic" and the
  // typed-spec tool was never offered.
  // C-04 (room 15576, door a): the written-message nouns — "reminder" and
  // "notice" — join the list. "Can you make a payment reminder for invoice
  // 1042?" is a document ask: without the noun, the gate stayed shut, the
  // model volunteered the whole reminder in prose, and nothing was persisted.
  // #764 (room 16555): "brief" joins the list for the same reason. A TYPED
  // "Draft the brief now." on the research-brief journey carries no execute
  // flag (the Talk page only sets execute from the Do-it button), and without
  // the noun isDraftRequest stayed false — requestedDraft never armed, the
  // draft gate stayed shut, the reply streamed as prose and no draft, no
  // document ever landed on the work item (live: doc 404 after the answers
  // were saved). Every other journey's noun (letter, proposal, plan, summary)
  // was already here; research-brief shipped after this list was written.
  // "Make it brief" is how long, not a brief.
  // The schedule classifier keeps its own doors (door b in the same ruling):
  // a cadence anywhere makes "make a reminder every Monday" a schedule, not
  // a draft, and asksToManageSchedule decides that, not this list.
  if (/(?:^|[.!?]\s*)(?:please\s+|(?:can|could|would)\s+you\s+|would\s+you\s+please\s+|please\s+could\s+you\s+)?(?:write|draft|compose|create|make|produce)\b(?!\s+(?:it|this|that)\s+(?:more\s+)?brief\b)[^.\n]{0,60}\b(?:letter|email|essay|poem|story|article|proposal|plan|summary|checklist|script|infographic|one-pager|briefs?|reminders?|notices?)\b/i.test(m)) return true;
  // A song is a thing to make, not a question to answer: without this the draft
  // gate stayed shut, the music tool was never offered, and the model filled the
  // silence with "the track is in your Library".
  if (/\b(make|create|generate|produce|compose|write|build)\b[^.\n]{0,40}\b(song|track|music|jingle|score|beat|soundtrack|instrumental)\b/i.test(m)) {
    return true;
  }
  return /\b(write it up|just write|go ahead|draft it|that'?s enough|finalize|whenever you'?re ready)\b/i.test(m);
}

/**
 * An EDIT to the document already on file — as opposed to a question asked
 * while a document happens to be on file.
 *
 * This exists because "is this a draft conversation" and "did this turn touch
 * the deliverable" are different questions. A conversation that produced a
 * draft keeps its draft for every later turn; without a separate signal, every
 * later turn — including "what is a fence quote?" — was materialised as a new
 * version of that document.
 *
 * The bar is two things at once: an edit verb AND a reference to the artifact.
 * Bare "make it shorter" is enough (the artifact is the only "it" in the room);
 * "what does it cost?" is not, because there is no edit verb. It is only ever
 * consulted when a draft already exists, so a false positive can cost one
 * version, never a document in a fresh chat.
 */
export function isRevisionRequest(message: string): boolean {
  const m = String(message || "");
  if (isDraftRequest(m)) return false; // already covered by the request gate
  // A question ABOUT the work ("what should I add to the quote?") is not an
  // edit to it. A polite request ("can you make the intro shorter?") is.
  if (/^\s*(what|why|how|who|when|where|which|is|are|does|do|did|should)\b/i.test(m)) return false;
  const EDIT =
    /\b(make|change|shorten|lengthen|add|remove|delete|cut|trim|replace|rewrite|reword|edit|update|fix|tweak|adjust|expand|tighten|soften|simplify|reorder|split|merge|reformat|swap|drop|keep|turn)\b/i;
  const ARTIFACT =
    /\b(it|this|that|(?:the|a|an|my|our|your)\s+(?:\w+\s+){0,2}(?:draft|document|doc|letter|email|note|quote|proposal|report|memo|version|wording|opening|intro|introduction|body|copy|text|section|paragraph|line|sentence|heading|title|list|closing|sign-?off|price|amount)s?)\b/i;
  return EDIT.test(m) && ARTIFACT.test(m);
}

/**
 * Did THIS turn deliver a document?
 *
 * The draft gate ("may this conversation produce a document?") is deliberately
 * separate from this question. The gate opens on state the conversation already
 * carries — all four decisions captured (possibly inherited from memory that is
 * not this conversation's), or a job that already holds a draft — and it stays
 * open for every later turn. Materialising off the gate is what put a Download
 * card under "Reply with exactly: pong" and grew one Library folder to eleven
 * versions, one per chat message.
 *
 * Every case below is a turn that actually produced the deliverable:
 *   - the render tool ran  → the owner has a file, the card is how he gets it;
 *   - the owner asked for it now ("save it in the file", "write it up", Do it,
 *     "just go", or the last of the questions they chose to answer);
 *   - an edit to the draft on file ("make the second paragraph shorter").
 * Nothing else. A conversational answer is answerable in chat and is not a file.
 * (Work mode, where every turn with the gate open revised the brief, is gone: there
 * is one mode now, see oneMode.ts.)
 */
export function producesDeliverable(input: {
  renderedDocText: string | null;
  requestedDraft: boolean;
  draftGateOpen: boolean;
  hasExistingDraft: boolean;
  message: string;
}): boolean {
  return (
    !!input.renderedDocText ||
    input.requestedDraft ||
    (input.hasExistingDraft && isRevisionRequest(input.message))
  );
}

/**
 * C-04 (room 15576, door a): did the OWNER's own words in this conversation ask
 * for a written reminder, notice, letter or email? This is the conversation's
 * own words, never the reply's shape and never a size guess: the repro
 * "I need to send a payment reminder to Acme about invoice 1042…" volunteered
 * the whole reminder in chat and nothing was persisted, because no single-turn
 * detector matched "need to send". The caller passes ONLY owner messages
 * (this turn and earlier owner turns, never assistant turns) and consults this
 * only on a go turn that is not already requested and not a schedule ask — the
 * schedule classifier keeps its own doors (door b).
 *
 * Narrow on purpose: a making verb near the written thing, or the "need/want/
 * have to send" shape near it. Narration ("the notice arrived"), questions
 * about writing ("how do I write a notice?") and reminders-to-do ("remind me
 * to call about the notice" — a schedule ask the caller already excluded)
 * do not match.
 */
export function conversationAsksForWrittenMessage(ownerText: string): boolean {
  const m = String(ownerText || "");
  if (!m) return false;
  const WRITTEN_MESSAGE = /\b(?:reminders?|notices?|letters?|e?-?mails?)\b/i;
  if (!WRITTEN_MESSAGE.test(m)) return false;
  if (/\b(?:write|draft|compose|make|prepare|produce|put\s+together)\b[^.!?\n]{0,60}\b(?:reminders?|notices?|letters?|e?-?mails?)\b/i.test(m)) return true;
  if (/\b(?:need|want|have)\s+to\s+send\b[^.!?\n]{0,60}\b(?:reminders?|notices?|letters?|e?-?mails?)\b/i.test(m)) return true;
  return false;
}

/**
 * When the file is named explicitly, the harness forces `render_document`
 * rather than hoping the model chooses it. glm-class models treat an optional
 * tool as optional.
 */
export function isExplicitDocumentRequest(message: string): boolean {
  const m = String(message || "");
  return (
    /\b(word document|\.docx|actual document|make the (file|document)|produce the (file|document)|as a (file|document|word)|download(able)? (file|document))\b/i.test(m) ||
    /\b(save|put|write|export)\b[^.\n]{0,40}\b(file|document|doc)\b/i.test(m) ||
    // "as a .docx", "in a PDF" — the format itself is the explicit request.
    /\b(as|in)\s+(an?\s+)?\.?(md|markdown|pdf|docx?|word|csv|xlsx?)\b/i.test(m)
  );
}

/**
 * Is this a request for a DIAGRAM — a flow, a sketch, a map?
 *
 * draw_board is the one maker that draws on the owner's own board, and it is offered
 * only when this is true: a conversational answer must never turn into a diagram the
 * person did not ask for (and an ordinary turn has no tool surface at all — a tool
 * list is what turns streaming off).
 *
 * Two ways in, both disciplined:
 *   - an unambiguous diagram noun anywhere in an order sentence ("flow chart",
 *     "mind map", "wireframe", "user flow" …). These words have no other job.
 *   - a making verb with a sketch-ish object in the SAME sentence ("sketch the
 *     funnel", "map the journey", "draw the process"). "sketch" is the owner's own
 *     verb for this, so it counts as both.
 * Questions are dropped first, so "how do I draw a flow chart in Figma?" stays a
 * question. "->", "→" or "=>" between names is a flow by itself, but only with a
 * making verb ("what does visitors -> paid mean?" is a question, and dropped).
 */
export function isDiagramRequest(message: string): boolean {
  const m = String(message || "");
  if (!m.trim()) return false;
  const STRONG = /\b(diagram|flow ?chart|flow ?diagram|org(?:anis|aniz)ation(?:al)? chart|org chart|mind ?map|site ?map|sitemap|user flow|wireframe|swim ?lane|journey map|process map|value stream)\b/i;
  // A drawing verb takes a loose object ("sketch the process"); a making verb needs a
  // thing that is actually drawn, so "make the process faster" is not a diagram.
  const DRAW = /\b(sketch|draw|map|chart|lay out|plot|visuali[sz]e|diagram)\b/i;
  const DRAWN = /\b(sketch|funnel|journey|pipeline|process|workflow|steps|flow|map|roadmap)\b/i;
  const MAKE = /\b(make|create|build|produce|give me|show me|render)\b/i;
  const MADE = /\b(funnel|journey|pipeline|workflow|flow ?chart|mind ?map|sketch|map)\b/i;
  const ARROW = /(->|→|=>)/;
  return orders(m).some(
    (s) => STRONG.test(s) || (DRAW.test(s) && DRAWN.test(s)) || (MAKE.test(s) && MADE.test(s)) || (ARROW.test(s) && (DRAW.test(s) || MAKE.test(s))),
  );
}

/**
 * Is this a request for a DATA CHART — a pie, a bar, a line — of data the owner has
 * in hand? (CR-46 slice 3, issue #600.)
 *
 * "Make me a pie chart of my sales" is an ORDER to make a deliverable, exactly like
 * "sketch the funnel" is for the diagram detector above. Before this existed, a chart
 * ask only opened the gate (the renderer sat behind the general draft gate), so the
 * model was free to answer with prose and never cut the chart — the ask dodged the
 * tool. This makes the chart ask forceable the same way the diagram ask is: the
 * harness reads the ask, and selectTools' FORCED_RULES pins render_infographic when
 * the rows are in hand.
 *
 * The same discipline as isDiagramRequest, and the same exits:
 *   - questions are dropped first ("how do I make a pie chart in Excel?");
 *   - a DIAGRAM ask is never a chart ask — "flow chart", "org chart" belong to
 *     draw_board, and isDiagramRequest owns those nouns (checked FIRST, before the
 *     word "chart" gets a vote);
 *   - a VIDEO ask is never a chart ask — "chart race" is a recipe, not a chart;
 *   - a 3D ask is never a chart ask (is3dRequest owns it);
 *   - an explicit DOCUMENT ask ("make me a pie chart as a PDF") is the document
 *     renderer's turn: render_document outranks the chart in FORCED_RULES, and the
 *     model can still cut the chart in the second round.
 * The FORCE is narrower than this predicate: selectTools pins the tool only when a
 * PASTED table is in hand (facts.hasTable), because a chart needs rows — a chart ask
 * with no data must ask for data, not invent numbers. An uploaded file is read by
 * read_table first; its rows ground the chart through the tool output, not a forced
 * first call.
 *
 * Pure (no model, no DB) so the harness gate and any test share one answer.
 */
export function isChartRequest(message: string): boolean {
  const m = String(message || "");
  if (!m.trim()) return false;
  // The other makers own their nouns first — order matters, not just precedence.
  if (isDiagramRequest(m) || isExplicitDocumentRequest(m)) return false;
  if (videoAsk(m) !== null) return false;
  if (is3dRequest(m)) return false;
  // A chart NOUN with a kind names the deliverable outright: "pie chart", "bar graph",
  // "line chart", "column chart", "donut chart". "histogram" is the kind and the noun.
  const KIND = /\b(line|bar|columns?|pies?|donuts?|histograms?)\b/i;
  const CHART = /\b(charts?|graphs?|plots?)\b/i;
  // A making verb takes the chart as its object: "make a chart", "show me a chart",
  // "give me a graph of the trend".
  const MAKE = /\b(make|create|build|produce|render|draw|give me|show me)\b/i;
  // The chart as a TRANSITIVE VERB is the owner's own imperative: "chart my sales",
  // "graph the trend", "plot this".
  const CHART_VERB = /\b(charts?|graphs?|plots?)\s+(?:this|that|the|my|your|us|up|of|by|from|for|with|into|per)\b/i;
  return orders(m).some(
    (s) =>
      (KIND.test(s) && CHART.test(s)) ||
      /\bhistograms?\b/i.test(s) ||
      (MAKE.test(s) && CHART.test(s)) ||
      CHART_VERB.test(s),
  );
}

/**
 * Is this a request to MAKE A VIDEO — and which of the five recipes?
 *
 * The kit brief is explicit about why this exists: "Make me an infographic /
 * chalkboard video / explain X on a chalkboard" must ALWAYS start the job; the
 * model must never talk itself out of it. A video costs minutes and a queue slot,
 * so a model that hedges ("I can describe how one would look") burns the person's
 * turn and produces nothing.
 *
 * Same discipline as music and pictures — a verb of making plus a video noun, or
 * a recipe named as the object of the sentence — with two differences:
 *   - a recipe name is enough on its own ("chalkboard video of mitosis"), because
 *     naming the product IS the order; and
 *   - questions are dropped first, so "how do I make a chart race in matplotlib?"
 *     stays a question.
 *
 * This returns the recipe as well as yes/no, because the harness has to start the
 * right one without asking a second question.
 */
export type VideoAskRecipe =
  | "clip"
  | "explain-on-a-chalkboard"
  | "ai-creator-tips-paper-cut"
  | "chart-race-from-your-numbers"
  | "picture-reel"
  | "narrated-explainer";

/**
 * Words that ask for an EXPLANATION rather than for footage of a thing. Without
 * one of these (or a recipe named outright), a video request is a clip: real
 * video of what the person describes (clip.ts).
 *
 * Owner, 2026-12-08: "I said make a video of a squirrel running up a tree, and it
 * just made an infographic explaining squirrels running up trees … I didn't
 * specify that I wanted an infographic." The explainer used to be the default
 * for every plain "make a video"; it is now only what was asked for by name.
 */
const EXPLAIN_ASK =
  /\b(explain\w*|explainer|teach(?:es|ing)?|tutorial|lesson|walk[-\s]?through|how[-\s]to|tips|educational|infographic|narrat\w*|voice[-\s]?over|slideshow|presentation)\b|\babout (?:how|why|what|when|where|which)\b/i;

/** The shape a clip is asked for in ("a vertical video", "for TikTok"). */
const CLIP_TALL =
  /\b(?:vertical|portrait|tall|upright)\s+(?=(?:video|clip|reel|animation)\b)|\b9\s*:\s*16\b|\bfor\s+(?:tik\s?tok|instagram|insta|reels?|youtube\s+shorts|shorts|(?:my\s+)?stor(?:y|ies)|my\s+phone)\b/gi;
const CLIP_SQUARE = /\bsquare\s+(?=(?:video|clip|reel|animation)\b)|\b1\s*:\s*1\b/gi;
const CLIP_WIDE =
  /\b(?:landscape|widescreen|horizontal|wide|cinematic)\s+(?=(?:video|clip|reel|animation)\b)|\b16\s*:\s*9\b|\bfor\s+youtube\b(?!\s+shorts)/gi;
/**
 * Word numbers for spoken lengths ("a three minute piece"). Only the small ones
 * a person says out loud: "a twenty-seven minute track" is digits in practice.
 */
const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12,
};
/** The number someone says, digits or spoken: "3", "1.5", "three". */
const SPOKEN_LENGTH_NUM =
  "(\\d{1,3}(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
/**
 * A length said in any of the ways people actually say it: "3 minutes",
 * "3-minute" (hyphenated — the old music parser missed it and fell back to 20s
 * while the reply still claimed the full length), "three minute",
 * "1.5 min", "30 seconds". The bare "s" form ("10s") is deliberately NOT here:
 * "80s" is a decade far more often than it is 80 seconds — "a song about the
 * 80s", "a 90s hip hop beat" and "80s synthwave" must fall back to the default,
 * not run for 80 seconds (buzzygrok's review of #788). Clips opt into
 * SPOKEN_LENGTH_BARE, where "an 8s clip" is normal and decades are not how
 * lengths are said.
 */
const SPOKEN_LENGTH = new RegExp(`\\b${SPOKEN_LENGTH_NUM}[\\s-]*(minutes?|mins?|seconds?|secs?)\\b`, "i");
/** The clip form: everything above, plus "10s" — a bare unit letter with no space. */
const SPOKEN_LENGTH_BARE = new RegExp(`\\b${SPOKEN_LENGTH_NUM}[\\s-]*(minutes?|mins?|seconds?|secs?|s)\\b`, "i");
/**
 * Seconds the person asked a piece to run for, or undefined when no length was
 * said. `bareS` is for clips ("an 8s clip"); leave it off for music, where the
 * bare form is a decade ("80s synthwave") and must not become 80 seconds.
 */
export function spokenLengthSeconds(text: string, opts: { bareS?: boolean } = {}): number | undefined {
  const m = (opts.bareS ? SPOKEN_LENGTH_BARE : SPOKEN_LENGTH).exec(String(text || ""));
  if (!m) return undefined;
  const raw = m[1]!.toLowerCase();
  const n = /^\d/.test(raw) ? Number(raw) : WORD_NUMBERS[raw];
  if (!n || !Number.isFinite(n)) return undefined;
  return Math.round(n * (m[2]!.toLowerCase().startsWith("m") ? 60 : 1));
}
/**
 * It starts from a picture: "turn this picture into a video", "a video from this photo", "bring
 * it to life". Only words that POINT at a picture count: "my photo booth", "the picture frame"
 * and "my photo album" are things to film, not a picture to start from (DeepSeek's review).
 */
const FROM_PICTURE =
  /\b(?:this|that|these|those)\s+(?:picture|image|photo|drawing|pic|painting|sketch|one)s?\b|\b(?:turn|make|bring)\s+(?:this|that|it|these|my|the)\b[^.?!]{0,40}?\b(?:into\s+(?:an?\s+)?(?:short\s+)?(?:video|clip|animation|movie)|to life)\b|\bfrom\s+(?:it|this|that)\b|\bfrom\s+(?:my|the|this|that)\s+(?:picture|image|photo|drawing|pic|painting|sketch)s?\s*(?:$|[.,!?]|\bof\b|\bwith\b|\bwhere\b|\bthat\b)/i;

/** Ordered: the first hint that matches wins, so specific phrases come first. */
const VIDEO_RECIPE_HINTS: Array<{ recipe: VideoAskRecipe; re: RegExp }> = [
  { recipe: "chart-race-from-your-numbers", re: /\b(chart[-\s]?race|racing (bar )?chart|bar chart race|race chart)\b/i },
  { recipe: "ai-creator-tips-paper-cut", re: /\bpaper[-\s]?cut(out)?s?\b/i },
  { recipe: "picture-reel", re: /\b(picture|photo|image)s? reel\b|\breel of (pictures|photos|images)\b/i },
  { recipe: "narrated-explainer", re: /\b(narrated explainer|explainer video|narrated video|voice[-\s]?over)\b/i },
  // The chalkboard is the flagship. CR-52: a bare "infographic" is now the static
  // artifact (render_infographic) — a one-page spec with fixed frames — not a
  // video. Only words that name the MOVING product start the chalkboard job, so
  // "make me an infographic" draws the page and "make me an animated infographic"
  // still starts the video. Both word orders count: "infographic video" is the
  // same order as "video infographic", and missing it sent the request to the
  // narrated explainer AND reopened the draft gate (requestedDraft =
  // !wantsVideo && isDraftRequest), so the reverse order drew a static page.
  {
    recipe: "explain-on-a-chalkboard",
    re: /\b(chalk[-\s]?board|whiteboard (animation|video)|(animated|animation|motion|video)\s+infographic|infographic\s+(video|animation|animated))\b/i,
  },
];

/** A video noun that is not specific enough to name a recipe. */
const VIDEO_NOUN = /\b(video|clip|reel|animation|explainer)\b/i;

/** Verbs that make a sentence an order rather than a description. */
const VIDEO_MAKE =
  /\b(make|create|generate|produce|build|render|film|shoot|give me|i want|i need|i'?d like|would like|can you (make|do|create)|can i (get|have)|(turn|bring) (this|that|it|these|my|the)( [\w'-]+){0,2} (into|to life))\b/i;
/**
 * "video of a fox in the snow, please" is an order: the noun names what to make, and "please"
 * asks for it. Without "please" it is a description ("A video of the crash went viral").
 */
const VIDEO_LEAD_ORDER = /^\s*(?:please[,\s]+)?(?:an?\s+)?(?:short\s+|quick\s+)?(?:video|clip)\s+(?:of|showing)\s+\S/i;

/**
 * Recipe + topic, or null. The topic is what the person wants explained, with the
 * request scaffolding stripped, so the kit is not asked to render "make me an
 * infographic about".
 */
export interface VideoAskResult {
  recipe: VideoAskRecipe;
  /** For an explainer: what it explains. For a clip: what the video shows. */
  topic: string;
  needsTable: boolean;
  /** A clip's shape, when the person named one. */
  aspect?: "16:9" | "9:16" | "1:1";
  /** A clip's length in seconds, when the person named one. */
  seconds?: number;
  /** A clip that starts from a picture ("turn this picture into a video"). */
  fromPicture?: boolean;
}

export function videoAsk(message: string): VideoAskResult | null {
  const m = String(message || "").trim();
  if (!m) return null;

  const hint = VIDEO_RECIPE_HINTS.find((h) => h.re.test(m));
  const hasVideoNoun = VIDEO_NOUN.test(m);
  const hasMake = VIDEO_MAKE.test(m);

  // A question about the craft ("how do I make a chart race?", "what is an
  // infographic?") is not an order. A sentence that OPENS with a question word is a
  // question even when it contains "make" — "how do I make a chart race in
  // matplotlib?" is someone learning, not ordering. Checked first so the answer
  // stays a conversation.
  if (/^\s*(how|what|why|where|when|which|who|whose|is|are|was|were|does|do|did|should)\b/i.test(m)) return null;

  // A 3D model that happens to be OF a chalkboard is a 3D model. "make a 3D model
  // of a chalkboard" must not start a video render.
  if (is3dRequest(m)) return null;

  // Naming a recipe is an order on its own when the message is short: someone
  // typing "chalkboard video: photosynthesis" has already said everything.
  const recipeNamed = Boolean(hint) && (hasMake || m.length <= 120);
  if (!recipeNamed && !(hasVideoNoun && hasMake) && !(VIDEO_LEAD_ORDER.test(m) && /\bplease\b/i.test(m))) return null;

  // "make a video of X" with no recipe named is a video OF X: real footage (a
  // clip). Only words that ask for an explanation ("explain", "how to", "about
  // how …", "narrated") make it the narrated explainer. The explainer was the
  // default until 2026-12-08, and that was the owner's squirrel infographic.
  if (!hint && !EXPLAIN_ASK.test(m)) return clipAsk(m);
  const recipe: VideoAskRecipe = hint ? hint.recipe : "narrated-explainer";
  // The chart race is the one recipe a sentence cannot supply: POST /jobs wants a
  // table and a source alongside the question. The harness must ask for the
  // numbers instead of starting a job that the kit will refuse in a second.
  return { recipe, topic: videoTopicFrom(m, hint?.re), needsTable: recipe === "chart-race-from-your-numbers" };
}

/** A clip: what it shows, in what shape, how long, and whether a picture starts it. */
function clipAsk(m: string): VideoAskResult {
  const aspect = new RegExp(CLIP_TALL.source, "i").test(m)
    ? "9:16"
    : new RegExp(CLIP_SQUARE.source, "i").test(m)
      ? "1:1"
      : new RegExp(CLIP_WIDE.source, "i").test(m)
        ? "16:9"
        : undefined;
  // Clips say the bare form ("an 8s clip"); the decade trap lives in music, not
  // here, so the clip lane opts into it.
  const spoken = spokenLengthSeconds(m, { bareS: true });
  // A clip ask can name minutes ("a 1-minute video") — keep the number as asked so
  // the pre-pass can compare it against the model's real cap and say when it was cut.
  const seconds = spoken ? Math.max(1, Math.min(300, spoken)) : undefined;
  const fromPicture = FROM_PICTURE.test(m);
  return { recipe: "clip", topic: clipSceneFrom(m), needsTable: false, aspect, seconds, fromPicture };
}

/**
 * What a clip shows, in the person's own words: "make me a 10 second vertical
 * video of a squirrel running up a tree" → "a squirrel running up a tree". The
 * shape and length words are taken out first (they are settings, not the scene),
 * then the same scaffolding the explainer topic loses.
 */
export function clipSceneFrom(message: string): string {
  let t = String(message || "").trim();
  t = t.replace(CLIP_TALL, " ").replace(CLIP_SQUARE, " ").replace(CLIP_WIDE, " ");
  // Strip the length forms the clip lane parses (SPOKEN_LENGTH_BARE): what was
  // read as a setting must not leak into the scene.
  t = t.replace(new RegExp(SPOKEN_LENGTH_BARE.source, "gi"), " ");
  // "turn this picture into a video (of it waving)": the picture is the start, not the scene.
  t = t.replace(/\b(?:turn|make|bring)\s+(?:this|that|it|these|my|the)\s+(?:(?:picture|image|photo|drawing|pic|painting|sketch|one)\s+)?(?:into|to life(?:\s+(?:as|in))?)\s+(?:a|an)?\s*/gi, " ");
  // "from this photo", "of this picture" (pointing at it) — never "of my photo booth".
  t = t.replace(/\b(?:from|using)\s+(?:this|that|my|the|these)\s+(?:picture|image|photo|drawing|pic|painting|sketch)s?\b(?!\s+(?:booth|frame|album|shoot|studio|session|library|book))/gi, " ");
  t = t.replace(/\b(?:of|with)\s+(?:this|that|these)\s+(?:picture|image|photo|drawing|pic|painting|sketch)s?\b(?!\s+(?:booth|frame|album|shoot|studio|session|library|book))/gi, " ");
  // "… — make it a video", "… as a clip, please": the request at the END goes too.
  t = t.replace(/(?:[\s,;:–—-]+)(?:(?:please\s+)?(?:make|turn|do|render)\s+(?:it|this|that)\s+(?:into\s+)?(?:a|an)?|as\s+(?:a|an))\s*(?:short\s+)?(?:video|clip)s?\s*(?:please)?[\s.!?]*$/i, " ");
  t = t.replace(/[\s,]+please[\s.!?]*$/i, " ").replace(/\s+/g, " ").trim();
  // "make (me) a (funny) video of …": the request's own words go; a word that says
  // how it should feel ("funny", "slow-motion") stays with the scene.
  const lead = CLIP_LEAD.exec(t);
  let scene = "";
  if (lead && lead[0].trim()) {
    const rest = t.slice(lead[0].length).trim();
    const feel = String(lead[1] || "").trim().split(/\s+/).filter((w) => w && !PLAIN_WORDS.test(w)).join(" ");
    scene = rest ? (feel ? `${rest}, ${feel}` : rest) : "";
  } else {
    scene = videoTopicCore(t);
  }
  scene = scene.replace(/^(?:showing|that shows|which shows|where|in which|featuring|with|of|about)\s+/i, "");
  scene = scene.replace(/^[\s:,–—-]+/, "").replace(/[\s.!?,]+$/, "").trim();
  // Nothing but scaffolding left ("turn this into a video"): no words of its own.
  if (!scene || /^(?:it|this|that|one|a|an|the|video|clip|me|please)$/i.test(scene)) return "";
  // What it is FOR is not what it shows ("a video for my mom's birthday"), and words that still
  // hold the request ("I need to film a video for my class") say nothing about a scene: BeeZilla
  // asks what it should show rather than paying for a guess (DeepSeek's review).
  if (/^(?:for|to|from)\b/i.test(scene) || /\b(?:videos?|clips?|reels?|movies?|films?)\b/i.test(scene)) return "";
  return scene.slice(0, 600);
}

/** The start of a request for a clip, up to and including the video noun and its joining word. */
const CLIP_LEAD =
  /^(?:(?:hey|ok|okay|so)[,\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:(?:i\s+(?:want|need|would like)|i'?d\s+like|let'?s)\s+(?:you\s+to\s+)?)?(?:(?:make|create|generate|produce|build|render|give|film|shoot|do|get)\s+)?(?:me\s+|us\s+)?(?:(?:a|an|the|one|some|another)\s+)?((?:[a-z'-]+\s+){0,3}?)(?:video|clip|reel|animation|movie|film)s?\b\s*(?:of|showing|that shows|which shows|where|in which|featuring|with|about|on)?\s*[:,–—-]?\s*/i;
/** Words before "video" that say nothing about how it should look. */
const PLAIN_WORDS = /^(?:short|quick|little|small|brief|new|nice|cool|good|great|real|actual|simple|tiny|fun|ai)$/i;

export function isVideoRequest(message: string): boolean {
  return videoAsk(message) !== null;
}

/** The request scaffolding, longest first, so "make me an" goes before "make". */
const VIDEO_SCAFFOLD = [
  /^(please\s+)/i,
  /^(can|could)\s+you\s+(please\s+)?/i,
  /^(i\s+(want|need|would like)|i'?d\s+like)\s+(you\s+to\s+)?/i,
  /^(make|create|generate|produce|build|render|give)\s+(me\s+)?/i,
  /^(a|an|the|some|one)\s+/i,
  /^(short\s+|quick\s+|little\s+)?/i,
  /^(explain|explaining|teach me|show me)\s+/i,
];

/**
 * The topic, not the request. "Make me an infographic about the water cycle"
 * becomes "the water cycle"; "explain photosynthesis on a chalkboard" becomes
 * "photosynthesis". The recipe phrase is removed first, so "on a chalkboard"
 * cannot be mistaken for the "about/on" separator.
 */
export function videoTopicFrom(message: string, recipeRe?: RegExp): string {
  return videoTopicCore(message, recipeRe) || String(message || "").trim().slice(0, 300);
}

/** The topic with nothing to fall back on: "" when only the request's own words were there. */
function videoTopicCore(message: string, recipeRe?: RegExp): string {
  let t = String(message || "").trim();
  // The recipe phrase WITH its preposition goes first: "on a chalkboard", "as an
  // infographic", "in paper-cut style". Removing the noun alone leaves the
  // preposition behind, and "explain photosynthesis on a chalkboard" came out as
  // the topic "a".
  const RECIPE_WORDS =
    "chalk[\\s-]?board|paper[\\s-]?cut|chart[\\s-]?race|picture reel|narrated explainer|infographic|whiteboard animation";
  t = t.replace(
    new RegExp(`\\b(as|in|on|into|using)\\s+(a|an|the)?\\s*(${RECIPE_WORDS})\\b(\\s+(style|format|video|clip|reel|template))?`, "gi"),
    " ",
  );
  if (recipeRe) t = t.replace(new RegExp(recipeRe.source, "gi"), " ");
  // Any leftover generic product noun ("chalkboard video: mitosis" leaves "video:").
  t = t.replace(/\b(video|clip|reel|animation|explainer)\b/gi, " ");
  // Strip leading scaffolding repeatedly: "make me an …" is three layers deep.
  for (let i = 0; i < 6; i += 1) {
    const before = t;
    for (const re of VIDEO_SCAFFOLD) t = t.replace(re, "");
    t = t.trim();
    if (t === before) break;
  }
  // A leading "tips" survives "paper-cut tips": the product, not the topic.
  t = t.replace(/^\s*tips?\b\s*/i, "");
  t = t.replace(/^[\s:–—-]+/, "");
  // "about X" / "on X" / "of X" / "covering X" at the START is the separator. Only
  // at the start: "the history of jazz" is a topic, not "jazz".
  const lead = /^(about|on|of|covering|that explains|explaining)\b\s+(.+)$/i.exec(t);
  if (lead && lead[2]) t = lead[2];
  t = t.replace(/^[\s:–—-]+/, "").replace(/[\s.!?]+$/, "").trim();
  return t.slice(0, 300);
}

/**
 * A video named as the SOURCE of something else, not as the deliverable (CR-75,
 * room 16665 #6): "make an image first of the helicopter as seen in the video on
 * second three" says its video words inside "in/of/from the video", so the turn
 * is an image ask about a video, never an order for a new clip — the words
 * "make ... video" alone must not start one (that ask cost assets 8567/8568).
 */
export function videoSourceReference(message: string): boolean {
  return /\b(?:in|of|from|inside|at|within)\s+(?:the|this|that|my|our|a)\s+(?:video|clip|footage|film|movie|reel)\b/i.test(String(message || ""));
}

/**
 * Is this a request to DRAW something?
 *
 * Same discipline as music: a verb of making plus an image noun in the same clause.
 * "how do I draw a circle in CSS" asks a question; "draw me a duck in a pond" asks
 * for a file. The harness performs the render — the model cannot be relied on to
 * choose a tool, which is how the music lane produced four turns of promises.
 *
 * A scene described as a follow-up is the same request continued. Measured:
 * "can you make me a picture…" then "a Spanish tile, a white house, terracotta
 * roof" matched nothing here, so the harness never drew and the model only
 * promised one. The second message has no make-verb by design — people describe
 * after they have asked. So a short descriptive follow-up in a conversation that
 * already asked for a picture counts as the ask.
 */
export function isImageRequest(
  message: string,
  opts?: { history?: Array<{ role?: string; content?: unknown }> },
): boolean {
  const m = String(message || "");
  const NOUN = "(image|picture|illustration|drawing|logo|poster|artwork|art|thumbnail|icon|banner|mockup|render|scene)";
  if (new RegExp(`\\b(draw|paint|sketch|illustrate|render|generate|make|create|design)\\b[^.\\n]{0,40}\\b${NOUN}\\b`, "i").test(m)) return true;
  // "draw me a duck" — the noun is the subject, not the object of "of".
  if (/\b(draw|paint|sketch|illustrate)\s+(me\s+)?(a|an|the|some)\b[^.\n]{0,60}/i.test(m)) return true;

  // Follow-up scene description inside an image conversation.
  const recent = (opts?.history ?? [])
    .slice(-4)
    .map((h) => String(h?.content ?? ""))
    .join("\n");
  if (!recent || !/\b(image|picture|pictures|draw|drawing|illustrat\w*|sketch\w*|render\w*|artwork|visual)\b/i.test(recent)) return false;
  const trimmed = m.trim();
  if (!trimmed || trimmed.length > 300) return false;
  // A song, a 3D model or a video asked for right after a picture is that thing, not
  // another picture ("make me a short happy song" drew a house, 2026-11-18). Naming a
  // picture outright ("a song with a cover picture") is caught by the rule above.
  if (isMusicRequest(trimmed) || is3dRequest(trimmed)) return false;
  if (/\?\s*$/.test(trimmed)) return false; // a question is a question
  if (/^\s*(what|why|how|who|when|where|which|could|would|should|do|does|did|is|are|can)\b/i.test(trimmed)) return false;
  // Something to draw: a determiner plus at least three words of description.
  const words = trimmed.split(/\s+/).filter(Boolean);
  return words.length >= 3 && /\b(a|an|the|with|of|in|on)\b/i.test(trimmed);
}
