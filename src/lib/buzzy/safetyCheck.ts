/**
 * The safety check: is the person's set-up still safe and up to date? The third pillar (advocateShare.ts).
 *
 * Decided 2026-12-23 (issue #874): BeeZilla looks at what a person has built and whether it stays secure
 * and up to date, and only with their permission. They can agree to one check, or to checks in general,
 * and then those run in the background.
 *
 * What it is:
 *   - code that reads this account's own rows. No model, no network, nothing leaves, so it costs nothing
 *     of the share and works in Lockdown too;
 *   - it finds and it says. It never changes anything: each finding has the place where the person can;
 *   - it says how many, since when and where, never what was written. A board or link is called by its name
 *     only when nothing in that name looks private. Somebody may be looking at the screen;
 *   - it says only what BeeZilla can really see. A part that can't be read is said to be unread, never fine.
 *
 * When it runs:
 *   - "Check now" on Privacy and approvals: always, whatever the share or the mode. That press is the yes;
 *   - by itself: when the share is above 0 and not paused (from the day after they chose it), a month after the last one, and through
 *     askFirst(): it asks, and a yes (at this risk a plain one) covers the next months too. It asks once a
 *     month at most, whatever came of the question before.
 *
 * What isn't in it, because there is nothing true to say: flows on Orchestrate (one that acts outside
 * without the person's approval can't be saved or started, ORCH021), who else is signed in (there is no
 * place to sign another device out yet), and what connected services may read (no page connects one yet).
 *
 *   GET  /api/buzzy/advocate/safety   { checkedAt, says, findings, rhythm }     the last one
 *   POST /api/buzzy/advocate/safety   the same, after checking now
 *
 * Tested by scripts/test-sweep-safety-check.ts.
 */
import type { Sql } from "@/lib/db";
import { giveawayWords, honeyOn } from "@/lib/hive/public";
import { tellWhat } from "./advocateShare";
import { termsFor } from "./aiTerms";
import { askFirst, CATEGORIES, decide, riskOf, standingAnswers, takeBack, whenApproved } from "./approvals";
import { isLocalRuntime } from "./cloudSync";
import { listDevices } from "./cloudSyncCloud";
import { reply, wrongMethod, type PersonRoute } from "./door";
import { listHiveKeys } from "./hiveAgentKeys";
import { lockdownNow } from "./lockdown";
import { openStateOf, readMode, sharingWorksHere } from "./openBoards";
import { openLinks, type PageSnapshot } from "./pageShare";
import { PRIVATE_TITLE, privateIn, privateInText } from "./privacyFirst";
import { whoAnswers } from "./privacyNotes";
import { looksLikeSecret } from "./remember";
import { canPerform, type MemberRole } from "./team";
import { canSeal, noSealWords, sealState } from "./userKeys";

type Env = Record<string, string | undefined>;
export type Level = "fix" | "look" | "fine";
export interface Finding {
  id: string;
  /** fix: do something about it. look: it may be just what they want, so they decide. fine: nothing to do. */
  level: Level;
  title: string;
  says: string;
  /** The one place where it is changed. */
  link: { label: string; href: string };
}

/** A month between two checks, and between two questions about one. */
export const EVERY_DAYS = 30;
/** Older than this, a link is worth another look. */
export const LINK_OLD_DAYS = 90;
/** A key nobody used for this long is one more way in for nothing. */
export const KEY_QUIET_DAYS = 60;
export const COMPUTER_QUIET_DAYS = 90;
export const AI_KEY_OLD_DAYS = 365;
/** At this risk something reaches other people. */
const RISKY = 5;
/** The newest of each are read; one check may not keep the server busy. */
const MOST_BOARDS = 60;
const MOST_CARDS = 4000;
const MOST_DOCUMENTS = 200;
const MOST_LETTERS = 200_000;

const TALK = "/buzzy/talk";
const APPROVALS = "/buzzy/privacy";
const LEVELS: readonly Level[] = ["fix", "look", "fine"];

// ── small tools ──────────────────────────────────────────────────────────

const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const time = (v: unknown): number => (v ? (v instanceof Date ? v : new Date(String(v))).getTime() : 0);
const daysAgo = (v: unknown, now: Date): number => (now.getTime() - time(v)) / 86_400_000;
const dayOf = (v: unknown): string => new Date(time(v)).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const list = (names: string[]): string => (names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names[names.length - 1]);
function parsed<T>(v: unknown): T | null {
  if (typeof v !== "string") return (v ?? null) as T | null;
  try { return JSON.parse(v) as T; } catch { return null; }
}
/** Let whoever else is waiting go first: all this is done between other people's requests. */
const breathe = () => new Promise<void>((r) => setImmediate(r));

// ── what looks like a secret ─────────────────────────────────────────────

