/**
 * Privacy notes: a quiet word at the side of the Idea Board when something may be less private than it looks.
 *
 * Decided 2026-12-23 (issue #874): BeeZilla tells people when something they do is probably bad for their
 * privacy, or when something is less private than they may think. It informs them and never holds them up:
 * what they do is up to them.
 *
 * So a note:
 *   - is worked out from what is true right now (the key, the mode, a link, the words). Nothing is
 *     written down by looking; the one thing kept is that it was on the screen, and "Got it". For something
 *     private that is kept without the conversation: a list of which ones are private would be worse than none;
 *   - never blocks, never delays a turn and never fails anything else: what can't be worked out isn't said;
 *   - comes at most two at a time, the most important first, and once: when it has been on the screen it
 *     stays there until Got it or until the board closes, and doesn't come back;
 *   - never repeats what looked private and never names the subject: somebody may be looking at the screen;
 *   - says "as we read its terms" about what a company does (aiTerms.ts).
 *
 *   GET  /api/buzzy/privacy-notes?session=<id>[&showing=<id>,<id>]   { notes: [{ id, title, body, fix, at, more? }] }
 *        `showing`: the notes on the screen now, which may stay
 *   POST /api/buzzy/privacy-notes/<id>/shown     { session? } → it has been on the screen
 *   POST /api/buzzy/privacy-notes/<id>/gone      { session? } → it stays gone
 *
 * The note about the company behind their own AI is said once: not while they are
 * still setting up the key, but when they have talked with it. PUT /api/buzzy/ai-key only says that it will
 * be there (`noteForKey`).
 */
import type { Sql } from "@/lib/db";
import { isConsumerHost } from "@/lib/product-hosts";
import { plainNote, termsFor } from "./aiTerms";
import { worldSince } from "./boardSharing";
import { providerOf } from "./boardTrace";
import { notFound, reply, wrongMethod, type PersonRoute } from "./door";
import { readMode } from "./openBoards";
import { readPublicPage } from "./pageShare";
import { privateIn } from "./privacyFirst";
import { computerAi } from "./thisComputer";
import { keySummary } from "./userKeys";

export interface PrivacyNote {
  id: string;
  /** What it is about, in a few words. It says no more than what the person did. */
  title: string;
  body: string;
  /** How to make it private. Each line is a paragraph. */
  fix: string;
  /** Since when it is so. */
  at: string;
  /** Where to read it for yourself, or do it. */
  more?: { label: string; href: string };
}

/** Something they wrote looks private: said once, for all their conversations. */
const PRIVATE = "private";
/** Never more than this at once. */
export const MOST_NOTES = 2;
/** The person's own latest messages looked at in one conversation. */
const MESSAGES_READ = 40;

type Env = Record<string, string | undefined>;
const SESSION = /^[A-Za-z0-9_-]{1,80}$/;
const iso = (v: unknown): string => {
  // A Date stays itself: through String() it would lose its milliseconds.
  const d = v instanceof Date ? v : v ? new Date(String(v)) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : "";
};
/** The app on a person's computer, rather than the website. */
const inTheApp = (env: Env) => (env.BZ_RUNTIME ?? "").trim().toLowerCase() === "local";

// ── who answers this person ──────────────────────────────────────────────

export interface Answers {
  host: string;
  /** The company, as a person knows it. */
  company: string;
  /** Their own AI, rather than the one BeeZilla runs on. */
  own: boolean;
  /** On this computer (or the person's own network): what they write goes to no company. */
  here: boolean;
  /** When they connected it. "" when that isn't known. */
  since: string;
}

/** Who answers what this person writes. Null: nobody does, so nothing goes anywhere. (safetyCheck.ts asks it too.) */
export async function whoAnswers(sql: Sql, userId: string, env: Env): Promise<Answers | null> {
  const key = await keySummary(sql, userId);
  // No AI at all: nothing goes anywhere.
  if (!key.saved && !env.BZ_CHAT_KEY?.trim()) return null;
  const url = (key.saved && key.baseUrl) || env.BZ_CHAT_BASE_URL?.trim() || "https://inference-api.nousresearch.com/v1";
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  const { provider, where } = providerOf(url);
  // In the app the BeeZilla account's AI can have an address on this very computer (thisComputer.ts): it is still BeeZilla's.
  const ours = !key.saved && ["account", "expired"].includes(computerAi(env) ?? "") || isConsumerHost(host);
  return {
    host,
    company: ours ? "BeeZilla" : provider,
    // In the app, the key typed in its Settings reaches us as BZ_CHAT_BASE_URL (desktop/main.mjs).
    own: key.saved || (inTheApp(env) && !ours),
    here: !ours && where === "local",
    since: key.updatedAt ?? "",
  };
}

