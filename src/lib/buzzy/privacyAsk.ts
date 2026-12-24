/**
 * Privacy first, the second look: a model is asked whether something is about somebody's private life (issue #874).
 *
 * privacyFirst.ts sorts by words and misses some of what people only hint at. A model understands more. But asking one means
 * sending it the words, so that only happens where a model reads those words anyway: the call that writes the brief
 * (server.ts extractDecisions), the one that names a conversation (sessions.ts), and the advocate, which asks their own AI
 * about words it wrote itself before a stranger could see them (advocate.ts). Nothing new leaves, and nobody waits longer.
 *
 * Like the words, it only decides what BeeZilla does on its own. An answer that can't be read changes nothing for the first two
 * (the words have looked already), and keeps the advocate's words at home.
 */
import { createHash } from "node:crypto";

/** What counts, in the owner's list: what is nobody's business, and what somebody could use to hurt this person. */
export const PRIVATE_LIFE =
  "the health (of body or mind), religion, family life, politics, home (where they live, when it is empty, keys), love life, trouble with the law " +
  "or with papers, money trouble, identity (what they are, and hide or are judged for) or secrets of the person themselves, or of somebody they know";
/** And what doesn't, however private it sounds. */
export const WORK_ABOUT_IT =
  "Work about such subjects is not private: a dentist's invoice, a flyer for a church, a divorce lawyer's price list, a novel's plot, a client's campaign";

/** For the call that writes the brief: one more field in the same answer. */
export const PRIVATE_FIELD =
  `\n\nAlso answer "private": true when the latest message tells anything, even in half a sentence or only hinted at, about ${PRIVATE_LIFE}; ` +
  `also when it stands beside a request about work. ${WORK_ABOUT_IT}. Otherwise false.`;
/** For the call that names a conversation. It is about the whole of it, as the count of private messages in sessions.ts is. */
export const PRIVATE_TALK =
  `private: true when most of what the person said is about ${PRIVATE_LIFE}, also when it is only hinted at; otherwise false. ${WORK_ABOUT_IT}. ` +
  `When something like that comes up in a conversation about work, answer false and leave it out of the title and the summary.\n`;

/** Did the answer say so? Only a clear yes in its own field is one. */
export const saidYes = (raw: string): boolean => /(?<!\\)"private"\s{0,9}:\s{0,9}(?:true\b|"true")/i.test(String(raw ?? ""));

// ── what a model said was private ────────────────────────────────────────

/** Marks of messages a model called private, so the next one that would read them on BeeZilla's behalf doesn't get them. Only in memory, only marks. */
const told = new Set<string>();
const MOST = 5000;
/** Its first letters are enough: some places cut a message short. */
const markOf = (message: string): string => createHash("sha256").update(String(message ?? "").trim().slice(0, 300)).digest("base64").slice(0, 22);
export function rememberPrivate(message: string): void {
  if (told.size >= MOST) told.delete(told.values().next().value!);
  told.add(markOf(message));
}
export const toldPrivate = (message: string): boolean => told.size > 0 && told.has(markOf(message));
