/**
 * Asking first: what BeeZilla may do on its own, what it has to ask about, and what was said.
 * (Being built. The shapes below are settled: docs/beezilla/HIVE.md.)
 */
import type { Sql } from "@/lib/db";
import { said, type PersonRoute } from "./door";

export type CategoryId =
  | "look" | "security_check" | "look_web" | "ask_hive" | "take_free" | "offer" | "do_work" | "spend_honey" | "swap"
  | "share_board" | "send_file" | "personal";
export type Rule = "ask" | "auto" | "never";
export type AskStatus = "waiting" | "approved" | "declined" | "expired" | "done" | "failed";

/** One question, as the person sees it. */
export interface Ask {
  id: string;
  category: CategoryId;
  /** The kind of thing, in words: "Pay Honey Drops". */
  kind: string;
  risk: number;
  riskWord: string;
  title: string;
  why: string;
  /** Every word that would leave, exactly. */
  leaves: Array<{ label: string; text: string }>;
  honey: number;
  yes: string;
  no: string;
  /** A plain Yes also covers the next ones like it. */
  remembers: boolean;
  status: AskStatus;
  by: "you" | "rule" | null;
  outcome: string;
  createdAt: string;
  decidedAt: string | null;
}
export interface NewAsk {
  category: CategoryId;
  title: string;
  why: string;
  /** Which handler runs on a yes (whenApproved). */
  does: string;
  data?: Record<string, unknown>;
  leaves?: Array<{ label: string; text: string }>;
  honey?: number;
  risk?: number;
  yes?: string;
  no?: string;
  /** The same question is never waiting twice. */
  dedupe?: string;
}
export type Handler = (sql: Sql, userId: string, data: Record<string, unknown>, ask: Ask) => Promise<string>;

/** Ask, or find that a standing answer already covers it. A yes (now or later) runs the `does` handler once. */
export async function askFirst(_sql: Sql, _userId: string, _ask: NewAsk): Promise<{ state: "approved" | "waiting" | "refused"; id: string }> {
  throw new Error("approvals: not built yet");
}
/** Say what a yes does. Registered once, at load. The string it returns is shown as what came of it. */
export function whenApproved(_does: string, _run: Handler): void { /* being built */ }
export function whenDeclined(_does: string, _run: (sql: Sql, userId: string, data: Record<string, unknown>, ask: Ask) => Promise<void>): void { /* being built */ }
/** One question of this person's, whatever became of it. */
export async function askById(_sql: Sql, _userId: string, _id: string): Promise<Ask | null> { return null; }
/** Answer it as the person: the page's buttons, and BeeZilla in a conversation when they say it there. */
export async function answerAsk(_sql: Sql, _userId: string, _id: string, _answer: "yes" | "once" | "always" | "no" | "never" | "later"): Promise<{ ok: true; ask: Ask } | { ok: false; code: string; error: string }> {
  return { ok: false, code: "not_built", error: "Not built yet." };
}
/** What waits for an answer, oldest first. */
export async function waitingAsks(_sql: Sql, _userId: string): Promise<Ask[]> { return []; }

export const approvalsRoute: PersonRoute = async () => said(501, "not_built", "Not built yet.");