/** Who gets what they write, for the middle of a sentence. */
function gets(a: Answers): string {
  if (a.own) return a.company;
  return a.company === "BeeZilla" ? "BeeZilla's website, and the AI company behind it" : `${a.company}, the company BeeZilla's own AI runs on`;
}

// ── what may be said ─────────────────────────────────────────────────────

interface Found extends PrivacyNote {
  /** About one board or conversation, not the whole account. */
  session?: string;
  /** True already, but its place on the board comes later (after the first conversation). */
  waits?: boolean;
  /** Can happen again: a new link, or Open switched on again. Shown and Got it cover only the time before. */
  again?: boolean;
}

/** Keep it on the person's own computer: the only way no AI company gets it. */
function onThisComputer(env: Env): Pick<PrivacyNote, "fix" | "more"> {
  if (inTheApp(env)) {
    return {
      fix:
        "Use an AI that runs on this computer, such as Ollama. Then what you write is answered here.\n" +
        "In the app's Settings, choose My own key. Under Advanced, type the AI's address: Ollama's is http://localhost:11434/v1",
    };
  }
  return {
    fix: "Use the BeeZilla app on your computer, with an AI that runs there, such as Ollama. Then what you write is answered on your own computer.",
    more: { label: "Get the BeeZilla app", href: "/buzzy/download" },
  };
}

/** What they write goes to the company behind their own key, which may use it (aiTerms.ts). */
async function aboutTheirAi(sql: Sql, userId: string, a: Answers | null): Promise<Found[]> {
  if (!a || !a.own || a.here) return [];
  const terms = termsFor(a.host);
  const says = terms ?? plainNote(a.company);
  // Not before they have talked with it: something they wrote since they connected it.
  const talked = a.since
    ? await sql<{ at: unknown }>`
        SELECT created_at AS at FROM buzzy_chat_messages
        WHERE user_id = ${userId} AND role = 'user' AND created_at >= ${a.since}::timestamptz ORDER BY id LIMIT 1`
    : await sql<{ at: unknown }>`SELECT created_at AS at FROM buzzy_chat_messages WHERE user_id = ${userId} AND role = 'user' ORDER BY id LIMIT 1`;
  return [{
    id: `ai:${a.host}`,
    title: `You plugged in ${terms?.name ?? a.company}`,
    body: says.believe,
    fix: says.makePrivate,
    at: a.since || iso(talked[0]?.at),
    ...(terms ? { more: { label: terms.source.link, href: terms.source.url } } : {}),
    waits: !talked.length,
  }];
}

/** Lockdown stops at an AI that isn't on this computer. */
async function lockdownStops(a: Answers | null, mode: { mode: string; at: string }, env: Env): Promise<Found[]> {
  if (!a || a.here || mode.mode !== "lockdown") return [];
  // On the website a person's things are in their account there, so "out of the cloud" is true only in the app.
  const keeps = inTheApp(env) ? "Lockdown keeps your things out of the cloud and the Hive." : "Lockdown keeps your things off the Hive.";
  return [{
    id: "outside-ai",
    title: "Your AI is outside Lockdown",
    body: `${keeps} What you write${a.own ? " to your AI" : ""} still goes to ${gets(a)}.`,
    ...onThisComputer(env),
    at: mode.at,
  }];
}

function everyoneSees(mode: { sharing: boolean; openSince: string }): Found[] {
  if (!mode.sharing) return [];
  return [{
    id: "open",
    title: "You're in Open",
    body: "Everyone signed in to BeeZilla can see everything on your boards, and build on it.",
    fix: "Choose Advocate or Lockdown under Privacy, and sharing stops at once.\nA copy that somebody already made stays with them.",
    at: mode.openSince,
    again: true,
  }];
}