/** "password: hunter2". The word alone says nothing, and neither does code that only passes one on. */
const WRITTEN_DOWN = /\b(?:password|passcode|pin(?: code)?|api[ _-]?key|secret(?: key)?|access[ _-]?token|auth[ _-]?token)\b["']?\s*(?::|=|\bis\b)\s*["'“]?(?=[^\s"'”]*\d)[^\s"'”<>{}$()]{4,80}(?![\w(.])/i;
const INSURANCE = /(?<![\w.,-])\d{3}-\d{2}-\d{4}(?![\w.,-]*\d)/;
const KEYS = new Set(["a secret key", "a card or account number"]);
/** A real one: a key, a card number that adds up, a password with its value. looksLikeSecret() also finds the mere word. */
export function holdsSecret(text: string): boolean {
  return giveawayWords(text, true).some((g) => KEYS.has(g.what)) || WRITTEN_DOWN.test(text) || INSURANCE.test(text);
}
/**
 * Keys that say what they are by how they start: the list in public/buzzy/key-check.js, which holds one
 * back when it is typed (scripts/test-sweep-safety-check.ts keeps the two the same). Postgres does the
 * looking (keysWrittenDown), so what stands in a flow or a note never leaves the database.
 */
export const KEY_SHAPES: readonly string[] = [
  "sk-[A-Za-z0-9_-]{20,}", "AIza[A-Za-z0-9_-]{30,}", "AQ\\.[A-Za-z0-9_-]{20,}", "gsk_[A-Za-z0-9]{20,}", "xai-[A-Za-z0-9]{20,}",
  "pplx-[A-Za-z0-9]{20,}", "hf_[A-Za-z0-9]{20,}", "r8_[A-Za-z0-9]{20,}", "nvapi-[A-Za-z0-9_-]{20,}", "tgp_v1_[A-Za-z0-9_-]{20,}", "fw_[A-Za-z0-9]{20,}",
  "gh[pousr]_[A-Za-z0-9]{30,}", "github_pat_[A-Za-z0-9_]{30,}", "glpat-[A-Za-z0-9_-]{20,}", "(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}",
  "xox[abprs]-[A-Za-z0-9-]{20,}", "xapp-[A-Za-z0-9-]{30,}", "(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])",
  "csk-[a-z0-9]{30,}", "sk_[0-9a-f]{40,}", "pa-[A-Za-z0-9_-]{40,}", "tvly-[A-Za-z0-9-]{24,}", "lsv2_(?:pt|sk)_[0-9a-f_]{30,}", "npm_[A-Za-z0-9]{30,}", "SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{30,}",
  "(?:SK|key-)[0-9a-f]{32}(?![A-Za-z0-9])", "shp(?:at|ca|pa|ss)_[0-9a-f]{32}", "do[opr]_v1_[0-9a-f]{60,}", "ntn_[A-Za-z0-9]{40,}", "lin_api_[A-Za-z0-9]{30,}", "sbp_[0-9a-f]{40}", "GOCSPX-[A-Za-z0-9_-]{24,}",
  "pat[A-Za-z0-9]{14}\\.[0-9a-f]{60,}", "[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}", "[MNO][A-Za-z0-9_-]{22,}\\.[A-Za-z0-9_-]{6}\\.[A-Za-z0-9_-]{27,}", "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{32}",
  "eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{20,}", "-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----", "[a-z][a-z0-9+.]{2,20}://[^\\s:/@]{1,64}:[^\\s/@]{8,}@",
];
const KEY_SHAPE = `(?:^|[^A-Za-z0-9_-])(?:${KEY_SHAPES.join("|")})`;
/** Long text in pieces that lap over each other, so a key on the seam is still seen. */
function pieces(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < Math.min(text.length, MOST_LETTERS); i += 3800) out.push(text.slice(i, i + 4000));
  return out;
}

/** How to call a thing on the page: by its name, unless the name itself looks private. */
function nameOf(title: unknown, since: unknown): string {
  const t = String(title ?? "").replace(/\s+/g, " ").trim();
  const safe = t && t !== PRIVATE_TITLE && !privateIn(t).length && !privateInText(t).length && !looksLikeSecret(t) && !giveawayWords(t).length;
  return safe ? `“${t.slice(0, 60)}${t.length > 60 ? "…" : ""}”` : `the one of ${dayOf(since)}`;
}
function named(things: Shared[], most = 3): string {
  const names = things.slice(0, most).map((t) => nameOf(t.title, t.at));
  return list(things.length > most ? [...names, `${things.length - most} more`] : names);
}

// ── what other people can see ────────────────────────────────────────────

/** Something other people can open now, and what was found on it. */
interface Shared { title: string; at: unknown; how: "open" | "world" | "business" | "link" | "document"; secret: boolean; mention: boolean; personal: boolean; search?: boolean }

/** What stands on it, read piece by piece. What was found stays in here: only yes or no goes on. */
function read(pages: string[]): Pick<Shared, "secret" | "mention" | "personal"> {
  const found = { secret: false, mention: false, personal: false };
  for (const p of pages) {
    // privacyFirst.ts knows a password that is given away in a sentence, too.
    const finds = privateInText(p);
    found.secret ||= finds.some((f) => f.topic === "secret") || holdsSecret(p);
    found.personal ||= finds.some((f) => f.topic !== "secret");
    found.mention ||= looksLikeSecret(p);
    if (found.secret && found.personal) break;
  }
  return found;
}

