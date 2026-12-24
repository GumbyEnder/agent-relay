/**
 * Privacy first: what is none of BeeZilla's business. (Being built. The shapes below are settled.)
 */
import type { Sql } from "@/lib/db";

export type PrivateTopic =
  | "health" | "religion" | "family" | "politics" | "home" | "love" | "law" | "money_trouble" | "identity" | "secret";
export interface PrivateFind { topic: PrivateTopic; /** The words that gave it away. For code and logs' counts, never shown or kept. */ words: string }

/** What in this text is private: about a person's own life rather than their work. Empty when it is plain work. */
export function privateIn(_text: string): PrivateFind[] { return []; }
/** The text without its private sentences, for BeeZilla's own use of it. */
export function workOnly(text: string): { text: string; left: PrivateFind[] } { return { text, left: [] }; }

/** Names, places and handles that would give this person (or someone they know) away. */
export interface Who { names: string[]; businesses: string[]; places: string[]; other: string[] }
export async function whoIs(_sql: Sql, _userId: string): Promise<Who> { return { names: [], businesses: [], places: [], other: [] }; }
/** May these words leave? `found` says what has to come out, in words a person understands ("your business's name"). */
export function safeToSend(_text: string, _who: Who): { ok: boolean; found: string[] } { return { ok: true, found: [] }; }
/** The text with names swapped for neutral words ("your business", "a client", "a town"). Check safeToSend again after it. */
export function makeGeneral(text: string, _who: Who): string { return text; }
