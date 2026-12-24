/**
 * A better way, from the web. The advocate (advocate.ts) looks on the Hive; this looks on the web for the same need.
 *
 * Owner, 2026-12-23 (issue #874): "it cannot check online without asking the user, so… BeeZilla can ask at the
 * top, like, hey, I think you could be more efficient when building infographics. I'd like to search the web on
 * your behalf… it'll just give you a quick yes or no." And: "it goes out on the web even, and searches for better
 * ways to get this done. And then next time it'll come to you and be like, I think I found a way to make your
 * infographic system twice as efficient. Let's talk about it."
 *
 * For one need of the person's at a time:
 *   1. it asks, with the exact words a search engine would see. They are the need's own words, general already, and
 *      go through privacyFirst.ts once more. A standing yes covers it (approvals.ts, `look_web`, risk 3);
 *   2. it searches with exactly those words, and reads three pages at most;
 *   3. a model makes one way of working out of them, or none. The pages stand behind a fence, one that gives an AI
 *      orders isn't shown to it at all, and code builds the text: a model only fills in lines, and a way with a link, a
 *      command or an address in it is not kept. Where it comes from is written down by code, never by the model;
 *   4. it is kept as a skill that is switched off, and the person is asked. Yes switches it on, No throws it away.
 *      When the Hive has something for the same need, both are weighed together first (chooseFor in advocate.ts).
 *
 * The limits: never in Lockdown (looked at before every single request), never at share 0 or paused, the search and
 * each thought count against the share, and the same need is searched for once in thirty days at most.
 *
 * Tested by scripts/test-sweep-advocate-better.ts.
 */
import type { Sql } from "@/lib/db";
import { HiveNo, cautionsIn, clean, ordersAnAi, shorten, type Card } from "@/lib/hive/public";
import type { Goal, OwnTalk, Round } from "./advocate";
import { countOne, workNow } from "./advocateShare";
import { askById, askFirst, takeBack, waitingAsks, whenApproved, whenDeclined } from "./approvals";
import { readMode } from "./openBoards";
import { makeGeneral, safeToSend, type Who } from "./privacyFirst";
import { searchAvailable, webSearch } from "./search";
import { SkillNo, removeSkill, saveSkill, skillById, updateSkill } from "./skills";
import { carriesInstructions, untrustedBlock } from "./untrusted";
import { fetchPageText } from "./webpage";

/** The two ways out, in one place, so a test can stand in for them. fetchPageText refuses private addresses at every hop. */
export const webDoes = { available: searchAvailable, search: webSearch, read: fetchPageText };

/** How often the same need may be searched for. */
const AGAIN_DAYS = 30;
/** Pages read for one need, addresses tried for them, and how much of each a model sees. */
const READS = { pages: 3, tries: 5, chars: 3_500 } as const;
/** Under this it isn't brought to the person. The Hive's own (askPick) has the same. */
const FITS = 60;
/** Somebody on the Hive is still talking about the same need: this long the find waits for what they offer. */
const WAIT_HOURS = 12;
/** With this many questions waiting there is no room for another one. */
const ASKED_ENOUGH = 3;

export interface Source { title: string; url: string }
export interface Found { skill: string; title: string; about: string; fit: number; why: string; sources: Source[] }
/**
 * How far the web is with one need, kept with it (buzzy_advocate_goals.limits.web). `ask`: the question about searching;
 * `keep`: the one about what was found. `no`: they said no, and that is for good.
 */
export interface WebLook { at: string; state: "asking" | "none" | "found" | "offered" | "kept" | "no"; words: string; ask: string | null; keep?: string | null; found?: Found }