async function sharedBoards(sql: Sql, userId: string, everyone: boolean, lockdown: boolean): Promise<Shared[]> {
  const out: Shared[] = [];
  let cards = 0;
  for (let from = 0; from < MOST_BOARDS && cards < MOST_CARDS; from += 10) {
    const rows = await sql<{ state: unknown; title: string | null; updated_at: unknown; world_at: unknown; business_at: unknown }>`
      SELECT w.state, c.title, w.updated_at, s.world_at, COALESCE(s.business_at, i.at) AS business_at FROM buzzy_whiteboards w
      LEFT JOIN buzzy_sessions c ON c.id = w.session_id AND c.user_id = w.user_id
      LEFT JOIN buzzy_board_sharing s ON s.user_id = w.user_id AND s.session_id = w.session_id AND s.handle IS NOT NULL AND c.id IS NOT NULL
      LEFT JOIN LATERAL (SELECT min(b.shared_at) AS at FROM buzzy_board_companies b WHERE b.user_id = s.user_id AND b.session_id = s.session_id) i ON true
      WHERE w.user_id = ${userId} AND w.card_count > 0
        AND (${everyone} OR (s.world_at IS NOT NULL AND NOT ${lockdown}) OR s.business_at IS NOT NULL OR i.at IS NOT NULL)
      ORDER BY w.updated_at DESC, w.session_id LIMIT 10 OFFSET ${from}`;
    for (const r of rows) {
      // Exactly what others get to see (openBoards.ts), so a card that stays private is no finding.
      const shown = openStateOf(parsed(r.state)).cards;
      if (!shown.length) continue;
      cards += shown.length;
      const how = everyone ? "open" : r.world_at && !lockdown ? "world" : "business";
      out.push({ title: r.title ?? "", at: how === "open" ? r.updated_at : how === "world" ? r.world_at : r.business_at, how, ...read(shown.map((c) => `${c.title}\n${c.body}`)) });
      await breathe();
    }
    if (rows.length < 10) break;
  }
  return out;
}
async function sharedLinks(sql: Sql, userId: string): Promise<Shared[]> {
  const out: Shared[] = [];
  for (const r of await openLinks(sql, userId)) {
    const s = parsed<PageSnapshot>(r.snapshot);
    const mine = (s?.messages ?? []).filter((m) => m.who === "Owner").map((m) => m.text);
    const theirs = (s?.messages ?? []).filter((m) => m.who !== "Owner").map((m) => m.text);
    const found = read([...(s?.cards ?? []).map((c) => `${c.title}\n${c.body}`), ...mine].flatMap(pieces));
    // What BeeZilla wrote can repeat a key. That it is about somebody's life, only their own words say.
    out.push({ title: r.title, at: r.updated_at, how: "link", search: !r.search_blocked, ...found, secret: found.secret || theirs.flatMap(pieces).some(holdsSecret) });
    await breathe();
  }
  return out;
}
/** Links to one document. They stop by themselves after 30 days at most, but Lockdown doesn't stop them. */
async function sharedDocuments(sql: Sql, userId: string): Promise<Shared[]> {
  const rows = await sql<{ title: string; created_at: unknown; content: string | null }>`
    SELECT d.title, s.created_at, left(v.content, ${MOST_LETTERS}) AS content FROM buzzy_share_links s
    JOIN buzzy_documents d ON d.id = s.doc_id AND d.user_id = s.user_id
    LEFT JOIN buzzy_document_versions v ON v.doc_id = s.doc_id AND v.version = s.version
    WHERE s.user_id = ${userId} AND s.revoked_at IS NULL AND s.expires_at > now() ORDER BY s.created_at DESC LIMIT ${MOST_BOARDS}`;
  const out: Shared[] = [];
  for (const r of rows) { out.push({ title: r.title, at: r.created_at, how: "document", ...read(pieces(r.content ?? "")) }); await breathe(); }
  return out;
}

const SHARE: Finding["link"] = { label: "Open Talk", href: TALK };
const HOW_TO_STOP = "To stop sharing, open that conversation in Talk and press Share on its board.";
/** How many people can see something shared with the business, or with a company they are in. */
async function inside(sql: Sql, userId: string): Promise<number> {
  return Number((await sql<{ n: number }>`
    SELECT count(DISTINCT who)::int AS n FROM (
      SELECT m.member_user_id AS who FROM buzzy_team_members m WHERE m.owner_user_id = ${userId} AND m.status = 'active' AND m.member_user_id <> ${userId}
        AND EXISTS (SELECT 1 FROM buzzy_board_sharing s WHERE s.user_id = ${userId} AND s.business_at IS NOT NULL AND s.handle IS NOT NULL)
      UNION SELECT p.member_user_id FROM buzzy_company_people p JOIN buzzy_board_companies b ON b.company_id = p.company_id AND b.user_id = ${userId}
        WHERE p.member_user_id IS NOT NULL
      UNION SELECT c.user_id FROM buzzy_companies c JOIN buzzy_board_companies b ON b.company_id = c.id AND b.user_id = ${userId}) x WHERE who <> ${userId}`)[0]?.n ?? 0);
}
async function whatOthersSee(sql: Sql, userId: string, now: Date, env: Env): Promise<Finding[]> {
  const here = sharingWorksHere(env);
  const mode = await readMode(sql, userId);
  const lockdown = mode.mode === "lockdown";
  const documents = await sharedDocuments(sql, userId);
  // On a person's own computer there is nobody to share a board with.
  const boards = here ? await sharedBoards(sql, userId, mode.sharing, lockdown) : [];
  const links = here ? await sharedLinks(sql, userId) : [];
  const all = [...boards, ...links, ...documents];
  const insiders = here && boards.some((b) => b.how === "business") ? await inside(sql, userId) : 0;
  const out: Finding[] = [];
  const say = (id: string, level: Level, title: string, says: string, link = SHARE) => out.push({ id, level, title, says, link });
  /** Where these are changed: a document's links have a place of their own. */
  const place = (some: Shared[]) => some.every((s) => s.how === "document")
    ? { says: "To stop sharing, open the document in your Library and press Share.", link: { label: "Open the Library", href: "/buzzy/library" } }
    : { says: HOW_TO_STOP, link: SHARE };

  const secret = all.filter((s) => s.secret);
  if (secret.length) say("shared-secret", "fix", "Something you share may hold a password or a key",
    `It is on ${named(secret)}. Take it off, and then change that password or key: somebody may have seen it already. ${place(secret).says}`, place(secret).link);
  const personal = all.filter((s) => s.personal && s.how !== "business");
  if (personal.length) say("shared-private", "fix", "Something you share looks private",
    `It is on ${named(personal)}. Look at it once more, and stop sharing it if others shouldn't see it. ${place(personal).says}`, place(personal).link);
  const mention = all.filter((s) => s.mention && !s.secret);
  if (mention.length) say("shared-mention", "look", "Something you share is about passwords or keys",
    `It is on ${named(mention)}. Check that no real one is in it. ${place(mention).says}`, place(mention).link);
  if (lockdown && documents.length) say("lockdown-documents", "fix", `${count(documents.length, "document link")} ${documents.length === 1 ? "is" : "are"} still open in Lockdown`,
    `Anyone with the link can read ${named(documents)}. Lockdown doesn't stop links to documents. ${place(documents).says}`, place(documents).link);

  if (mode.sharing) say("open", "look", "You're in Open: all your boards are shared",
    `Everyone signed in to BeeZilla can see them${boards.length ? "" : ", as soon as there is something on them"}. Choose Advocate, and sharing stops at once.`, { label: "Your main setting", href: APPROVALS + "#mode" });
  const world = boards.filter((b) => b.how === "world");
  if (world.length) say("world", "look", `${count(world.length, "board")} ${world.length === 1 ? "is" : "are"} shared with everyone`,
    `Everyone signed in to BeeZilla can see ${named(world)}, and what you add later. ${HOW_TO_STOP}`);
  const old = links.filter((l) => daysAgo(l.at, now) > LINK_OLD_DAYS);
  if (old.length) say("links-old", "look", `${count(old.length, "link")} ${old.length === 1 ? "has" : "have"} been open for more than ${LINK_OLD_DAYS} days`,
    `Anyone with the link can still read ${named(old)}. Do you still need ${old.length === 1 ? "it" : "them"}? ${HOW_TO_STOP}`);
  const search = links.filter((l) => l.search);
  if (search.length) say("links-search", "look", `${count(search.length, "shared page")} can show up in web searches`,
    `Search engines may list ${named(search)}. If you don't want that, share it again with Block searches ticked, or stop sharing it.`);
  const recent = [...links.filter((l) => !old.includes(l) && !l.search), ...(lockdown ? [] : documents)];
  if (recent.length) say("links", "fine", `${count(recent.length, "link")} ${recent.length === 1 ? "is" : "are"} open`, `Anyone with the link can read ${named(recent)}. ${place(recent).says}`, place(recent).link);
  const business = boards.filter((b) => b.how === "business");
  if (business.length) say("business", "fine", `${count(business.length, "board")} ${business.length === 1 ? "is" : "are"} shared with your business or a company you are in`,
    `${insiders ? `${count(insiders, "person", "people")} can` : "Nobody is in your business now. Whoever you add later can"} see ${insiders && business.length > 1 ? "at least one of " : ""}${named(business)}. ${HOW_TO_STOP}`);
  if (!all.length && !mode.sharing) say("not-shared", "fine", "Nothing of yours is shared", here ? "No board is open to others, and no link is open." : "No link to a document is open.", place(all).link);
  return out;
}

