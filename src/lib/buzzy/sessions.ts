/**
 * Conversation recency + one-line summaries.
 *
 * The Recent work list was showing conversations in insertion order, not by
 * when they last moved, and every row said "Pick up this conversation" because
 * the `summary` column was never filled automatically (the POST endpoint
 * existed, nothing called it).
 *
 * Two jobs here:
 *   touchSession()            — stamp updated_at on every turn, so "most recent
 *                               conversation" is a fact and not a guess.
 *   maybeSummarizeSession()   — keep a one-line summary fresh. Cheap model, run
 *                               off the critical path, refresh every N messages,
 *                               and fall back to the owner's own opening line so
 *                               a row is never blank. In Lockdown no model is asked:
 *                               the labels come from the person's own words. The same
 *                               in every mode when those words may be private, and then
 *                               only from those that are not. A conversation that is mostly
 *                               private is called PRIVATE_TITLE, unless they had it named.
 */

import { chatCompletion, sameModelOnly } from "./llm";
import { lockdownNow } from "./lockdown";
import { mayNote, PRIVATE_TITLE, privateIn, asksToName, workOnly } from "./privacyFirst";
import { mayBePrivate } from "./privacySort";
import { PRIVATE_TALK, saidYes, toldPrivate } from "./privacyAsk";
import { CATEGORIES_IN_USE, categorize, categoryOf, parseSummaryReply } from "./sessionCategories";

const SUMMARY_MODEL = process.env.BZ_SUMMARY_MODEL?.trim() || "google/gemini-3.1-flash-lite";
const MAX_WORDS = 30;
/** Regenerate after this many new messages (one exchange). The owner asked on 2026-12-08 that the
 *  title follow what the conversation is about now, so it is refreshed after every question and
 *  answer. Each refresh is one call to a cheap, fast model (SUMMARY_MODEL), run off the reply's
 *  critical path. */
const REFRESH_EVERY = 2;
/** How many of its newest messages are read for it. */
const NEWEST = 40;
/** How much transcript the summariser sees (tail-weighted). */
const TRANSCRIPT_CHARS = 8000;

/**
 * Mark the conversation as active. Cheap single-row write. False: it is not there (deleted while
 * the turn ran). A write that failed says nothing about that, so it counts as there.
 */
export async function touchSession(sql: any, sessionId: string, userId: string): Promise<boolean> {
  try {
    const rows = await sql`
      UPDATE buzzy_sessions SET updated_at = now()
      WHERE id = ${sessionId} AND user_id = ${userId}
      RETURNING id
    `;
    return rows.length > 0;
  } catch (err) {
    console.warn("[buzzy/sessions] touch failed:", err instanceof Error ? err.message : err);
    return true;
  }
}

function clipWords(text: string, words = MAX_WORDS): string {
  const parts = String(text || "").replace(/\s+/g, " ").trim().split(" ");
  return parts.slice(0, words).join(" ").trim();
}

/**
 * The line that asks the summariser to keep the name a conversation already has (empty when it
 * has none yet), so the History row keeps one stable name until the topic really changes.
 */
export function keepTitleLine(currentTitle: string): string {
  const t = String(currentTitle ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!t || t === "New session" || t === PRIVATE_TITLE) return "";
  return (
    `The conversation is called ${JSON.stringify(t)} now. If that name still fits and is 2 to 6 words, ` +
    `return it exactly; change it only when the conversation has clearly moved to a different topic, ` +
    `never just to reword it.\n`
  );
}

/**
 * Generate and store a fresh one-line summary, with the conversation's category and (unless a
 * person named it) its title. Returns the stored summary, or null when the session has nothing
 * to summarise.
 */