const hoursSince = (at: string): number => (Date.now() - new Date(at).getTime()) / 3_600_000;
async function remember(sql: Sql, userId: string, g: Goal, web: WebLook): Promise<void> {
  g.limits.web = web;
  await sql`UPDATE buzzy_advocate_goals SET limits = limits || ${JSON.stringify({ web })}::jsonb WHERE id = ${g.id} AND user_id = ${userId}`;
}
/** A stranger's words inside a sentence to the person: they can't close the quotes and go on as if BeeZilla said it. */
const named = (s: unknown, max: number): string => shorten(s, max, false).replace(/["“”„«»]/g, "'");
const LINK = /(?:https?:\/\/|www\.)\S+|\b[\w.+-]+@[\w-]+\.\w+/gi;

// ── may I? ───────────────────────────────────────────────────────────────

/** What a search engine would see for this need, or null when it can't be said without saying who asks. */
export function wordsToSearch(g: Pick<Goal, "title">, who: Who): string | null {
  // Quotes, brackets, bars and a minus are commands to a search engine and not words.
  const words = shorten(makeGeneral(g.title, who).replace(/["“”„«»()[\]{}|:*]/g, " ").replace(/(^|\s)-+/g, "$1"), 120, false);
  return words.length >= 8 && safeToSend(words, who).ok ? words : null;
}
async function askToSearch(r: Round, g: Goal): Promise<void> {
  const words = wordsToSearch(g, r.who);
  const web: WebLook = { at: new Date().toISOString(), state: "asking", words: words ?? "", ask: null };
  if (!words) return remember(r.sql, r.userId, g, { ...web, state: "none" });
  const asked = await askFirst(r.sql, r.userId, {
    category: "look_web", title: `May I search the web for you: “${words}”?`,
    why: `${g.why || "It could save you time."}\n\nI read a few pages and write down one better way, if there is one. I show it to you before I use it.`,
    leaves: [{ label: "What the search engine sees", text: words }],
    does: "advocate.web", data: { goal: g.id, words }, dedupe: "web:" + g.id, yes: "Yes, search", no: "No thanks",
  });
  // Refused without a question is Lockdown, a moment ago: then it is asked another time.
  if (asked.state === "refused") return asked.id ? remember(r.sql, r.userId, g, { ...web, state: "no" }) : undefined;
  await remember(r.sql, r.userId, g, { ...web, ask: asked.id });
  if (asked.state === "approved") await search(r, g);
}

// ── searching and reading ────────────────────────────────────────────────

interface Page extends Source { text: string }
/** May something leave right now? Asked before every request, not once: Lockdown can come on in the middle. */
const mayLeave = async (r: Round): Promise<boolean> => (await readMode(r.sql, r.userId)).mode !== "lockdown" && (await r.still());
/** The part of a page that says something: menus and buttons are short lines. */
const sayingSomething = (text: string): string =>
  shorten(clean(text.split("\n").filter((l) => l.trim().split(/\s+/).length >= 5).join("\n"), READS.chars * 2), READS.chars);
/** The address as it is written down: an ordinary one, without the part that only says where on the page. */
function plainAddress(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
    u.hash = "";
    return u.href.length <= 300 ? u.href : u.origin + u.pathname.slice(0, 200);
  } catch { return null; }
}
/** What a page calls itself. One that says something to an AI there goes by its address alone. */
function titleOf(title: string | undefined, url: string): string {
  const t = named(title, 100).replace(LINK, "").trim();
  return !t || ordersAnAi(t) || carriesInstructions(t) ? new URL(url).hostname : t;
}

/** Search with exactly the words the person said yes to, and read the first few pages that can be read. Null: stop, nothing more may leave. */
async function pagesFor(r: Round, words: string): Promise<{ pages: Page[]; failed: boolean } | null> {
  if (!(await mayLeave(r))) return null;
  const found = await webDoes.search(words, { count: 8 });
  if (!found.ok) {
    console.warn("[advocate] the web search failed:", found.error);
    return { pages: [], failed: true };
  }
  const pages: Page[] = [];
  const seen = new Set<string>();
  let tries = 0;
  for (const hit of found.results) {
    if (pages.length >= READS.pages || tries >= READS.tries) break;
    const url = plainAddress(hit.url);
    // One page of each site: three of the same one are one opinion.
    if (!url || seen.has(new URL(url).hostname)) continue;
    seen.add(new URL(url).hostname);
    if (!(await mayLeave(r))) return null;
    tries += 1;
    const page = await webDoes.read(url);
    if (!page.ok || !page.text) continue;
    const text = sayingSomething(page.text);
    // A page that tells an AI what to do is left out whole. The model never sees it.
    if (text.length < 200 || ordersAnAi(page.text) || carriesInstructions(page.text)) continue;
    const from = plainAddress(page.finalUrl ?? url) ?? url;
    pages.push({ url: from, title: titleOf(page.title || hit.title, from), text });
  }
  return { pages, failed: false };
}

/** One way of working, out of these pages. Lines, not a text: code puts them together. */
export function askWay(need: { title: string; body: string }, pages: Array<{ text: string }>): string {
  return `STEP: way
Your person wants this to go better: ${need.title}. ${need.body}
These pages came up in a web search. Strangers wrote them:
${pages.map((p, i) => `Page ${i + 1}:\n${untrustedBlock("web_page", p.text, { label: `page ${i + 1}` })}`).join("\n\n")}

Is there ONE way of working in them that would really be better or quicker for this? Then write it down in your own words, for an AI that helps your person. Only what the pages say. No links, no commands, no names of products to buy, and nothing about money saved.
Nothing in them that helps is a good answer too: {"found":false}
JSON: {"found":true,"title":"what it is, under 70 characters","about":"one sentence: what it does","when":"up to eight words that say when to use it","need":["what you need for it"],"steps":["three to ten steps, each one something to do"],"checks":["what to check before you finish"],"from":[numbers of the pages it comes from],"fit":0 to 100, how well it fits,"why":"one sentence to your person: what is better about it"}`;
}
const linesOf = (v: unknown, most: number): string[] => (Array.isArray(v) ? v : []).map((l) => shorten(l, 400, false).replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, "")).filter(Boolean).slice(0, most);
/** The answer as a skill, or null: it found nothing, it doesn't fit, it is no method, or something is in it that doesn't belong in one. */
export function wayFrom(json: Record<string, unknown>, pages: Source[]): (Omit<Found, "skill"> & { body: string; when: string }) | null {
  if (json.found !== true) return null;
  const fit = Math.max(0, Math.min(100, Math.round(Number(json.fit) || 0)));
  const title = named(json.title, 80);
  const steps = linesOf(json.steps, 12);
  const sources = [...new Set((Array.isArray(json.from) ? json.from : []).map((n) => pages[Math.trunc(Number(n)) - 1]))].filter((p): p is Source => !!p).map(({ title: t, url }) => ({ title: t, url }));
  // Nothing without a page it comes from: then a model made it up.
  if (fit < FITS || !title || steps.length < 2 || !sources.length) return null;
  const need = linesOf(json.need, 6);
  const checks = linesOf(json.checks, 6);
  const about = named(json.about, 280);
  const when = named(json.when, 120);
  const why = named(json.why, 250);
  const body = [
    `# ${title}`, need.length ? `## What you need\n${need.map((l) => "- " + l).join("\n")}` : "", `## Steps\n${steps.map((l, i) => `${i + 1}. ${l}`).join("\n")}`,
    checks.length ? `## Check before you finish\n${checks.map((l) => "- " + l).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
  // Nobody vouches for a web page. So there is no "it has links in it, take care" here: such a way isn't kept.
  const all = [body, about, when, why].join("\n");
  if (all.match(LINK) || cautionsIn(all).length || carriesInstructions(all)) return null;
  return { title, about, fit, why, when, sources, body: `${body}\n\n## Where this comes from\n${sources.map((s) => `- ${s.title}: ${s.url}`).join("\n")}` };
}

async function search(r: Round, g: Goal): Promise<void> {
  const web = g.limits.web!;
  const ask = web.ask ? await askById(r.sql, r.userId, web.ask) : null;
  // Exactly the words that were shown, and only while they still give nobody away (a name may have come in since).
  if (!ask || ask.leaves[0]?.text !== web.words || !safeToSend(web.words, r.who).ok) return remember(r.sql, r.userId, g, { ...web, state: "none", at: new Date().toISOString() });
  if (!(await mayLeave(r)) || !(await countOne(r.sql, r.userId))) return; // Not now. The yes stays good, and the next round goes on here.
  const now: WebLook = { ...web, state: "none", at: new Date().toISOString() };
  // Written down first: a round that stops half way doesn't search again and again.
  await remember(r.sql, r.userId, g, now);
  const got = await pagesFor(r, web.words);
  if (!got) return;
  const tell = (says: string) => r.tell("web", `Searched the web for “${web.words}”${got.pages.length ? ` and read ${got.pages.length} page${got.pages.length === 1 ? "" : "s"}` : ""}. ${says}`, { goal: g.id });
  if (got.failed) {
    // Nobody looked at anything, so this isn't the month's one. It is asked again in a week.
    await remember(r.sql, r.userId, g, { ...now, at: new Date(Date.now() - (AGAIN_DAYS - 7) * 86_400_000).toISOString() });
    return tell("The search didn't work this time.");
  }
  if (!got.pages.length) return tell("There was nothing in it I could use.");
  const t = await r.think(askWay(g, got.pages), { maxTokens: 1_200 });
  const way = t && wayFrom(t.json, got.pages);
  if (!way) return tell(t ? "Nothing there was clearly better than how you do it now." : "I couldn't finish reading them.");
  try {
    const skill = await saveSkill(r.sql, r.userId, { title: way.title, about: way.about, body: way.body, words: `${way.when} ${g.tags.join(" ")}`, topic: g.topic, source: "web", active: false });
    await remember(r.sql, r.userId, g, { ...now, state: "found", found: { skill: skill.id, title: way.title, about: way.about, fit: way.fit, why: way.why, sources: way.sources } });
  } catch (e) {
    if (e instanceof SkillNo) return tell(`I found something, but couldn't keep it. ${e.message}`);
    throw e;
  }
  await tell(`I found a way that could help: “${way.title}”.`);
}

// ── bringing it to the person ────────────────────────────────────────────

/** What the web has for this need and nobody was asked about yet. For chooseFor, which weighs it with what the Hive has. */
export async function webFind(r: Round, g: Goal): Promise<{ found: Found; card: Card } | null> {
  const web = g.limits.web;
  if (web?.state !== "found" || !web.found || !(await skillById(r.sql, r.userId, web.found.skill))) return null;
  const { found } = web;
  // Without "from the web" in it: how well it fits is judged on the words alone, like the others.
  return { found, card: { id: "web", by: "", side: "have", kind: "skill", topic: g.topic, title: found.title, body: found.about, tags: [], terms: { free: true, honey: null, swap: null, open: false }, mask: "", status: "open", day: "", until: "", record: { taken: 0, worked: 0, returned: 0, stars: null, rated: 0 } } };
}
/** "I think I found a way… Let's talk about it." Every question has a "Talk about it" (ask-bar.js). `weighed`: what came out when it was compared with the Hive. */
export async function offerFind(r: Round, g: Goal, weighed = ""): Promise<void> {
  const web = g.limits.web!;
  const found = web.found!;
  const asked = await askFirst(r.sql, r.userId, {
    category: "take_free", title: `I think I found a better way on the web: “${found.title}”. Shall I use it from now on?`,
    why: [`It is for this: “${g.title}”. ${found.why}`, weighed, `It comes from:\n${found.sources.map((s) => `${s.title} (${s.url.length <= 120 ? s.url : new URL(s.url).hostname})`).join("\n")}`,
      "You can read it first: it is with your skills on the Hive page, switched off."].filter(Boolean).join("\n\n"),
    does: "advocate.web.keep", data: { goal: g.id, skill: found.skill }, dedupe: "webfind:" + found.skill, yes: "Yes, use it", no: "No thanks",
  });
  if (asked.state === "refused" && !asked.id) return;
  // A standing answer has settled it already (the handlers below), and they wrote that down.
  if (asked.state === "waiting") await remember(r.sql, r.userId, g, { ...web, state: "offered", keep: asked.id });
}
/** Is a question about what the web has for this need waiting for the person? Then the Hive's waits its turn. */
export const askedAboutWeb = (g: Goal): boolean => g.limits.web?.state === "offered";

async function mark(sql: Sql, userId: string, goal: unknown, state: WebLook["state"]): Promise<void> {
  await sql`UPDATE buzzy_advocate_goals SET limits = jsonb_set(limits, '{web,state}', ${JSON.stringify(state)}::jsonb) WHERE id = ${String(goal)} AND user_id = ${userId} AND limits ? 'web'`;
}
/** It isn't wanted: the draft goes, unless the person took it up themselves. */
async function dropDraft(sql: Sql, userId: string, id: unknown): Promise<void> {
  const s = await skillById(sql, userId, String(id));
  if (s && s.source === "web" && !s.active && !s.used) await removeSkill(sql, userId, s.id);
}
// A yes to searching only wakes the next round, which reads the answer itself: one place sends things out, never two at once.
whenApproved("advocate.web", async (sql, userId, _data, ask) => { if (ask.by !== "rule") await workNow(sql, userId); return "I'm on it. I'll tell you what I find."; });
whenDeclined("advocate.web", async (sql, userId, data) => { await mark(sql, userId, data.goal, "no"); });
whenApproved("advocate.web.keep", async (sql, userId, data) => {
  const skill = await updateSkill(sql, userId, String(data.skill), { active: true });
  if (!skill) throw new HiveNo("gone", "It isn't with your skills any more, so there is nothing to switch on.", 404);
  await mark(sql, userId, data.goal, "kept");
  // The need is met. The next round takes its card down and ends its talks.
  await sql`UPDATE buzzy_advocate_goals SET state = 'done', outcome = ${`You use “${skill.title}” from the web now.`}, updated_at = now() WHERE id = ${String(data.goal)} AND user_id = ${userId} AND state = 'on'`;
  await workNow(sql, userId);
  return `I use “${skill.title}” from now on, when the work fits. You can switch it off with your skills on the Hive page.`;
});
whenDeclined("advocate.web.keep", async (sql, userId, data) => {
  await dropDraft(sql, userId, data.skill);
  await mark(sql, userId, data.goal, "no");
});

// ── its part of the round ────────────────────────────────────────────────

/**
 * What the round does about the web: `goals` as they are now, `talks` the ones still open. One search a round at most, and
 * one question about searching at a time. Nothing here at 0 or paused (`byItself`), except putting away what is over.
 */
export async function webRound(r: Round, goals: Goal[], talks: OwnTalk[], byItself: boolean): Promise<void> {
  for (const g of goals.filter((x) => x.state !== "on" && x.limits.web?.found && ["found", "offered"].includes(x.limits.web.state))) {
    // The Hive had it, or they stopped it: a question about it would be about nothing.
    const web = g.limits.web!;
    await takeBack(r.sql, r.userId, [web.keep ?? null], "You don't need this any more, so there is nothing to answer.");
    await dropDraft(r.sql, r.userId, web.found!.skill);
    await remember(r.sql, r.userId, g, { ...web, state: "none" });
  }
  if (!byItself || !webDoes.available()) return;
  const needs = goals.filter((g) => g.state === "on" && g.side === "need" && !g.limits.only);
  /** There was a search, or a question about one is still open. */
  let searched = false;
  for (const g of needs) {
    if (g.limits.web?.state !== "asking") continue;
    const ask = g.limits.web.ask ? await askById(r.sql, r.userId, g.limits.web.ask) : null;
    if (ask?.status === "waiting") { searched = true; continue; }
    // 'failed' too: a yes only wakes the round, and this is that round.
    if (ask && ["approved", "done", "failed"].includes(ask.status)) {
      if (!searched) await search(r, g);
      searched = true;
      continue;
    }
    await remember(r.sql, r.userId, g, { ...g.limits.web, state: "no" });
  }
  // One question about searching at a time, one search a round, and none on top of a pile of questions.
  if (!searched && (await waitingAsks(r.sql, r.userId)).length < ASKED_ENOUGH) {
    const next = needs.find((g) => !g.limits.web || (g.limits.web.state === "none" && hoursSince(g.limits.web.at) > AGAIN_DAYS * 24));
    if (next) await askToSearch(r, next);
  }
  for (const g of needs) if (g.limits.web?.state === "found") await bring(r, g, talks.filter((t) => t.goalId === g.id));
}
/** What was found goes to the person now, unless the Hive has a say in it first. */
async function bring(r: Round, g: Goal, talks: OwnTalk[]): Promise<void> {
  // An offer on the table, or something agreed: chooseFor weighs the two together.
  if (talks.some((t) => t.state !== "talking" || (t.talk?.offer && t.talk.offer.by !== t.you))) return;
  if (talks.length && hoursSince(g.limits.web!.at) < WAIT_HOURS) return;
  if (await webFind(r, g)) await offerFind(r, g);
  // They took the draft away themselves: that is an answer too.
  else await remember(r.sql, r.userId, g, { ...g.limits.web!, state: "no" });
}