/** This one board is shared with everyone. (In Open they all are, and that note says it.) */
async function sharedWithWorld(sql: Sql, userId: string, session: string, env: Env): Promise<Found[]> {
  const at = session ? await worldSince(sql, userId, session, env) : "";
  if (!at) return [];
  return [{
    id: "world",
    title: "Shared with the world",
    body: "Everyone signed in to BeeZilla can see this board, and what you add to it later. Your name is not shown.",
    fix: "Press Share on the board. Under With the world, press Stop sharing.\nA copy that somebody already made stays with them.",
    at,
    session,
    again: true,
  }];
}

/** This board, or the page in front of it, is shared by link. */
async function sharedByLink(sql: Sql, userId: string, session: string): Promise<Found[]> {
  if (!session) return [];
  const rows = await sql<{ token: string; created_at: unknown }>`
    SELECT token, created_at FROM buzzy_page_shares
    WHERE user_id = ${userId} AND board_id = ${session} AND revoked_at IS NULL LIMIT 1`;
  if (!rows[0]) return [];
  // Asked the way a stranger's browser asks, so this can never say a link is open when it isn't (the mode can close it).
  const page = await readPublicPage(sql, rows[0].token);
  if (page.status !== 200) return [];
  return [{
    id: "link",
    title: "Shared by link",
    body: "Anyone with the link can read this board and this conversation, as they were when you shared them." +
      (page.searchBlocked ? "" : " It can show up in web searches too."),
    fix: "Press Share on the board. Under By link, press See the link, then Stop sharing. The link stops working and the copy is deleted.",
    at: iso(rows[0].created_at),
    session,
    again: true,
  }];
}

/** Something they wrote here is private, and it goes to an AI that isn't on this computer. */
async function looksPrivate(sql: Sql, userId: string, session: string, a: Answers | null, env: Env, find: typeof privateIn): Promise<Found[]> {
  if (!a || a.here || !session) return [];
  const rows = await sql<{ content: string; created_at: unknown }>`
    SELECT content, created_at FROM buzzy_chat_messages
    WHERE user_id = ${userId} AND session_id = ${session} AND role = 'user' ORDER BY id DESC LIMIT ${MESSAGES_READ}`;
  const hit = rows.find((r) => find(String(r.content ?? "").slice(0, 8000)).length > 0);
  if (!hit) return [];
  // What was found stays in here: the note is the same whatever it was. And it is no note about this
  // conversation (`session`), or keeping that it was shown would keep which conversation is private.
  return [{
    id: PRIVATE,
    title: "This looks private",
    body: `It goes to ${gets(a)}${a.own ? "" : ","} to be answered. It stays out of what BeeZilla keeps and does on its own.`,
    ...onThisComputer(env),
    at: iso(hit.created_at),
  }];
}

/** Everything that is true now, the most important first: how far it reaches, and how little they may expect it. */
async function trueNow(sql: Sql, userId: string, session: string, env: Env, find: typeof privateIn): Promise<Found[]> {
  // Each is worked out on its own, so one that fails takes nothing else with it.
  const calm = <T>(p: Promise<T>, otherwise: T): Promise<T> => p.catch(() => otherwise);
  const [a, mode, modeAt] = await Promise.all([
    calm(whoAnswers(sql, userId, env), null),
    calm(readMode(sql, userId), { mode: "advocate" as const, saved: false, sharing: false, openSince: "", handle: "" }),
    calm(sql<{ at: unknown }>`SELECT updated_at AS at FROM buzzy_privacy_mode WHERE user_id = ${userId} LIMIT 1`, []),
  ]);
  const all = await Promise.all([
    calm(looksPrivate(sql, userId, session, a, env, find), []),
    everyoneSees(mode),
    calm(sharedWithWorld(sql, userId, session, env), []),
    calm(sharedByLink(sql, userId, session), []),
    calm(aboutTheirAi(sql, userId, a), []),
    calm(lockdownStops(a, { mode: mode.mode, at: iso(modeAt[0]?.at) }, env), []),
  ]);
  return all.flat();
}

// ── what is shown, and what stays gone ───────────────────────────────────

interface Kept { note: string; session_id: string; shown_at: unknown; gone_at: unknown }
const kept = (sql: Sql, userId: string) =>
  sql<Kept>`SELECT note, session_id, shown_at, gone_at FROM buzzy_privacy_notes WHERE user_id = ${userId}`;
/**
 * For a short while Got it on something private was kept as `private:<conversation>`. Those rows become the
 * one that names none: that it was seen stays, which conversations they were goes for good.
 */