// ── who and what can get in ──────────────────────────────────────────────

/** Whose own AI answers them, and what its company does with it. A company whose terms nobody here read is not guessed about. */
async function theirAi(sql: Sql, userId: string, now: Date, env: Env): Promise<Finding[]> {
  const link = isLocalRuntime(env) ? { label: "Open Settings", href: "/buzzy/settings" } : SHARE;
  const where = isLocalRuntime(env) ? "" : " To change or remove your key, press the gear, then Account.";
  const weak = await theKeyItself(sql, userId, where, link);
  if (weak.length) return [...weak, ...(await theirCompany(sql, userId, now, env, where, link)).filter((f) => f.level !== "fine")];
  return theirCompany(sql, userId, now, env, where, link);
}
/** Over another line than the computer's own, without https: others on the way can read along. */
function inTheClear(address: string): boolean {
  try {
    const u = new URL(address);
    return u.protocol !== "https:" && !/^(?:localhost|127(?:\.\d+){3}|\[::1\]|.*\.localhost)$/i.test(u.hostname);
  } catch { return true; }
}
/** How the saved key is locked, whether it opens, and the line it travels over. The key itself is not handed out here. */
async function theKeyItself(sql: Sql, userId: string, where: string, link: Finding["link"]): Promise<Finding[]> {
  const r = (await sql<{ base_url: string; key_sealed: string }>`SELECT base_url, key_sealed FROM buzzy_user_ai_keys WHERE user_id = ${userId}`)[0];
  if (!r) return [];
  const out: Finding[] = [];
  const state = sealState(r.key_sealed);
  if (state === "printed") out.push({ id: "ai-key-printed", level: "fix", link, title: "Your AI key is behind a lock that anybody can open",
    says: `It was locked with a secret that is printed in BeeZilla's public code, so somebody with a copy of the database could read it. ${canSeal() ? "Save your key again and it gets a new lock. A new key from your AI company is safer still." : noSealWords()}${where}` });
  if (state === "shut") out.push({ id: "ai-key-shut", level: "fix", link, title: "Your saved AI key doesn't open any more",
    says: `BeeZilla can't read it, so it can't be used. ${canSeal() ? "Save it again, or remove it." : noSealWords()}${where}` });
  if (inTheClear(String(r.base_url))) out.push({ id: "ai-key-plain", level: "fix", link, title: "Your AI key travels where others can read along",
    says: `Its address doesn't start with “https:”, so somebody on the network in between could read the key and what you write.${where}` });
  return out;
}
async function theirCompany(sql: Sql, userId: string, now: Date, env: Env, where: string, link: Finding["link"]): Promise<Finding[]> {
  const a = await whoAnswers(sql, userId, env);
  if (!a?.own) return [];
  if (a.here) return [{ id: "ai", level: "fine", title: "Your AI runs on your own computer", says: "What you write to it goes to no company.", link }];
  const out: Finding[] = [];
  const terms = termsFor(a.host);
  if (terms) out.push({ id: "ai-terms", level: "look", title: `You plugged in ${terms.name}`, says: terms.believe + where, link });
  if (a.since && daysAgo(a.since, now) > AI_KEY_OLD_DAYS) {
    out.push({ id: "ai-key-old", level: "look", title: "Your AI key is more than a year old", says: `You put it in on ${dayOf(a.since)}. A new one is safer: make it at your AI company, put it in here, and remove the old one there.${where}`, link });
  }
  if (!out.length) out.push({ id: "ai", level: "fine", title: "Your own AI key is in use", says: `It is locked away here and never shown again.${where}`, link });
  return out;
}