export async function summarizeSessionNow(
  sql: any,
  sessionId: string,
  userId: string,
): Promise<string | null> {
  const msgs = (await sql`
    SELECT role, content FROM buzzy_chat_messages
    WHERE session_id = ${sessionId} AND user_id = ${userId}
    ORDER BY created_at DESC LIMIT ${NEWEST}
  `) as Array<{ role: string; content: string }>;
  if (!msgs.length) return null;
  const spoken = [...msgs].reverse();
  const isPrivate = (m: string): boolean => privateIn(m).length > 0 || toldPrivate(m);

  // Privacy first (#874): when most of what they said is private, no model is asked about it and the
  // row gets a neutral name, no summary and no category. Asking BeeZilla to name it is enough to get one.
  const mine = spoken.filter((m) => m.role === "user").map((m) => String(m.content));
  const secret = mine.map(isPrivate);
  const named = mine.some(asksToName);
  // A "thanks" says nothing about what a conversation is about.
  const tells = mine.filter((m, i) => secret[i] || m.trim().split(/\s+/).length > 3).length;
  if (!named && secret.some(Boolean) && secret.filter(Boolean).length * 2 >= tells) {
    // They may have asked for a name before the newest messages: then it keeps the one it got.
    if (msgs.length === NEWEST && (await sql`
      SELECT content FROM buzzy_chat_messages
      WHERE session_id = ${sessionId} AND user_id = ${userId} AND role = 'user' AND content ~* '(chat|conversation|session|talk|thread)'
    ` as Array<{ content: string }>).some((m) => asksToName(String(m.content)))) return null;
    await sql`
      UPDATE buzzy_sessions
      SET title = CASE WHEN title_custom THEN title ELSE ${PRIVATE_TITLE} END,
          summary = NULL, category = NULL, summary_at = now(), summary_messages = 0, meta_changed_at = now()
      WHERE id = ${sessionId} AND user_id = ${userId}
        AND (summary IS NOT NULL OR category IS NOT NULL OR (NOT title_custom AND title IS DISTINCT FROM ${PRIVATE_TITLE}))
    `;
    return null;
  }
  // The model that names it was asked already and said it is private. Until something new is said, it isn't asked again.
  if (!named && (await sql`
    SELECT 1 FROM buzzy_sessions s WHERE s.id = ${sessionId} AND s.user_id = ${userId} AND s.summary IS NULL AND s.category IS NULL AND s.summary_messages > 0
      AND s.summary_messages >= (SELECT count(*) FROM buzzy_chat_messages m WHERE m.session_id = s.id AND m.user_id = s.user_id)
  `).length) return null;
  // In a conversation about work, what they said in private is left out, and so is the answer to it.
  let aside = false;
  const chronological = named ? spoken : spoken.flatMap((m) => {
    if (m.role === "user") aside = isPrivate(String(m.content));
    const content = aside && (m.role !== "user" || toldPrivate(String(m.content))) ? "" : workOnly(String(m.content)).text;
    return content.trim() ? [{ ...m, content }] : [];
  });

  // The owner's own opening line is the honest fallback if the model fails: the first one that no rule
  // finds private, or suspects (privacySort.ts).
  const said = chronological.filter((m) => m.role === "user").map((m) => String(m.content));
  let firstUser = "";
  for (const t of said) if (!mayBePrivate(t) && !privateIn(t).length) { firstUser = t; break; }
  const fallback = clipWords(firstUser, MAX_WORDS);

  const transcript = chronological
    .map((m) => `${m.role === "user" ? "Person" : "BeeZilla"}: ${String(m.content).slice(0, 900)}`)
    .join("\n")
    .slice(-TRANSCRIPT_CHARS);

  // The name the row shows now. The model keeps it unless the talk has clearly moved on, so a
  // person who finds a conversation by its name is not met with a reworded one after every reply.
  let currentTitle = "";
  let kept: { summary: string | null; category: string | null } = { summary: null, category: null };
  try {
    const cur = (await sql`
      SELECT title, summary, category FROM buzzy_sessions WHERE id = ${sessionId} AND user_id = ${userId}
    `) as Array<{ title: string | null; summary: string | null; category: string | null }>;
    currentTitle = String(cur[0]?.title ?? "");
    kept = { summary: cur[0]?.summary ?? null, category: cur[0]?.category ?? null };
  } catch {
    currentTitle = "";
  }
  const keepTitle = keepTitleLine(currentTitle);

  const keys = CATEGORIES_IN_USE.map((c) => `${c.key} (${c.label})`).join(", ");
  let parsed: ReturnType<typeof parseSummaryReply> = { title: null, summary: null, category: null };
  // Asked right before the call, not when the turn began: Lockdown switched on during a long answer
  // counts here. Then the labels a conversation already has stay, and a missing one is filled from
  // the person's own words below. The message count still moves, or this would run on every message.
  const wordsOnly = sameModelOnly() || (await lockdownNow(sql, userId));
  // Perhaps private: no model writes a line about it, in any mode, and its topic is plain Chat.
  // Its name counts too, because the model is shown it. Unless they asked for it to be named.
  if (!named && [currentTitle, ...said].some((t) => mayBePrivate(t))) parsed = { title: null, summary: kept.summary, category: kept.category ?? categoryOf(null).key };
  else if (wordsOnly) parsed = { title: null, ...kept };
  else try {
    const raw = await chatCompletion(
      [
        {
          role: "system",
          content:
            `Reply with ONLY a JSON object: {"title": "...", "summary": "...", "category": "..."${named ? "" : ', "private": true or false'}}.\n` +
            `title: a short name for the conversation as it stands NOW, 2 to 6 words, like a file name a person scans in a list; ` +
            `no quotes, no trailing period.\n` +
            keepTitle +
            `summary: ONE line describing what it is about and what was decided or produced. ${MAX_WORDS} words maximum, ` +
            `plain language, no preamble ("The conversation is about…" is banned), no quotes, no exclamation marks.\n` +
            (named ? "" : PRIVATE_TALK) +
            `category: exactly one key from this list: ${keys}.`,
        },
        { role: "user", content: transcript },
      ],
      { model: SUMMARY_MODEL, temperature: 0.2, maxTokens: 250 },
    );
    // It read the words anyway, so it was asked this too (privacyAsk.ts). A yes counts like most of it being private above.
    if (!named && saidYes(raw)) {
      await sql`
        UPDATE buzzy_sessions
        SET title = CASE WHEN title_custom THEN title ELSE ${PRIVATE_TITLE} END, summary = NULL, category = NULL, summary_at = now(), meta_changed_at = now(),
            summary_messages = (SELECT count(*)::int FROM buzzy_chat_messages WHERE session_id = ${sessionId} AND user_id = ${userId})
        WHERE id = ${sessionId} AND user_id = ${userId}
      `;
      return null;
    }
    parsed = parseSummaryReply(raw);
  } catch {
    parsed = { title: null, summary: null, category: null };
  }
  const summary = clipWords(parsed.summary ?? "");

  const value = summary || fallback;
  if (!value) {
    // Nothing in it that could be its name: unclear counts as private. A name it already has stays.
    if (said.length) await sql`
      UPDATE buzzy_sessions SET title = ${PRIVATE_TITLE}, meta_changed_at = now()
      WHERE id = ${sessionId} AND user_id = ${userId} AND NOT title_custom AND (title IS NULL OR btrim(title) = '' OR title = 'New session')
    `;
    return null;
  }

  // The category: the model's pick, else the keywords in what the person said plus the summary.
  // One given before it was retired stays: nothing already labelled is changed.
  const before = categoryOf(kept.category);
  const category = before.retired ? before.key : parsed.category || categorize(said.join("\n") + "\n" + value);

  // The title follows the conversation: the model's short name for it as it stands now. Without
  // one, an unnamed conversation gets the owner's opening words (a row called "New session" is
  // unreadable in a list). Never touches a title a person typed (title_custom).
  const derivedTitle = (() => {
    const firstClause = String(firstUser || "")
      .split(/[.?!\n]/)[0]
      .replace(/\s+/g, " ")
      .trim();
    return firstClause.split(" ").slice(0, 9).join(" ").replace(/[,;:]$/, "").slice(0, 70);
  })();

  try {
    const count = (await sql`
      SELECT count(*)::int AS n FROM buzzy_chat_messages
      WHERE session_id = ${sessionId} AND user_id = ${userId}
    `) as Array<{ n: number }>;
    // NOTE: writing a summary is NOT activity — updated_at is deliberately left
    // alone here so "Active 2h ago" keeps meaning "the owner last spoke". Each write
    // moves meta_changed_at instead: cloud sync reads it, so the new title, summary
    // and category still reach a linked computer (migration 0093).
    await sql`
      UPDATE buzzy_sessions
      SET summary = ${value}, category = ${category}, summary_at = now(), summary_messages = ${Number(count[0]?.n ?? 0)},
          meta_changed_at = now()
      WHERE id = ${sessionId} AND user_id = ${userId}
    `;
    if (parsed.title) {
      await sql`
        UPDATE buzzy_sessions SET title = ${parsed.title}, meta_changed_at = now()
        WHERE id = ${sessionId} AND user_id = ${userId}
          AND NOT title_custom AND title IS DISTINCT FROM ${parsed.title}
      `;
    } else if (derivedTitle.length > 2) {
      await sql`
        UPDATE buzzy_sessions SET title = ${derivedTitle}, meta_changed_at = now()
        WHERE id = ${sessionId} AND user_id = ${userId}
          AND NOT title_custom
          AND (title IS NULL OR btrim(title) = '' OR title IN ('New session', ${PRIVATE_TITLE}))
      `;
    }
  } catch (err) {
    console.warn("[buzzy/sessions] summary write failed:", err instanceof Error ? err.message : err);
  }
  return value;
}

/**
 * Refresh the summary only when it is missing or stale. Never throws: a summary
 * is a label, and a failed label must not break the turn that produced it.
 */
export async function maybeSummarizeSession(
  sql: any,
  sessionId: string,
  userId: string,
): Promise<void> {
  try {
    const rows = (await sql`
      SELECT s.summary, s.summary_messages,
             (SELECT count(*)::int FROM buzzy_chat_messages m
              WHERE m.session_id = s.id AND m.user_id = s.user_id) AS msg_count
      FROM buzzy_sessions s
      WHERE s.id = ${sessionId} AND s.user_id = ${userId}
      LIMIT 1
    `) as Array<{ summary: string | null; summary_messages: number | null; msg_count: number }>;
    const row = rows[0];
    if (!row) return;
    const count = Number(row.msg_count ?? 0);
    if (count < 2) return;
    const haveSummary = typeof row.summary === "string" && row.summary.trim().length > 0;
    const since = count - Number(row.summary_messages ?? 0);
    if (haveSummary && since < REFRESH_EVERY) return;
    await summarizeSessionNow(sql, sessionId, userId);
  } catch (err) {
    console.warn("[buzzy/sessions] summarize skipped:", err instanceof Error ? err.message : err);
  }
}
