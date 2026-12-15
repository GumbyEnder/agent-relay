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

// Ignore quoted examples. An apostrophe inside a word (don't) is not a quote boundary.
function libraryIntentText(message: string): string {
  return String(message || "")
    .replace(/"[^"]*"|“[^”]*”|«[^»]*»/g, "…")
    .replace(/(^|[\s(:,])['‘](?:[^'’]|['’](?=\p{L}))*['’](?!\p{L})/gu, "$1…")
    .replace(/’/g, "'").replace(/[^\S\n]+/g, " ");
}

// A standalone recall question supplies no new decision. Keep this narrower
// than excludesLibraryWork: an explicit answer ("who my accountant is Ty?")
// or a separate request can still contain a real decision.
export function isDecisionRecallOnly(message: string): boolean {
  const text = message.trim().replace(/[^\S\n]+/g, " ")
    .replace(/[?.!]+$/, "").trimEnd()
    .replace(/,? (?:please|pls|again)$/i, "");
  const question = /^(?:please )?(?:(?:do|can|could) you )?remember (?:what|who|which) (.+)$/i.exec(text)?.[1];
  if (!question || /[,;:.!?=\n—–]|\b(?:and|but|then)\b/i.test(question)) return false;
  // Indirect ("what my dog's name is") or inverted ("what time is my meeting").
  return /^(?:my|our) [\p{L}'’ -]+ is$/iu.test(question) ||
    /^(?:[\p{L}-]+ )?is (?:my|our) [\p{L}-]+$/iu.test(question);
}

// A fact can be followed by an independent request for writing (#753).
// Require a new, directed clause, not a verb inside the fact or an execute
// cue like "I told you". A reminder here is written copy, never a schedule.
function hasCompanionDraft(text: string): boolean {
  if (!/^(?:please )?remember\b/i.test(text.trimStart()) || /[?:]/.test(text)) return false;
  if (/\b(?:(?:no|without a) (?:file|draft|document)|chat only|only in chat)\b/i.test(text)) return false;
  return text.split(/[,;.!]\s*|\n+|\s+(?:and|then)\s+(?=go ahead\b|finali[sz]e\b)/i).slice(1).some(clause => {
    const directed = /^(?:and |then )?(?:also )?(?:draft|write|compose) me\b/i.test(clause) ||
      /^(?:go ahead and |whenever you're ready |please )(?:draft|write|compose)\b/i.test(clause) ||
      /^(?:please\s+)?finali[sz]e\s+(?:the\s+|a\s+|an\s+|my\s+|this\s+|that\s+)?(?:cards?|letters?|emails?|notices?|invoices?|proposals?|documents?|drafts?|reports?)\b/i.test(clause);
    return directed && /\b(?:cards?|letters?|emails?|reminders?|notices?|invoices?|proposals?|summaries|summary|checklists?)\b/i.test(clause.slice(0, 90));
  });
}

/**
 * Do not turn a private-to-chat direction or a recall question into a
 * Library draft, even in Work with an existing job. Decides only Library
 * intent: this is not a change to chat history or decision storage.
 */
export function excludesLibraryWork(message: string, hasExistingDraft = false): boolean {
  // Consider a separate, affirmative file request
  // independently of a direction about memory ("don't remember it, but
  // save it as a file"). An explicit veto on file work still wins.
  const text = libraryIntentText(message);
  let companionDraft = hasCompanionDraft(text);
  const rememberLead = /^(?:please\s+)?remember\b/i.test(text.trimStart());
  // Bare cues on a remember turn don't name work. An explicit follow-up cue
  // can still continue a draft already on file for this conversation.
  const continuesExisting = rememberLead && hasExistingDraft &&
    /[,;.!]\s*(?:please\s+)?(?:write it up|draft it|finalize)\s*[.!]?$/i.test(text);
  const boundary = /[?;\n]+|\.(?=\s|$)|\s+but\s+|(?:[,—–]\s*|\s+and\s+)(?=(?:please\s+)?(?:write|make|create|produce|put|add|draft|save|store|export|keep|remember|do not|don't|never)\b)/i;
  let conversationOnly = false;
  let separateDocument = false;
  for (const part of text.split(boundary)) {
    const s = part.trim();
    if (!s) continue;
    const memoryTarget = /\b(?:to|in|into)\s+(?:(?:my|your|our|long[- ]term|permanent)\s+){0,2}memory\b/i.test(s);
    const vetoSave =
      /\b(?:do not|don'?t|never|must not|should not|shouldn't|not to|no need to|please not|can you not|could you not)\s+(?:ever\s+)?(?:save|store|persist|export|keep(?=\s+(?:this|that|it|a copy)\b))\b/i.test(s) ||
      /\b(?:do not|don't)\s+want\s+(?:you to save|(?:this|that|it)\s+(?:to be\s+)?saved)\b/i.test(s) ||
      /\b(?:without|avoid|mind not)\s+(?:saving|storing|keeping|exporting)\b/i.test(s);
    const vetoFile =
      /^(?:please[ ,]+)?no\s+(?:new\s+)?(?:file|document|draft|library copy)\b(?=\s*(?:please|needed|[,.!]|$))/i.test(s) ||
      /\b(?:do not|don'?t|never)\s+(?:create|make|write|update|overwrite|change|add|put|turn)\b[^.;]{0,48}\b(?:file|document|draft|library|pdf|docx?)\b/i.test(s);
    if (vetoFile || (vetoSave && !memoryTarget)) return true;

    const chatScope =
      /\b(?:only|just)\s+(?:(?:for|in|during)\s+)?this\s+(?:chat|conversation|thread|session)\b/i.test(s) ||
      /\b(?:for|in|during)\s+this\s+(?:chat|conversation|thread|session)\s+only\b/i.test(s) ||
      /\b(?:remember|save|keep|store)\b[^:]{0,80}\b(?:for|in|during)\s+this\s+(?:chat|conversation|thread|session)\s*(?::|[!.]?$)/i.test(s) ||
      /\b(?:save|store|keep)\s+(?:this|it|that)\s+(?:for|in|during)\s+this\s+(?:chat|conversation|thread|session)(?!['\w])/i.test(s);
    const recall =
      /^(?:(?:please|can you|could you|tell me)\s+)*(?:what|which|list|when|where|why|how)\b.{0,90}\b(?:remember|recall|saved?|stored?|keep in memory)\b/i.test(s) ||
      /^(?:please\s+)?(?:do you (?:remember|recall)|(?:can|could|would) you (?:please )?recall|(?:did|have) you (?:save|store|keep|saved|stored|kept)|remember (?:what|which|when)|(?:will|would|does|is|was|has) (?:this|that|it)\b.{0,30}\b(?:saved?|stored?|kept))\b/i.test(s);
    if (vetoSave || memoryTarget || chatScope || recall || /\b(?:don't|do not|never)\s+remember\b/i.test(s)) {
      companionDraft = false;
      conversationOnly = true;
    } else if (isExplicitDocumentRequest(s) ||
        (isFileRequest(s) && /\b(?:file|library|document|report|copy|doc|docx|pdf|csv|xlsx|md|markdown|sheet|spreadsheet)\b/i.test(s)) ||
        ((!rememberLead || continuesExisting) && /\b(?:write it up|draft it|finalize)\b/i.test(s))) {
      separateDocument = true;
    } else if (/^(?:(?:please|can you|could you)\s+)*(?:remember|recall)\b/i.test(s)) {
      conversationOnly = true;
    }
  }
  return conversationOnly && !separateDocument && !companionDraft;
}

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
 * product: the scripted question and the plan-then-confirm step both outranked
 * the owner's own instruction, so a complete brief still produced "got a budget
 * in mind?" and "does this plan look right?". Its own signal rather than more
 * regex in isDraftRequest, because it must ALSO suppress the plan-first step.
 */
export function isExecuteCommand(message: string): boolean {
  const m = String(message || "");
  return (
    /\b(no more (questions|confirmations?)|stop asking|quit asking|don'?t ask (me )?(any ?more|again)|no (further )?questions)\b/i.test(m) ||
    /\b(just do it|just do the work|do the work|get on with it|start (now|working|generating|building)|begin (now|working)|go ahead and (do|start|build|make))\b/i.test(m) ||
    /\b(i (already )?(told|gave|answered)|already (answered|provided|gave|done the planning)|as i (said|mentioned))\b/i.test(m) ||
    /\b(skip the (questions|interview|plan)|enough (questions|planning)|stop (planning|confirming))\b/i.test(m)
  );
}

/**
 * "Draw me a duck" is a request for a file, not a conversation about drawing.
 * The canvas is not the only way in — the same sentence typed into chat must
 * produce a picture, because the alternative is a model that says "I can't draw".
 */
export function isImageRequest(message: string): boolean {
  const m = String(message || "");
  const NOUN = "(image|picture|illustration|drawing|logo|poster|artwork|art|thumbnail|icon|banner|mockup|render|scene)";
  if (new RegExp(`\\b(draw|paint|sketch|illustrate|render|generate|make|create|design)\\b[^.\\n]{0,40}\\b${NOUN}\\b`, "i").test(m)) return true;
  // "draw me a duck" — the noun is the subject, not the object of "of".
  return /\b(draw|paint|sketch|illustrate)\s+(me\s+)?(a|an|the|some)\b[^.\n]{0,60}/i.test(m);
}

/** A deliverable request in the owner's own words (not only "file" phrasing). */
export function isDraftRequest(message: string): boolean {
  if (isFileRequest(message)) return true;
  // A typed brief request should open the draft gate without a separate
  // “make a file” instruction. Match a named artifact, not “make it brief”
  // or a quoted example. The caller still applies the explicit file veto.
  if (/^\s*(?:please\s+|(?:can|could|would)\s+you\s+(?:please\s+)?)?(?:draft|write|compose|create|produce|prepare|make)\s+(?:(?:(?:a|an|the|this|my|our)\s+(?:(?:short|one-page|research|project|policy|design)\s+){0,2})|(?:research|project|policy|design)\s+)briefs?(?=\s*(?:[.!?,;:]|$)|\s+(?:now|please|on|about|for|from|using|with|based)\b)/i.test(libraryIntentText(message))) return true;
  if (/^\s*(?:please\s+)?remember\b/i.test(message) && hasCompanionDraft(libraryIntentText(message))) return true;
  // "stop asking, just do it" is a request to execute, not a question to answer.
  if (isExecuteCommand(message)) return true;
  return /\b(write it up|just write|go ahead|draft it|that'?s enough|finalize|whenever you'?re ready)\b/i.test(
    String(message || ""),
  );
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
 *   - the owner asked for it now ("save it in the file", "write it up");
 *   - Work mode with the gate open → the brief IS the product, each turn revises;
 *   - an edit to the draft on file ("make the second paragraph shorter").
 * Nothing else. A conversational answer is answerable in chat and is not a file.
 */
export function producesDeliverable(input: {
  renderedDocText: string | null;
  requestedDraft: boolean;
  mode: "chat" | "work";
  draftGateOpen: boolean;
  hasExistingDraft: boolean;
  message: string;
}): boolean {
  return (
    !!input.renderedDocText ||
    input.requestedDraft ||
    (input.mode === "work" && input.draftGateOpen) ||
    (input.hasExistingDraft && isRevisionRequest(input.message))
  );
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
 * A request to actually MAKE audio — not to talk about it.
 *
 * The noun list is deliberately wide: "just make me a lullaby about ducks"
 * matched nothing, so no pre-pass ran and the model answered "I can't produce
 * audio directly" — a denial of a capability this product sells. The desktop build
 * carried that bug on its own branch for days while the web build was fixed,
 * because the fix lived only on main.
 */
export function isMusicRequest(message: string): boolean {
  const m = String(message || "");
  return /\b(make|create|generate|produce|compose|write|build|give me|sing)\b[^.\n]{0,60}\b(song|track|music|jingle|score|beat|soundtrack|instrumental|pad|loop|soundscape|melody|lullaby|tune|ballad|hymn|anthem|serenade|ditty|sting|underscore|theme|ambient|drone|remix|rap|chorus|riff)\b/i.test(m);
}