/** Keys, computers and servers that can use this account without anybody signing in. */
async function whatGetsIn(sql: Sql, userId: string, now: Date, env: Env): Promise<Finding[]> {
  // The app keeps no keys and no other computers: those belong to the account on the website.
  if (isLocalRuntime(env)) return [];
  const keys = await listHiveKeys(sql, userId);
  const computers = await listDevices(sql, userId);
  const servers = await sql<{ at: unknown }>`
    SELECT COALESCE(credential_last_used_at, redeemed_at, created_at) AS at FROM device_grants WHERE user_id = ${userId} AND status = 'redeemed'`;
  const quiet = {
    keys: keys.filter((k) => daysAgo(k.lastUsedOn ?? k.createdAt, now) > KEY_QUIET_DAYS),
    computers: computers.filter((c) => daysAgo(c.lastSeenAt ?? c.linkedAt, now) > COMPUTER_QUIET_DAYS),
    servers: servers.filter((s) => daysAgo(s.at, now) > COMPUTER_QUIET_DAYS),
  };
  const out: Finding[] = [];
  if (quiet.keys.length) out.push({
    id: "agent-keys", level: "look", title: `${count(quiet.keys.length, "key")} for your other agents ${quiet.keys.length === 1 ? "isn't" : "aren't"} used any more`,
    says: `Not used for ${KEY_QUIET_DAYS} days or longer: the ${quiet.keys.length === 1 ? "key that ends" : "keys that end"} in ${list(quiet.keys.map((k) => k.hint))}. Each key can ${honeyOn() ? "use your Honey Drops" : "take part in the Hive as you"}, so remove what you don't need.`,
    link: { label: "Other agents", href: APPROVALS + "#agents" },
  });
  if (quiet.computers.length) out.push({
    id: "computers", level: "look", title: `${count(quiet.computers.length, "linked computer")} ${quiet.computers.length === 1 ? "hasn't" : "haven't"} been seen for a long time`,
    says: `Not for ${COMPUTER_QUIET_DAYS} days or longer. If you don't have ${quiet.computers.length === 1 ? "it" : "one of them"} any more, unlink it, so nobody else can get at your things with it.`,
    link: { label: "Your linked computers", href: "/buzzy/cloud" },
  });
  if (quiet.servers.length) out.push({
    id: "servers", level: "look", title: `${count(quiet.servers.length, "server")} can use your account, and ${quiet.servers.length === 1 ? "hasn't" : "haven't"} for a long time`,
    says: `Not for ${COMPUTER_QUIET_DAYS} days or longer. Take the access back if you don't use ${quiet.servers.length === 1 ? "it" : "them"} any more.`,
    link: { label: "Your servers", href: "/buzzy/device" },
  });
  if (!out.length) {
    const have = [keys.length && count(keys.length, "key"), computers.length && count(computers.length, "linked computer"), servers.length && count(servers.length, "server")].filter((x): x is string => !!x);
    out.push({
      id: "ways-in", level: "fine", title: have.length ? `${list(have)} can use your account` : "No keys, computers or servers are linked",
      says: have.length ? "All of them were used or added not long ago." : "Only you can get in, by signing in.",
      link: computers.length && !keys.length ? { label: "Your linked computers", href: "/buzzy/cloud" } : servers.length && !keys.length ? { label: "Your servers", href: "/buzzy/device" } : { label: "Other agents", href: APPROVALS + "#agents" },
    });
  }
  return out;
}

async function teamOf(sql: Sql, userId: string): Promise<Array<{ role: MemberRole; more: boolean }>> {
  return await sql<{ role: MemberRole; more: boolean }>`
    SELECT m.role, EXISTS (SELECT 1 FROM buzzy_delegations d WHERE d.member_id = m.id AND d.owner_user_id = m.owner_user_id
        AND d.action IN ('send_outbound', 'share_link') AND d.revoked_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > now())) AS more
    FROM buzzy_team_members m WHERE m.owner_user_id = ${userId} AND m.status = 'active' AND m.member_user_id IS NOT NULL AND m.member_user_id <> ${userId}`;
}
/** Nobody has answered these. Whoever has the link of one can join with it, until it runs out by itself. */
async function invitationsOpen(sql: Sql, userId: string): Promise<Finding[]> {
  const r = (await sql<{ works: number; all: number }>`
    SELECT count(*) AS all, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM buzzy_team_invites i WHERE i.member_id = m.id AND i.used_at IS NULL AND i.expires_at > now())) AS works
    FROM buzzy_team_members m WHERE m.owner_user_id = ${userId} AND m.status = 'invited'`)[0];
  const works = Number(r?.works ?? 0), over = Number(r?.all ?? 0) - works;
  const where = "To take one back, press your name at the top, then Team account.";
  if (works) return [{
    id: "invitations", level: "look", link: SHARE, title: `${count(works, "invitation")} to your team ${works === 1 ? "is" : "are"} waiting for an answer`,
    says: `Whoever has the link can join your team with it until it runs out. ${where}`,
  }];
  return over ? [{
    id: "invitations", level: "fine", link: SHARE, title: `${count(over, "invitation")} to your team ${over === 1 ? "was" : "were"} never answered`,
    says: `${over === 1 ? "Its link has run out, so nobody can join with it" : "Their links have run out, so nobody can join with them"} any more. ${where}`,
  }] : [];
}
async function theTeam(sql: Sql, userId: string, env: Env): Promise<Finding[]> {
  if (isLocalRuntime(env)) return [];
  const team = await teamOf(sql, userId);
  const open = await invitationsOpen(sql, userId);
  if (!team.length) return open;
  const sends = team.filter((m) => m.more || canPerform(m.role, "send_outbound")).length;
  const where = "To change that, press your name at the top, then Team account.";
  return [...open, {
    id: "team", level: sends ? "look" : "fine", link: SHARE,
    title: `${count(team.length, "person", "people")} in your team can get into your account`,
    says: sends ? `${sends === team.length ? (sends === 1 ? "They" : "All of them") : count(sends, "of them", "of them")} can also send or share things in your name. Is that still right? ${where}` : `None of them can send or share anything in your name. ${where}`,
  }];
}

