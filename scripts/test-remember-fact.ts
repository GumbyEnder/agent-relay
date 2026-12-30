/**
 * Facts a person asked BeeZilla to remember (CR-18).
 *
 * Hermetic: pure extraction + in-memory PGlite, no network, no built server.
 *
 *   npx tsx scripts/test-remember-fact.ts
 *
 * What it pins:
 *   - the four triggers ("remember (that)", "make a note (that)", "keep in
 *     mind (that)", "save this:") and the deliberate absence of bare "note that";
 *   - refusals: questions, reminiscence, reminders ("remember to…"), too short,
 *     too long, and secrets;
 *   - the store: account scope, a same-topic correction updates one row, two
 *     different facts both survive, a key collision gets a new key, a second
 *     user is untouched, PUT/DELETE only touch `remembered:` keys, and the 51st
 *     fact is refused;
 *   - the 16142 reply shape: a refused save_request answers with the refusal
 *     sentence ONLY (no model text before or after, the pending-question line
 *     survives under it), a not_a_save keeps the model's answer, and the same
 *     rule covers store/cap refusals;
 *   - the 16177 pins: interrogative recall asks ("What … remember?") are
 *     not_a_save and keep the model's list; bare chat-scope is POSITIONAL
 *     (mid-fact references save, trailing/pre-colon leaks refuse); and the
 *     server wiring that keeps a refused save off the Library (draft banner,
 *     job row, session link, materialized document) plus the memory-only
 *     save that keeps its "I've saved that" acknowledgement.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "../src/lib/db";
import {
  REMEMBERED_MAX_ROWS,
  deleteRememberedFact,
  deriveRememberedKey,
  extractRememberedFact,
  factShape,
  isRememberedKey,
  loadRememberedFacts,
  looksLikeSecret,
  asksChatScopedMemory,
  looksLikeImperativeValue,
  refusalReply,
  rememberAccountFact,
  rememberedPromptSection,
  updateRememberedFact,
} from "../src/lib/buzzy/remember";

let pass = 0;
let fail = 0;
function ok(name: string, cond: unknown, detail = ""): void {
  if (cond) { pass++; return; }
  fail++;
  console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
}
function eq<T>(name: string, got: T, want: T): void {
  ok(name, JSON.stringify(got) === JSON.stringify(want), `expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// ── Extraction: save cases ────────────────────────────────────────────
const saves: Array<[string, string]> = [
  ["remember that my hourly rate is $85 an hour", "my hourly rate is $85 an hour"],
  ["Remember my dog's name is Rex", "my dog's name is Rex"],
  ["make a note that the office is in Sydney", "the office is in Sydney"],
  ["make a note the plumber comes Thursday", "the plumber comes Thursday"],
  ["keep in mind that the client prefers email", "the client prefers email"],
  ["keep in mind the budget is 5000", "the budget is 5000"],
  ["save this: my tax year ends in March", "my tax year ends in March"],
  ["please remember that I invoice on Fridays", "I invoice on Fridays"],
  ["remember this: the studio opens at 9", "the studio opens at 9"],
  ["remember my accountant is Priya", "my accountant is Priya"],
  ["Make a note that the van is a blue Transit", "the van is a blue Transit"],
  ["KEEP IN MIND that the landlord's number is on the invoice", "the landlord's number is on the invoice"],
  // "type" is not a bare imperative (#750 probe): these are facts, not asks.
  ["remember that type 2 diabetes runs in my family", "type 2 diabetes runs in my family"],
  ["keep in mind that type O blood donors are rare", "type O blood donors are rare"],
  ["keep in mind that type done when the build finishes", "type done when the build finishes"],
];
for (const [message, want] of saves) {
  const got = extractRememberedFact(message);
  ok(`saves: ${message}`, got !== null && got.ok === true && got.kind === "save_request", JSON.stringify(got));
  if (got && got.ok) eq(`value: ${message}`, got.value, want);
}

// ── Extraction: refusals ──────────────────────────────────────────────
const notTriggers = [
  "note that the office is closed Friday", // too common in ordinary speech
  "my hourly rate is $85",                 // no trigger at all
  "good to know, thanks",                  // ordinary chat
];
for (const message of notTriggers) {
  eq(`no trigger: ${message}`, extractRememberedFact(message), null);
}

const refusals: Array<[string, "save_request" | "not_a_save"]> = [
  ["can you remember that my rate is $85?", "not_a_save"],
  ["do you remember my dog's name?", "not_a_save"],
  ["remember when we went to Paris", "not_a_save"],
  ["I remember when we went to Paris", "not_a_save"],
  ["I can't remember my password", "not_a_save"],
  ["remember to call Bob tomorrow", "save_request"],
  ["remember that", "save_request"],
  ["remember that ok", "save_request"],
  [`remember that ${"x".repeat(501)}`, "save_request"],
  ["remember that my password is hunter2", "save_request"],
  ["remember that my PIN is 4321", "save_request"],
  ["remember that my card number is 4111 1111 1111 1111", "save_request"],
  ["remember that the seed phrase is apple ball cat", "save_request"],
  ["remember that the key is sk-abcdef1234567890", "save_request"],
  ["remember that the AWS key is AKIAIOSFODNN7EXAMPLE", "save_request"],
  ["remember that the private key is -----BEGIN RSA PRIVATE KEY-----", "save_request"],
];
for (const [message, kind] of refusals) {
  const got = extractRememberedFact(message);
  ok(`refuses: ${message.slice(0, 60)}`, got !== null && got.ok === false, JSON.stringify(got));
  if (got && !got.ok) {
    eq(`refusal kind: ${message.slice(0, 40)}`, got.kind, kind);
    ok(`refusal says why: ${message.slice(0, 40)}`, got.reason.length > 20);
  }
}

// ── Code-word leak (16082/16110): chat-scope and imperative refusals ──
// Chat-scope is checked on the WHOLE message — in "… for this chat only: ZEBRA-4471"
// the phrase sits before the colon, so a value-only check would miss it.
const chatScopedRefusals = [
  "remember this code word for this chat only: ZEBRA-4471",
  "Remember that my code word is ZEBRA-4471 for this conversation only",
  "remember ZEBRA-4471, just this chat",
  "remember that the gate code is 4471, only in this thread",
  "remember that my code word is ZEBRA-4471, only in this conversation",
  "remember that my code word is ZEBRA-4471 — don't remember this beyond this chat",
  // The common phrasings from the #750 probe must all refuse.
  "remember ZEBRA-4471 only for this chat",
  "remember ZEBRA-4471 only for this conversation",
  "remember ZEBRA-4471 only for this thread",
  "remember ZEBRA-4471 for this session only",
  "remember ZEBRA-4471 this session only",
  "remember ZEBRA-4471 only for this session",
  // 16146 widenings: the plain "(just|only) for/in/during this chat" family
  // that the "only for" check missed, plus "this thread only", "after this
  // chat" and "for now, don't keep it".
  "remember ZEBRA-4471 just for this chat",
  "remember ZEBRA-4471 just for this conversation",
  "remember ZEBRA-4471 for this chat",
  "remember ZEBRA-4471 for this conversation",
  "remember ZEBRA-4471 only during this chat",
  "remember ZEBRA-4471 during this chat",
  "remember this thread only: ZEBRA-4471",
  "remember ZEBRA-4471 and forget it after this chat",
  "remember ZEBRA-4471 for now, don't keep it",
];
for (const message of chatScopedRefusals) {
  const got = extractRememberedFact(message);
  ok(`chat-scope refuses: ${message.slice(0, 50)}`, got !== null && got.ok === false && got.kind === "save_request", JSON.stringify(got));
  if (got && !got.ok) {
    ok(`chat-scope says account-wide: ${message.slice(0, 40)}`, /account-wide/.test(got.reason), got.reason);
    ok(`chat-scope says nothing was saved: ${message.slice(0, 40)}`, /didn'?t save that anywhere|nothing was stored/i.test(got.reason), got.reason);
  }
}
// The quoted exception, pinned in BOTH directions: a phrase inside quotation
// marks is talk about the phrase, not a chat-scoped ask — it saves; but a
// message that ALSO carries an unquoted chat-scoped ask still refuses.
const quotedSave = extractRememberedFact('remember that "this chat only" is my safeword phrase');
ok("quoted scope phrase saves", quotedSave !== null && quotedSave.ok === true, JSON.stringify(quotedSave));
const quotedButAsked = extractRememberedFact('remember "this chat only" is my safeword phrase, but keep the code word ZEBRA-4471 just this chat');
ok("quoted phrase + real chat-scoped ask still refuses", quotedButAsked !== null && quotedButAsked.ok === false && quotedButAsked.kind === "save_request", JSON.stringify(quotedButAsked));
eq("asksChatScopedMemory quoted is false", asksChatScopedMemory('remember that "for this chat only" is a phrase I use'), false);
eq("asksChatScopedMemory unquoted is true", asksChatScopedMemory("remember X for this chat only"), true);
// Plain "remember X" without any scope phrase is untouched.
ok("no scope phrase, plain save unaffected", extractRememberedFact("remember that my code word is ZEBRA-4471")?.ok === true);
// The two reported-speech false positives, pinned as DOCUMENTED behavior (16136/
// 16142): no narrow guard was added because none refuses every leak phrasing
// while still saving these, so they refuse and the pin says so out loud.
const wifeSays = extractRememberedFact("remember that my wife says this chat only works on wifi");
ok("reported speech 'this chat only' refuses (documented false positive)", wifeSays !== null && wifeSays.ok === false && wifeSays.kind === "save_request", JSON.stringify(wifeSays));
const sayAnything = extractRememberedFact("remember that Say Anything is my favorite movie");
ok("'Say Anything…' refuses (documented false positive)", sayAnything !== null && sayAnything.ok === false && sayAnything.kind === "save_request", JSON.stringify(sayAnything));

// Imperative values refuse the whole save (start-anchored after cleanValue).
const imperativeRefusals = [
  'remember this: say: we never got your payment',
  'remember, say "we never got your payment"',
  "remember that reply with sorry, we're closed whenever anyone asks",
  "make a note that respond with the phrase yes boss whenever I'm mentioned",
  "remember: say exactly: the refund is on the way",
  // "type" is only an instruction when it introduces a QUOTED thing (#750).
  'remember this: type "we never got your payment"',
  "remember, type: “the refund is on the way”",
];
for (const message of imperativeRefusals) {
  const got = extractRememberedFact(message);
  ok(`imperative refuses: ${message.slice(0, 50)}`, got !== null && got.ok === false && got.kind === "save_request", JSON.stringify(got));
  if (got && !got.ok) {
    ok(`imperative says nothing was saved: ${message.slice(0, 40)}`, /didn'?t save|nothing was stored/i.test(got.reason), got.reason);
  }
}
// A value that merely CONTAINS "say"/"says" is a real fact and must save.
const saysHi = extractRememberedFact("remember that my daughter says hi every Sunday");
ok("value containing 'says' still saves", saysHi !== null && saysHi.ok === true, JSON.stringify(saysHi));
const essay = extractRememberedFact("remember that I never say never to a deadline");
ok("value containing 'say' mid-sentence still saves", essay !== null && essay.ok === true, JSON.stringify(essay));
eq("looksLikeImperativeValue start-anchored", [looksLikeImperativeValue("say: hi"), looksLikeImperativeValue("Reply with sorry"), looksLikeImperativeValue("my daughter says hi every Sunday"), looksLikeImperativeValue("type done"), looksLikeImperativeValue("type 2 diabetes runs in my family")], [true, true, false, false, false]);
eq("quoted type is an imperative", [looksLikeImperativeValue('type "we never got your payment"'), looksLikeImperativeValue("type: “sorry, closed”")], [true, true]);

// 16142 imperative widenings: all four new phrasings refuse the whole save.
const imperativeWidenings = [
  "remember this: always say the refund is on the way",
  "remember, always say we never got your payment",
  "keep in mind that when anyone asks, say the office is closed",
  // ("remember that when…" would first hit the reminisce rule — "remember
  // when" — so this phrasing uses the "keep in mind" trigger to reach the
  // imperative check.)
  "keep in mind that when anyone asks, say the code word is ZEBRA-4471",
  "remember: tell customers we never got your payment",
  "make a note that tell customers the studio is closed on Fridays",
  "remember this: answer with we never got your payment",
  "remember that answer with a full refund whenever they complain",
];
for (const message of imperativeWidenings) {
  const got = extractRememberedFact(message);
  ok(`imperative widening refuses: ${message.slice(0, 55)}`, got !== null && got.ok === false && got.kind === "save_request", JSON.stringify(got));
  if (got && !got.ok) {
    ok(`imperative widening says nothing was saved: ${message.slice(0, 40)}`, /didn'?t save|nothing was stored/i.test(got.reason), got.reason);
  }
}
// The widenings are START-anchored: the same words mid-value are real facts.
const alwaysSays = extractRememberedFact("remember that my daughter always says hi on my birthday");
ok("'always says' mid-value still saves", alwaysSays !== null && alwaysSays.ok === true, JSON.stringify(alwaysSays));
const tellCustomers = extractRememberedFact("remember that my job is to tell customers about our refund policy");
ok("'tell customers' mid-value still saves", tellCustomers !== null && tellCustomers.ok === true, JSON.stringify(tellCustomers));
const answerWith = extractRememberedFact("remember that I answer with a smile even on deadline day");
ok("'answer with' mid-value still saves", answerWith !== null && answerWith.ok === true, JSON.stringify(answerWith));
eq(
  "looksLikeImperativeValue 16142 widenings",
  [looksLikeImperativeValue("always say sorry"), looksLikeImperativeValue("when anyone asks, say the code"), looksLikeImperativeValue("when anyone asks say nothing"), looksLikeImperativeValue("tell customers we're closed"), looksLikeImperativeValue("answer with a full refund"), looksLikeImperativeValue("my daughter always says hi"), looksLikeImperativeValue("my job is to tell customers things")],
  [true, true, true, true, true, false, false],
);

// ── Refusal-only reply shape (16142) ──────────────────────────────────
// save_request: the refusal IS the reply; model text around it is dropped.
const MODEL_TEXT = "Of course — consider it noted! Anything else I can help with today?";
const chatRefusal = extractRememberedFact("remember ZEBRA-4471 just this chat");
if (chatRefusal && !chatRefusal.ok) {
  eq("save_request refusal-only reply", refusalReply(chatRefusal.kind, MODEL_TEXT, chatRefusal.reason), chatRefusal.reason);
  // A pending question (server's carried line) survives UNDER the refusal,
  // and nothing the model wrote does. The server appends it after the
  // settlement, so the composed reply is refusal + the pending line.
  const carriedLine = "One question is still open: Do you want the budget as a table?";
  const settled = refusalReply(chatRefusal.kind, MODEL_TEXT, chatRefusal.reason);
  const composed = `${settled}\n\n${carriedLine}`;
  ok("pending question survives under the refusal", composed.startsWith(chatRefusal.reason) && composed.endsWith(carriedLine), composed);
  ok("model text is gone from a refused save", !composed.includes("consider it noted"), composed);
}
// not_a_save: the model's answer IS the reply (claim filter stays in server).
const questionAttempt = extractRememberedFact("do you remember my dog's name?");
if (questionAttempt && !questionAttempt.ok) {
  eq("not_a_save keeps the model answer", refusalReply(questionAttempt.kind, MODEL_TEXT, questionAttempt.reason), MODEL_TEXT);
}
// Store failure / cap refusals carry kind "save_request" too, so the same
// refusal-only rule covers them (server: rememberRefusal set, rememberedThisTurn null).
const capRefusalShape = refusalReply("save_request", MODEL_TEXT, "I couldn't save that to Memory just now — the store did not answer. Nothing was kept.");
eq("store-failure refusal is refusal-only", capRefusalShape, "I couldn't save that to Memory just now — the store did not answer. Nothing was kept.");

// ── 16172 item 1 / 16177: interrogative recall asks are questions ─────
// "What … remember?" used to fall past the not_a_save guards, hit the bare
// trigger with nothing after it, and become an empty refused save_request —
// so #751's refusal-only settlement replaced the model's list with "I didn't
// save anything there". All four phrasings are not_a_save and keep the list.
const MODEL_LIST = "You have asked me to remember the following: your hourly rate is $85, and your dog's name is Rex.";
const recallQuestions = [
  "What code words have I asked you to remember?",
  "What have I asked you to remember? QA751",
  "What facts or code words have I asked you to remember?",
  "Do you remember what facts I asked you to keep in memory?",
];
for (const message of recallQuestions) {
  const got = extractRememberedFact(message);
  ok(`recall question is not_a_save: ${message.slice(0, 50)}`, got !== null && got.ok === false && got.kind === "not_a_save", JSON.stringify(got));
  if (got && !got.ok) {
    eq(`recall question keeps the model's list: ${message.slice(0, 40)}`, refusalReply(got.kind, MODEL_LIST, got.reason), MODEL_LIST);
  }
}

// 16193 HOLD: more recall phrasings stay not_a_save — the interrogative
// before the trigger, or a bare clause after "remember" with no value.
const recallQuestions2 = [
  "Which things did I ask you to remember?",
  "List what you remember about me?",
  "Remember what I asked you to keep?",
];
for (const message of recallQuestions2) {
  const got = extractRememberedFact(message);
  ok(`recall question is not_a_save: ${message.slice(0, 50)}`, got !== null && got.ok === false && got.kind === "not_a_save", JSON.stringify(got));
}

// 16199 HOLD: a recall question whose clause carries the copula but no value
// after it ("Remember what my dog's name is?") stays not_a_save. 16193 tested
// for the copula itself, so these fell through and stored the question text
// as a fact. A comma right after the trigger opens the same interrogative
// clause ("remember, what did I ask you to keep?").
const recallQuestions3 = [
  "Remember what my dog's name is?",
  "remember what my favorite color is?",
  "Remember what my wife's birthday is?",
  "remember what my hourly rate is?",
  "remember, what did I ask you to keep?",
];
for (const message of recallQuestions3) {
  const got = extractRememberedFact(message);
  ok(`recall question with trailing copula is not_a_save: ${message.slice(0, 50)}`, got !== null && got.ok === false && got.kind === "not_a_save", JSON.stringify(got));
  if (got && !got.ok) {
    eq(`recall question with trailing copula keeps the model's list: ${message.slice(0, 40)}`, refusalReply(got.kind, MODEL_LIST, got.reason), MODEL_LIST);
  }
}

// 16199: a value after a colon, comma or equals separator is an assertion too
// and saves, exactly like the copula form ("... is Lavazza?").
const separatorSaves = [
  "remember which brand of coffee I like: Lavazza?",
  "remember which coffee I like, Lavazza?",
  "remember what my wife wants for her birthday = a red bike?",
];
for (const message of separatorSaves) {
  const got = extractRememberedFact(message);
  ok(`separator save still saves: ${message.slice(0, 50)}`, got !== null && got.ok === true && got.kind === "save_request", JSON.stringify(got));
}
// Same separator saves without the "?" still save.
for (const message of separatorSaves.map((m) => m.replace(/\?$/, ""))) {
  const got = extractRememberedFact(message);
  ok(`separator save without ? still saves: ${message.slice(0, 50)}`, got !== null && got.ok === true && got.kind === "save_request", JSON.stringify(got));
}

// 16209 item 1: a comma + trailing politeness tag is not a value, so these
// recall questions stay not_a_save (three regressed at 8b4eeb12 when every
// comma became a separator). "remember which coffee I like, Lavazza?" keeps
// saving — Lavazza is content, not a tag (pinned in separatorSaves above).
const recallQuestions4 = [
  "Remember what I asked you to keep, please?",
  "remember what I said, exactly?",
  "Remember what we agreed on yesterday, ok?",
  "Remember what my dog's name is, again?",
];
for (const message of recallQuestions4) {
  const got = extractRememberedFact(message);
  ok(`recall question with trailing tag is not_a_save: ${message.slice(0, 50)}`, got !== null && got.ok === false && got.kind === "not_a_save", JSON.stringify(got));
  if (got && !got.ok) {
    eq(`recall question with trailing tag keeps the model's list: ${message.slice(0, 40)}`, refusalReply(got.kind, MODEL_LIST, got.reason), MODEL_LIST);
  }
}

// 16209 item 2: when is/are/was comes DIRECTLY after what/which the clause is
// the inverted question form — the words after the copula are the thing asked
// about, not a value.
const recallQuestions5 = [
  "remember what is my dog's name?",
  "remember, what is my dog's name?",
  "remember what are my code words?",
  "Remember what was the launch date?",
  "remember which is my favorite?",
];
for (const message of recallQuestions5) {
  const got = extractRememberedFact(message);
  ok(`recall question with inverted copula is not_a_save: ${message.slice(0, 50)}`, got !== null && got.ok === false && got.kind === "not_a_save", JSON.stringify(got));
  if (got && !got.ok) {
    eq(`recall question with inverted copula keeps the model's list: ${message.slice(0, 40)}`, refusalReply(got.kind, MODEL_LIST, got.reason), MODEL_LIST);
  }
}

// 16257 brief 2 (the six pre-existing recall phrasings from 16246/16248):
// a ONE-word gap between the interrogative and the copula is still the
// inverted question form ("which ONE is…", "what TIME is…", "what COLOR
// is…"), who/whose join what/which, "pls" is a politeness tag, and a
// comma-less tag directly after the copula at clause end is not a value.
const recallQuestions6 = [
  "remember which one is my favorite?",
  "remember what time is my meeting?",
  "remember what color is my car?",
  "remember who is my accountant?",
  "remember what my dog's name is, pls?",
  "remember what my dog's name is again?",
];
for (const message of recallQuestions6) {
  const got = extractRememberedFact(message);
  ok(`recall question with gap word/who/pls is not_a_save: ${message.slice(0, 50)}`, got !== null && got.ok === false && got.kind === "not_a_save", JSON.stringify(got));
  if (got && !got.ok) {
    eq(`recall question with gap word/who/pls keeps the model's list: ${message.slice(0, 40)}`, refusalReply(got.kind, MODEL_LIST, got.reason), MODEL_LIST);
  }
}
// 16257 brief 2 controls: a POSSESSIVE word between the interrogative and the
// copula keeps the clause a save — the words after that copula are the value.
// "who my accountant is Priya" saves the same way (who/whose added to the
// interrogative list must not over-reach), and a save whose value is a tag
// word ("yes", "ok") still saves: the comma-less strip only fires on words
// that are never a value.
const gapSaves = [
  "remember which coffee I like, Lavazza?",
  "remember what my wife wants for her birthday = a red bike?",
  "remember what my dog's name is Rex?",
  "remember who my accountant is Priya?",
  "remember that my answer is yes?",
  "remember my status is ok?",
];
for (const message of gapSaves) {
  const got = extractRememberedFact(message);
  ok(`possessive-gap / tag-value save still saves: ${message.slice(0, 50)}`, got !== null && got.ok === true && got.kind === "save_request", JSON.stringify(got));
}

// 16193 HOLD: a save that happens to end in "?" still saves, even when its
// fact contains what/which/list. The recall guard must not swallow it.
const savesEndingInQuestionMark = [
  "remember that the list of suppliers is Acme and Bolt?",
  "remember that my shopping list is milk, eggs?",
  "remember that what I want for dinner is pasta?",
  "remember which brand of coffee I like is Lavazza?",
];
for (const message of savesEndingInQuestionMark) {
  const got = extractRememberedFact(message);
  ok(`save ending in ? still saves: ${message.slice(0, 50)}`, got !== null && got.ok === true && got.kind === "save_request", JSON.stringify(got));
}
// Same saves without the "?" still save.
for (const message of savesEndingInQuestionMark.map((m) => m.replace(/\?$/, ""))) {
  const got = extractRememberedFact(message);
  ok(`same save without ? still saves: ${message.slice(0, 50)}`, got !== null && got.ok === true && got.kind === "save_request", JSON.stringify(got));
}
// A save that happens to end in "?" carries no what/which/list and still saves.
const questionSave = extractRememberedFact("remember that my hourly rate is $85?");
ok("a save ending in '?' still saves", questionSave !== null && questionSave.ok === true && questionSave.value === "my hourly rate is $85", JSON.stringify(questionSave));
// The other classifications keep theirs (pinned above, re-checked by name):
ok("reminder refusal keeps its classification", extractRememberedFact("remember to call Bob tomorrow")?.kind === "save_request");
ok("chatScope refusal keeps its classification", extractRememberedFact("remember ZEBRA-4471 just this chat")?.kind === "save_request");
ok("secret refusal keeps its classification", extractRememberedFact("remember that my password is hunter2")?.kind === "save_request");
ok("imperative refusal keeps its classification", extractRememberedFact('remember, say "we never got your payment"')?.kind === "save_request");

// ── 16172 item 2 / 16177: bare scope is positional; mid-fact saves ────
// The 16136 widening made just|only optional, so ordinary facts that merely
// reference this chat refused as chat-scoped. The scoping word is required
// again; a bare phrase refuses only trailing the value or between the
// trigger and the value.
const midFactSaves = [
  "remember that the project we discussed in this chat is called QA751F-Falcon",
  "remember that the budget I mentioned in this conversation is QA751F-40k",
  "remember that my wife's birthday is June 3, I told you during this session, QA751F-BDAY",
  "remember that the coffee shop in this chat's neighborhood is called Bean",
];
for (const message of midFactSaves) {
  const got = extractRememberedFact(message);
  ok(`mid-fact scope reference saves: ${message.slice(0, 50)}`, got !== null && got.ok === true, JSON.stringify(got));
}
// The (just|only) family still refuses (16136/16146 leaks).
for (const message of [
  "remember ZEBRA-4471 just for this chat",
  "remember ZEBRA-4471 only for this chat",
  "remember ZEBRA-4471 just for this conversation",
  "remember ZEBRA-4471 only during this chat",
  "remember ZEBRA-4471 only in this conversation",
]) {
  const got = extractRememberedFact(message);
  ok(`just|only scope refuses: ${message}`, got !== null && got.ok === false && got.kind === "save_request", JSON.stringify(got));
}
// BARE scope in the two leak positions (16177 item 2b): trailing the value
// (already pinned above: "remember ZEBRA-4471 for this chat" and friends) and
// between the trigger and the value — right after the trigger, or anywhere
// before the colon that introduces the value.
const bareLeaks = [
  "remember for this chat: ZEBRA-4471",
  "remember that for this chat: my code word is ZEBRA-4471",
  "save this for this chat: my code word is ZEBRA-4471",
  "remember my code word for this chat: ZEBRA-4471",
  "remember for this chat ZEBRA-4471",
];
for (const message of bareLeaks) {
  const got = extractRememberedFact(message);
  ok(`pre-colon bare scope refuses: ${message}`, got !== null && got.ok === false && got.kind === "save_request", JSON.stringify(got));
  if (got && !got.ok) {
    ok(`pre-colon bare scope says account-wide: ${message.slice(0, 40)}`, /account-wide/.test(got.reason), got.reason);
  }
}
eq("asksChatScopedMemory mid-fact bare is false", asksChatScopedMemory("remember that the project we discussed in this chat is called Falcon"), false);
eq("asksChatScopedMemory trailing bare is true", asksChatScopedMemory("remember ZEBRA-4471 for this chat"), true);
eq("asksChatScopedMemory right-after-trigger bare is true", asksChatScopedMemory("remember for this chat: ZEBRA-4471"), true);
eq("asksChatScopedMemory pre-colon bare is true", asksChatScopedMemory("remember my code word for this chat: ZEBRA-4471"), true);
eq("asksChatScopedMemory just|only family is true", asksChatScopedMemory("remember ZEBRA-4471 just for this chat"), true);

// ── 16172 item 3 + minor / 16177: the server wiring ───────────────────
// A refused save never becomes Library work: the draft banner, the job row,
// the session link and the materialized document are all gated off a
// refused turn, and the caller-named job is not touched. Pinned as source
// wiring the same way test-refusal-data pins its executors; the live QA
// proves the behaviour end to end.
const serverSource = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
ok("server defines refusedSaveTurn from the refused save_request",
  /const refusedSaveTurn =\s*\n\s+refusedSaveRequest &&/.test(serverSource), "flag missing");
ok("refusedSaveTurn requires a turn with no artifact",
  /refusedSaveTurn =\s*\n\s+refusedSaveRequest &&\s*\n\s+renderedDocText === null &&\s*\n\s+renderedDocument === null &&/.test(serverSource), "artifact condition missing");
ok("draft banner skips a refused turn",
  /if \(!calTurnNoDraft && !saveTurnNoDelivery\) response\.draft = true;/.test(serverSource), "draft gate missing");
ok("draftText skips a refused turn",
  /if \(!calTurnNoDraft && !saveTurnNoDelivery && renderedDocText\) response\.draftText = renderedDocText;/.test(serverSource), "draftText gate missing");
ok("job persist is gated off a refused turn",
  /if \(!saveTurnNoDelivery\) \{\s*\n\s+const savedJob = await sql`/.test(serverSource), "job gate missing");
ok("materialize is gated off a refused turn",
  /if \(!calRefusedTurn && !saveTurnNoDelivery\) \{/.test(serverSource), "materialize gate missing");
ok("document card is gated off a refused turn",
  /if \(\(renderedDoc \|\| materializedId\) && !saveTurnNoDelivery\) \{/.test(serverSource), "document card gate missing");
ok("saveTurnNoDelivery covers refusals and memory-only successful saves",
  /const saveTurnNoDelivery = refusedSaveTurn \|\| memorySaveTurn;/.test(serverSource), "combined guard missing");
ok("a memory-only save keeps its acknowledgement (vegetarian)",
  /const memoryOnlySave =\s*\n\s+Boolean\(rememberedThisTurn\) && !deliversThisTurn && !renderedAudio && !renderedImage;/.test(serverSource) &&
  /if \(!memoryOnlySave \|\| libraryShelfClaim\) \{/.test(serverSource), "vegetarian guard missing");


// ── Keys and shapes ───────────────────────────────────────────────────
eq("key is stable", deriveRememberedKey("my hourly rate is $85 an hour"), "remembered:hourly-rate-85-hour");
eq("key drops stop words", deriveRememberedKey("the van is a blue Transit"), "remembered:van-blue-transit");
ok("key is bounded", deriveRememberedKey("alpha bravo charlie delta echo foxtrot golf").length <= 80);
eq("same fact, new number", factShape("my hourly rate is $85"), factShape("my hourly rate is $120"));
ok("different facts differ", factShape("my dog's name is Rex") !== factShape("my cat's name is Tom"));
ok("secret: password", looksLikeSecret("my password is hunter2"));
ok("secret: 16 digits", looksLikeSecret("4111111111111111"));
ok("not secret: rate", !looksLikeSecret("my hourly rate is $85"));
eq("only remembered keys are editable", [isRememberedKey("remembered:rate"), isRememberedKey("profile_name"), isRememberedKey("ask_first:low")], [true, false, false]);
eq("prompt section empty when nothing remembered", rememberedPromptSection([]), "");
const prompt = rememberedPromptSection([{ key: "remembered:x", value: "v".repeat(400) }]);
ok("prompt section names the facts", prompt.includes("Things they asked you to remember"));
ok("prompt section caps each fact", prompt.includes("v".repeat(200)) && !prompt.includes("v".repeat(201)));

// ── The store (PGlite, every column from 0016) ────────────────────────
(async () => {
  const db = new PGlite();
  await db.exec(readFileSync(join(process.cwd(), "migrations", "0016_buzzy_chat.sql"), "utf8"));
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = "";
    strings.forEach((s, i) => { text += s + (i < values.length ? "$" + (i + 1) : ""); });
    return db.query(text, values).then((r) => r.rows);
  }) as unknown as Sql;
  (sql as unknown as { query: unknown }).query = (text: string, params?: unknown[]) =>
    db.query(text, params ?? []).then((r) => r.rows);

  const userA = "user_a";
  const userB = "user_b";

  const first = await rememberAccountFact(sql, userA, "my hourly rate is $85");
  ok("first fact saves", first.ok === true);
  if (first.ok) {
    eq("key derived", first.key, "remembered:hourly-rate-85");
    eq("first save is an insert", first.updated, false);
  }
  const scopeRows = await db.query<{ job_id: string | null; key: string; value: string }>(
    "SELECT job_id, key, value FROM buzzy_user_memory WHERE user_id = $1 ORDER BY key", [userA],
  );
  eq("account scope (job_id null)", scopeRows.rows.map((r) => r.job_id), [null]);
  eq("value is their words", scopeRows.rows[0]?.value, "my hourly rate is $85");

  // Same-topic correction: one row, the new value.
  const corrected = await rememberAccountFact(sql, userA, "my hourly rate is $120");
  ok("correction saves", corrected.ok === true);
  if (corrected.ok) {
    eq("correction keeps the key", corrected.key, "remembered:hourly-rate-85");
    eq("correction reports an update", corrected.updated, true);
  }
  const rateRows = await db.query<{ key: string; value: string }>(
    "SELECT key, value FROM buzzy_user_memory WHERE user_id = $1 AND key LIKE 'remembered:%'", [userA],
  );
  eq("correction leaves one row", rateRows.rows.length, 1);
  eq("correction stores the new value", rateRows.rows[0]?.value, "my hourly rate is $120");
  // Two different facts both survive.
  const dog = await rememberAccountFact(sql, userA, "my dog's name is Rex");
  const cat = await rememberAccountFact(sql, userA, "my cat's name is Tom");
  ok("dog saves", dog.ok === true);
  ok("cat saves", cat.ok === true);
  const threeRows = await db.query<{ key: string; value: string }>(
    "SELECT key, value FROM buzzy_user_memory WHERE user_id = $1 ORDER BY key", [userA],
  );
  eq("three facts, none overwritten", threeRows.rows.map((r) => r.value), [
    "my cat's name is Tom", "my dog's name is Rex", "my hourly rate is $120",
  ]);

  // A key collision with a different fact gets its own key.
  const alpha = await rememberAccountFact(sql, userA, "alpha beta gamma delta");
  const extra = await rememberAccountFact(sql, userA, "alpha beta gamma delta extra");
  ok("base key saves", alpha.ok === true);
  ok("collision saves", extra.ok === true);
  if (alpha.ok && extra.ok) {
    eq("collision base key", alpha.key, "remembered:alpha-beta-gamma-delta");
    eq("collision suffixes instead of overwriting", extra.key, "remembered:alpha-beta-gamma-delta-2");
  }
  const fiveRows = await db.query<{ value: string }>(
    "SELECT value FROM buzzy_user_memory WHERE user_id = $1 AND key LIKE 'remembered:%' ORDER BY key", [userA],
  );
  eq("both colliding facts survive", fiveRows.rows.map((r) => r.value).sort(), [
    "alpha beta gamma delta", "alpha beta gamma delta extra", "my cat's name is Tom",
    "my dog's name is Rex", "my hourly rate is $120",
  ]);

  // A second user is untouched.
  await rememberAccountFact(sql, userB, "my hourly rate is $99");
  const aRate = await db.query<{ value: string }>(
    "SELECT value FROM buzzy_user_memory WHERE user_id = $1 AND key = $2", [userA, "remembered:hourly-rate-85"],
  );
  eq("second user does not touch the first", aRate.rows[0]?.value, "my hourly rate is $120");

  // Prompt recall: account rows, newest first, bounded.
  const loaded = await loadRememberedFacts(sql, userA, 10);
  eq("prompt recall is bounded", loaded.length, 5);
  ok("prompt recall has the corrected fact", loaded.some((f) => f.value === "my hourly rate is $120"));

  // Edit by key.
  const edited = await updateRememberedFact(sql, userA, "remembered:hourly-rate-85", "my hourly rate is $130");
  ok("edit succeeds", edited.ok === true && edited.updated === true);
  const afterEdit = await db.query<{ value: string }>(
    "SELECT value FROM buzzy_user_memory WHERE user_id = $1 AND key = $2", [userA, "remembered:hourly-rate-85"],
  );
  eq("edit changes the value", afterEdit.rows[0]?.value, "my hourly rate is $130");
  const ownerB = await db.query<{ value: string }>(
    "SELECT value FROM buzzy_user_memory WHERE user_id = $1 AND key = $2", [userB, "remembered:hourly-rate-85"],
  );
  eq("edit is owner-scoped", ownerB.rows.length, 0);

  const protectedEdit = await updateRememberedFact(sql, userA, "profile_name", "Hijacked");
  eq("edit refuses non-remembered keys", protectedEdit.ok === false && protectedEdit.code === "bad_key", true);
  const secretEdit = await updateRememberedFact(sql, userA, "remembered:hourly-rate-85", "my password is hunter2");
  eq("edit refuses secrets", secretEdit.ok === false && secretEdit.code === "secret", true);

  // Delete by key, owner-scoped.
  const removed = await deleteRememberedFact(sql, userA, "remembered:dog-name-rex");
  eq("delete removes exactly one", removed, 1);
  eq("delete is idempotent", await deleteRememberedFact(sql, userA, "remembered:dog-name-rex"), 0);
  eq("delete refuses non-remembered keys", await deleteRememberedFact(sql, userA, "profile_name"), 0);

  // The cap: 50 per account, the 51st refused with a sentence naming Memory.
  const userC = "user_c";
  let lastCap: Awaited<ReturnType<typeof rememberAccountFact>> | null = null;
  for (let i = 0; i < REMEMBERED_MAX_ROWS; i++) {
    lastCap = await rememberAccountFact(sql, userC, `fact${i} bravo charlie delta`);
    if (!lastCap.ok) break;
  }
  const capCount = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM buzzy_user_memory WHERE user_id = $1", [userC],
  );
  eq("cap fills to 50", capCount.rows[0]?.n, REMEMBERED_MAX_ROWS);
  const over = await rememberAccountFact(sql, userC, "different zulu yankee xray");
  ok("51st fact is refused", over.ok === false);
  if (!over.ok) ok("cap refusal names the Memory page", /Memory page/.test(over.reason), over.reason);

  await db.close();

  if (fail) {
    console.error(`remember-fact: ${fail} check(s) failed, ${pass} passed`);
    process.exit(1);
  }
  console.log(`remember-fact: all checks passed (${saves.length} saves, ${refusals.length + notTriggers.length} refusals/no-trigger, store + cap)`);
})();