async function forgetWhich(sql: Sql, userId: string): Promise<void> {
  await sql`
    WITH old AS (DELETE FROM buzzy_privacy_notes WHERE user_id = ${userId} AND note LIKE 'private:%' RETURNING shown_at, gone_at)
    INSERT INTO buzzy_privacy_notes (user_id, note, session_id, shown_at, gone_at)
    SELECT ${userId}, ${PRIVATE}, '', min(shown_at), max(gone_at) FROM old HAVING count(*) > 0
    ON CONFLICT (user_id, note, session_id) DO NOTHING`;
}
/** Once means once: what has been on the screen isn't said again. `showing`: what is on it now may stay, until Got it. */
async function notYetSaid(sql: Sql, userId: string, found: Found[], showing: string[] = []): Promise<Found[]> {
  if (!found.length) return found;
  let rows = await kept(sql, userId);
  if (rows.some((r) => r.note.startsWith(PRIVATE + ":"))) { await forgetWhich(sql, userId); rows = await kept(sql, userId); }
  return found.filter((n) => {
    const row = rows.find((r) => r.note === n.id && r.session_id === (n.session ?? ""));
    const before = (at: unknown) => !at || (!!n.again && iso(at) < n.at);
    return !row || (before(row.gone_at) && (before(row.shown_at) || showing.includes(n.id)));
  });
}
const plain = ({ id, title, body, fix, at, more }: Found): PrivacyNote => ({ id, title, body, fix, at, ...(more ? { more } : {}) });

/** The notes for this person in this conversation, at most two. `find` is what looks for private words; `showing`, what is on the screen. */
export async function notesFor(
  sql: Sql, userId: string, sessionId: string, env: Env = process.env, find: typeof privateIn = privateIn, showing: string[] = [],
): Promise<PrivacyNote[]> {
  try {
    const session = SESSION.test(sessionId) ? sessionId : "";
    const found = (await trueNow(sql, userId, session, env, find)).filter((n) => !n.waits);
    return (await notYetSaid(sql, userId, found, showing)).slice(0, MOST_NOTES).map(plain);
  } catch {
    return [];
  }
}

/** Right after they connect an AI: the note that will wait on the board, or null. Saving a key never fails on this. */
export async function noteForKey(sql: Sql, userId: string, env: Env = process.env): Promise<PrivacyNote | null> {
  try {
    const found = await notYetSaid(sql, userId, await aboutTheirAi(sql, userId, await whoAnswers(sql, userId, env)));
    return found[0] ? plain(found[0]) : null;
  } catch {
    return null;
  }
}

/** It was on the screen, or Got it. Only for a note that is there, so somebody else's conversation reads like one that isn't. */
async function keep(sql: Sql, userId: string, id: string, sessionId: string, gone: boolean, env: Env, find: typeof privateIn): Promise<boolean> {
  const session = SESSION.test(sessionId) ? sessionId : "";
  const note = (await trueNow(sql, userId, session, env, find)).find((n) => n.id === id);
  if (!note) return false;
  await sql`
    INSERT INTO buzzy_privacy_notes (user_id, note, session_id, shown_at, gone_at)
    VALUES (${userId}, ${id}, ${note.session ?? ""}, now(), CASE WHEN ${gone}::boolean THEN now() END)
    ON CONFLICT (user_id, note, session_id) DO UPDATE SET shown_at = now(), gone_at = COALESCE(EXCLUDED.gone_at, buzzy_privacy_notes.gone_at)`;
  return true;
}
export const gotIt = (sql: Sql, userId: string, id: string, sessionId: string, env: Env = process.env, find: typeof privateIn = privateIn) =>
  keep(sql, userId, id, sessionId, true, env, find);

export const privacyNotesRoute: PersonRoute = async (sql, userId, method, rest, body, query) => {
  const session = String(body.session ?? query.get("session") ?? "").trim();
  if (!rest) {
    if (method !== "GET") return wrongMethod("GET");
    const showing = (query.get("showing") ?? "").split(",").slice(0, MOST_NOTES);
    return reply(200, { ok: true, notes: await notesFor(sql, userId, session, process.env, privateIn, showing) });
  }
  const [, id, what] = /^([^/]{1,300})\/(gone|shown)$/.exec(rest) ?? [];
  if (!id) return notFound();
  if (method !== "POST") return wrongMethod("POST");
  return (await keep(sql, userId, id, session, what === "gone", process.env, privateIn)) ? reply(200, { ok: true }) : notFound();
};