// ── what happens without asking ──────────────────────────────────────────

async function withoutAsking(sql: Sql, userId: string): Promise<Finding[]> {
  const { rules, upTo } = await standingAnswers(sql, userId);
  const goes = CATEGORIES.filter((c) => {
    if (!c.live || c.locked || rules[c.id] === "never" || (c.id === "spend_honey" && !honeyOn())) return false;
    // riskOf() without an amount is the most a kind can risk: a payment has no roof of its own.
    return rules[c.id] === "auto" ? riskOf(c.id) >= RISKY : !c.own && upTo >= Math.max(c.risk, RISKY);
  });
  const link = { label: "What BeeZilla may do without asking", href: APPROVALS + "#rules" };
  return [goes.length ? {
    id: "standing", level: "look", link, title: `BeeZilla may do ${count(goes.length, "bigger thing")} without asking you`,
    says: `You said yes once and for all to: ${list(goes.map((c) => c.label))}. These reach other people${honeyOn() ? " or cost Honey Drops" : ""}. Is that still what you want?`,
  } : { id: "standing", level: "fine", link, title: "BeeZilla asks you before anything bigger", says: "Nothing that reaches other people or costs much goes ahead without your yes." }];
}
async function byItself(sql: Sql, userId: string): Promise<Finding[]> {
  const n = Number((await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_scheduled_jobs WHERE user_id = ${userId} AND enabled = true`)[0]?.n ?? 0);
  if (!n) return [];
  const link = { label: "Open the Planner", href: "/buzzy/planner" };
  // In Lockdown a job runs without the web (scheduledRun.ts).
  const web: Finding[] = (await lockdownNow(sql, userId)) ? [] : [{
    id: "jobs-web", level: "look", link, title: `${count(n, "repeating job")} can use the web while you're away`,
    says: `What a web page says can end up in the draft, so read the draft before you use it. In Lockdown ${n === 1 ? "it runs" : "they run"} without the web.`,
  }];
  return [...web, {
    id: "jobs", level: "fine", title: `${count(n, "job")} ${n === 1 ? "runs" : "run"} by ${n === 1 ? "itself" : "themselves"}`,
    says: `What ${n === 1 ? "it makes" : "they make"} waits for you as a draft. Nothing is sent by itself.`, link,
  }];
}

// ── keys written down where they don't belong ────────────────────────────

/** In a flow, a recipe, an agent's notes or a repeating job: all of these are read by the AI, and some can be shared. */
async function keysWrittenDown(sql: Sql, userId: string): Promise<Finding[]> {
  const rows = await sql<{ kind: string; id: string; title: string; at: unknown }>`
    SELECT 'flow' AS kind, id, title, created_at AS at FROM buzzy_graphs WHERE user_id = ${userId} AND (spec::text ~ ${KEY_SHAPE} OR title ~ ${KEY_SHAPE} OR COALESCE(description, '') ~ ${KEY_SHAPE})
    UNION ALL SELECT 'recipe', id, name, created_at FROM buzzy_board_recipes WHERE user_id = ${userId} AND (graph::text ~ ${KEY_SHAPE} OR name ~ ${KEY_SHAPE})
    UNION ALL SELECT 'agent', id, name, created_at FROM buzzy_agents WHERE user_id = ${userId} AND (instructions ~ ${KEY_SHAPE} OR role ~ ${KEY_SHAPE} OR name ~ ${KEY_SHAPE})
    UNION ALL SELECT 'job', id, name, created_at FROM buzzy_scheduled_jobs WHERE user_id = ${userId} AND (prompt ~ ${KEY_SHAPE} OR name ~ ${KEY_SHAPE})
    ORDER BY 4 DESC, 2 LIMIT ${MOST_DOCUMENTS}`;
  const places: Array<[kind: string, what: string, link: (id: string) => Finding["link"]]> = [
    ["flow", "a flow", (id) => ({ label: "Open the flow", href: "/buzzy/orchestrate?graph=" + encodeURIComponent(id) })],
    ["recipe", "a recipe", () => ({ label: "Your recipes", href: "/buzzy/recipes" })],
    ["agent", "an agent's notes", (id) => ({ label: "Open the agent", href: "/buzzy/talk?agent=" + encodeURIComponent(id) })],
    ["job", "a repeating job", () => ({ label: "Open the Planner", href: "/buzzy/planner" })],
  ];
  return places.flatMap(([kind, what, link]) => {
    const here = rows.filter((r) => r.kind === kind);
    if (!here.length) return [];
    const names = named(here.map((r): Shared => ({ title: r.title, at: r.at, how: "document", secret: true, mention: false, personal: false })));
    return [{
      id: "key-in-" + kind, level: "fix" as const, link: link(here[0]!.id), title: `Something that looks like a key is written in ${what}`,
      says: `It is in ${names}. What stands there goes to the AI, and to whoever you share it with. Take it out, and if it is a real key, make a new one at the company it is from.`,
    }];
  });
}

// ── what they made with BeeZilla ─────────────────────────────────────────

/** A program or a window brought in from another site when the page opens. */
const FROM_OUTSIDE = /<(?:script|iframe|embed)\b[^>]{0,1000}?\bsrc\s*=\s*["']?(?:https?:)?\/\/[\w-]/i;
/** Anything a page loads or sends over a line that others can read along. */
const OPEN_LINE = /<(?:script|iframe|embed|img|form|link|audio|video|source)\b[^>]{0,1000}?\b(?:src|href|action)\s*=\s*["']?http:\/\/(?!localhost|127\.)/i;
/** Only what may hold something is fetched at all. Wider than the rules above, which decide. */
const WORTH_READING = "<(script|iframe|embed|form|img)|private key|akia|aiza|(sk|pk|ghp|gho|ghs|ark|bz1|hk1|bzd1?|xox[abp])[-_.][a-z0-9_-]{8}|(password|passcode|pin|key|secret|token)[\"' a-z]{0,12}(:|=| is )|[0-9]{3}-[0-9]{2}-[0-9]{4}|([0-9][ -]?){13}";

async function whatTheyMade(sql: Sql, userId: string): Promise<Finding[]> {
  const documents = await sql<{ title: string; at: unknown; text: string }>`
    SELECT d.title, d.updated_at AS at, left(v.content, ${MOST_LETTERS}) AS text FROM buzzy_documents d
    JOIN buzzy_document_versions v ON v.doc_id = d.id AND v.version = d.current_version
    WHERE d.user_id = ${userId} AND v.content ~* ${WORTH_READING} ORDER BY d.updated_at DESC LIMIT ${MOST_DOCUMENTS}`;
  const skills = await sql<{ source: string; text: string; cautions: unknown; active: boolean }>`
    SELECT source, left(body, ${MOST_LETTERS}) AS text, cautions, active FROM buzzy_skills WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT ${MOST_DOCUMENTS}`;
  const library = { label: "Open the Library", href: "/buzzy/library" };
  const hive = { label: "Your skills", href: "/buzzy/hive" };
  const out: Finding[] = [];
  const found = { secret: [] as Shared[], outside: [] as Shared[], line: [] as Shared[] };
  for (const d of documents) {
    const it: Shared = { title: d.title, at: d.at, how: "document", secret: false, mention: false, personal: false };
    if (pieces(d.text).some(holdsSecret)) found.secret.push(it);
    if (FROM_OUTSIDE.test(d.text)) found.outside.push(it);
    if (OPEN_LINE.test(d.text)) found.line.push(it);
    await breathe();
  }
  if (found.secret.length) out.push({ id: "made-secret", level: "fix", link: library, title: "Something you made may hold a password or a key", says: `It is in ${named(found.secret)}. Take it out before you share or publish it. A key that was ever on a page others could see has to be changed.` });
  if (found.line.length) out.push({ id: "made-open-line", level: "fix", link: library, title: "A page you made uses an unsafe line", says: `In ${named(found.line)}, something is loaded or sent over “http:”, where others can read along. Ask BeeZilla to change it to “https:”.` });
  if (found.outside.length) out.push({ id: "made-outside", level: "look", link: library, title: "A page you made loads something from another site", says: `It is in ${named(found.outside)}. Whoever runs that site can change what your page does. Keep it only if you trust them, or ask BeeZilla to do without.` });
  const mine = skills.filter((s) => s.source === "yours" && pieces(s.text).some(holdsSecret)).length;
  if (mine) out.push({ id: "skill-secret", level: "fix", link: hive, title: `${count(mine, "skill")} of yours may hold a password or a key`, says: "Take it out: a skill is something you can hand to others." });
  const odd = skills.filter((s) => s.source !== "yours" && s.active && (parsed<unknown[]>(s.cautions)?.length ?? 0) > 0).length;
  if (odd) out.push({ id: "skill-cautions", level: "look", link: hive, title: `${count(odd, "skill")} from someone else ${odd === 1 ? "has" : "have"} a caution`, says: "Somebody else wrote it, and there are links, code or orders in it. Read it once more, and switch it off if you don't need it." });
  if (!out.length) {
    const any = skills.length || (await sql`SELECT 1 FROM buzzy_documents WHERE user_id = ${userId} LIMIT 1`).length;
    if (any) out.push({ id: "made", level: "fine", link: library, title: "What you made looks fine", says: "BeeZilla found no passwords, keys or unsafe links in your documents and skills." });
  }
  return out;
}

// ── the check ────────────────────────────────────────────────────────────

/** Look at everything, the worst first. It only reads. */
export async function lookOver(sql: Sql, userId: string, now = new Date(), env: Env = process.env): Promise<Finding[]> {
  const parts: Array<[string, () => Promise<Finding[]>]> = [
    ["what you share", () => whatOthersSee(sql, userId, now, env)],
    ["what you made", () => whatTheyMade(sql, userId)],
    ["keys written down in your flows, recipes, agents and jobs", () => keysWrittenDown(sql, userId)],
    ["your AI key", () => theirAi(sql, userId, now, env)],
    ["your keys and computers", () => whatGetsIn(sql, userId, now, env)],
    ["your team", () => theTeam(sql, userId, env)],
    ["what goes ahead without asking", () => withoutAsking(sql, userId)],
    ["your jobs", () => byItself(sql, userId)],
  ];
  const found: Finding[] = [], unread: string[] = [];
  for (const [what, look] of parts) {
    try { found.push(...(await look())); } catch (e) {
      unread.push(what);
      console.warn("[safety] a part couldn't be checked:", e instanceof Error ? e.message : e);
    }
  }
  if (unread.length) found.push({ id: "unread", level: "look", title: "Not everything could be checked", says: `BeeZilla couldn't read ${list(unread)}. Check again later.`, link: { label: "Safety check", href: APPROVALS + "#safety" } });
  return found.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
}
/** What came of it, in a sentence. */
export function inShort(found: Finding[]): string {
  const [fix, look] = [found.filter((f) => f.level === "fix").length, found.filter((f) => f.level === "look").length];
  const things = (n: number) => count(n, "thing");
  if (fix) return `${things(fix)} to fix${look ? `, and ${look} to look at` : ""}.`;
  return look ? `Nothing to fix. ${things(look)} to look at.` : "Nothing to fix.";
}

/** Do it now, and keep what it found. */
export async function checkNow(sql: Sql, userId: string, now = new Date(), env: Env = process.env): Promise<{ at: string; findings: Finding[] }> {
  const done = { at: now.toISOString(), findings: await lookOver(sql, userId, now, env) };
  await sql`
    INSERT INTO buzzy_advocate (user_id, checked_on, safety) VALUES (${userId}, ${done.at}::timestamptz::date, ${JSON.stringify(done)}::jsonb)
    ON CONFLICT (user_id) DO UPDATE SET checked_on = EXCLUDED.checked_on, safety = EXCLUDED.safety, updated_at = now()`;
  await tellWhat(sql, userId, "security_check", "Checked your set-up for safety. " + inShort(done.findings));
  return done;
}
export async function lastCheck(sql: Sql, userId: string): Promise<{ at: string; findings: Finding[] } | null> {
  const r = (await sql<{ safety: unknown }>`SELECT safety FROM buzzy_advocate WHERE user_id = ${userId} LIMIT 1`)[0];
  const last = parsed<{ at?: unknown; findings?: unknown }>(r?.safety);
  return last && typeof last.at === "string" && Array.isArray(last.findings) ? { at: last.at, findings: last.findings as Finding[] } : null;
}

// ── once a month, with a yes ─────────────────────────────────────────────

/**
 * Is it time to bring it up? Not at 0 or paused, not after a Never, and once a month whatever the answer was.
 * Not on the day they chose their share either: that day has enough questions in it.
 */
export async function safetyIsDue(sql: Sql, userId: string): Promise<boolean> {
  return (await sql`
    SELECT 1 FROM buzzy_advocate a WHERE a.user_id = ${userId} AND a.share > 0 AND NOT a.paused AND a.chosen_at <= now() - interval '1 day'
      AND (a.checked_on IS NULL OR a.checked_on <= CURRENT_DATE - ${EVERY_DAYS}::int)
      AND NOT EXISTS (SELECT 1 FROM buzzy_approval_rules r WHERE r.user_id = a.user_id AND r.category = 'security_check' AND r.rule = 'never')
      AND NOT EXISTS (SELECT 1 FROM buzzy_approvals q WHERE q.user_id = a.user_id AND q.category = 'security_check'
        AND q.created_at > now() - ${EVERY_DAYS}::int * interval '1 day')`).length > 0;
}
/** The advocate's round calls this, in Lockdown too. With a standing yes it is done at once; else it is asked. */
export async function safetyRound(sql: Sql, userId: string): Promise<"done" | "asked" | null> {
  if (!(await safetyIsDue(sql, userId))) return null;
  const { state } = await askFirst(sql, userId, {
    category: "security_check", title: "I'd like to do a safety check of your set-up. Is that all right?",
    why: "I look at what you share, what can get into your account, and what may happen without asking you. I only look: nothing leaves your account, and I change nothing. After a yes I do it once a month.",
    does: "safety.check", yes: "Yes, check it", dedupe: "safety.check",
  });
  return state === "approved" ? "done" : state === "waiting" ? "asked" : null;
}
whenApproved("safety.check", async (sql, userId) =>
  `${inShort((await checkNow(sql, userId)).findings)} You can read it in Privacy and approvals, under Safety check.`);

// ── the page's door ──────────────────────────────────────────────────────

async function view(sql: Sql, userId: string): Promise<Record<string, unknown>> {
  const last = await lastCheck(sql, userId);
  const { rules, upTo } = await standingAnswers(sql, userId);
  const says = decide(rules, upTo, "security_check", riskOf("security_check"));
  const a = (await sql<{ on: boolean }>`SELECT (share > 0 AND NOT paused) AS on FROM buzzy_advocate WHERE user_id = ${userId} LIMIT 1`)[0];
  return {
    ok: true, checkedAt: last?.at ?? null, says: last ? inShort(last.findings) : "", findings: last?.findings ?? [],
    rhythm: says === "refused" ? "BeeZilla never does this by itself: you said Never." : !a?.on ? "BeeZilla does this only when you press Check now."
      : says === "approved" ? "BeeZilla does this by itself, once a month." : "BeeZilla asks you about this once a month.",
  };
}
export const safetyRoute: PersonRoute = async (sql, userId, method) => {
  if (method === "GET") return reply(200, await view(sql, userId));
  if (method !== "POST") return wrongMethod("GET or POST");
  await checkNow(sql, userId);
  // The question about it is about nothing now.
  const asked = await sql<{ id: string }>`SELECT id FROM buzzy_approvals WHERE user_id = ${userId} AND category = 'security_check' AND status = 'waiting'`;
  await takeBack(sql, userId, asked.map((q) => q.id), "You did the check yourself, so there is nothing to answer any more.");
  return reply(200, await view(sql, userId));
};
