/**
 * When the Hive has nothing that fits: BeeZilla asks if it may search the web for a better way, reads what
 * comes up, writes it down as a method and brings it to the person (issue #874).
 *
 * Owner, 2026-12-23: "it cannot check online without asking the user… I think you could be more efficient
 * when building infographics. I'd like to search the web on your behalf… it'll just give you a quick yes or
 * no." And then: "next time it'll come to you and be like, I think I found a way to make your infographic
 * system twice as efficient. Let's talk about it."
 *
 * So there are two questions: may these exact words go to a search engine, and shall BeeZilla use what came
 * of it. What a page says is data: it becomes a method in BeeZilla's own words with where it comes from under
 * it, it goes through the same check as anything from the Hive, and it is off until the person says yes.
 * Nobody vouches for a web page, so more is left behind than with something from the Hive: a page that gives an
 * AI orders is never shown to a model, and a method with a link, code or an order in it isn't kept.
 *
 * Lockdown is looked at before every single request, because it can come on in the middle. For an idea of
 * BeeZilla's own the search counts against the share, like a thought.
 */
import { cautionsIn, clean, ordersAnAi, shorten } from "@/lib/hive/public";
import type { Sql } from "@/lib/db";
import type { Goal } from "./advocate";
import { countOne } from "./advocateShare";
import { askById, askFirst, takeBack, waitingAsks } from "./approvals";
import { askCheck, askWay, forThem, isTrue, outOf100, type About } from "./advocateWords";
import { readMode } from "./openBoards";
import { searchAvailable, webSearch, type SearchHit } from "./search";
import { SKILL_LIMITS, removeSkill, saveSkill, skillById, updateSkill } from "./skills";
import { carriesInstructions } from "./untrusted";
import { fetchPageText } from "./webpage";

/** How far a goal is with the web. It stands in the goal's limits, so it goes where the goal goes. */
export interface OnTheWeb {
  /** asking: may I search? found: shall I use this? over: that was it, for this goal. */
  state: "asking" | "found" | "over";
  ask: string | null;
  /** The exact words the person said yes to. */
  words: string;
  skill?: string;
  /** Days it was tried without an answer from the search or a model, and the last one. */
  tries?: number;
  day?: string;
}

/** The search and the reader, in one place, so a test can answer for the whole web. */
export const theWeb = { on: searchAvailable, search: webSearch, read: fetchPageText };

/** What this needs of the round it runs in (advocate.ts). */
interface Helper {
  readonly sql: Sql;
  readonly userId: string;
  think(user: string, more?: { asked?: boolean; maxTokens?: number; plain?: boolean }): Promise<{ text: string; json: Record<string, unknown> } | null>;
  sayable(text: string, max: number, how?: { asked?: boolean }): Promise<string | null>;
  still(): Promise<boolean>;
  goesOn(g: Goal): Promise<boolean>;
  tell(what: string, says: string, at?: { goal?: string | null }): Promise<void>;
  setGoal(id: string, change: { limits: string }): Promise<unknown>;
}

const PAGES = 3;
const A_PAGE = 3000;
const TRIES = 3;
/** Below this the check says it wouldn't really help. The person's own way of working has to be worth changing. */
const WORTH_IT = 55;
/** With this many questions waiting there is no room for another one. */
const ASKED_ENOUGH = 3;
const siteOf = (url: string): string => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
/** May something leave for this right now? Not in Lockdown, and not when they pressed Stop meanwhile. */
const mayLeave = async (r: Helper, g: Goal): Promise<boolean> => (await readMode(r.sql, r.userId)).mode !== "lockdown" && (await r.goesOn(g)) && (await r.still());
/** The words as words: quotes, brackets, bars, colons and a minus are commands to a search engine. */
export const plainWords = (words: string): string => words.replace(/["“”„«»()[\]{}|:*]/g, " ").replace(/(^|\s)-+/g, "$1").replace(/\s+/g, " ").trim();
/** An ordinary address, without the part that only says where on the page. Null for one with a login in it, or that isn't the web. */
function plainAddress(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
    u.hash = "";
    return u.href.length <= 300 ? u.href : u.origin + u.pathname.slice(0, 200);
  } catch { return null; }
}
/** What tries to tell an AI what to do. */
const givesOrders = (text: string): boolean => ordersAnAi(text) || carriesInstructions(text);
const saidYes = (status: string | undefined): boolean => status === "approved" || status === "done" || status === "failed";

/** The part of a page that is about it: of a long one, the stretch where most of the words come up. */
export function partAbout(text: string, words: string, most = A_PAGE): string {
  if (text.length <= most) return text;
  const want = [...new Set(words.toLowerCase().match(/\p{L}{4,}/gu) ?? [])];
  let best = 0, bestScore = -1;
  for (let at = 0; at < Math.min(text.length, 200_000); at += most / 2) {
    const here = text.slice(at, at + most).toLowerCase();
    const score = want.filter((w) => here.includes(w)).length;
    if (score > bestScore) { best = at; bestScore = score; }
  }
  return text.slice(best, best + most);
}

/** The best pages there are for it, read, one of each site: three of the same one are one opinion. Side by side: one that is slow holds up nobody. */
async function readBest(r: Helper, g: Goal, hits: SearchHit[], words: string): Promise<Array<{ title: string; url: string; text: string }>> {
  const sites = new Set<string>();
  const urls: Array<{ url: string; title: string }> = [];
  for (const h of hits) {
    const url = plainAddress(h.url);
    if (!url || sites.has(siteOf(url))) continue;
    sites.add(siteOf(url));
    urls.push({ url, title: h.title });
  }
  const read = await Promise.all(urls.slice(0, PAGES * 2).map(async (h) => {
    if (!(await mayLeave(r, g))) return null;
    const p = await theWeb.read(h.url).catch(() => null);
    const text = p?.ok ? clean(p.text ?? "", 400_000) : "";
    // One that tells an AI what to do is left out whole. No model ever sees it.
    if (text.length < 400 || givesOrders(text)) return null;
    const url = plainAddress(p?.finalUrl ?? h.url) ?? h.url;
    const title = shorten(h.title || p?.title || "", 120, false);
    return { title: title && !givesOrders(title) ? title : siteOf(url), url, text: partAbout(text, words) };
  }));
  return read.filter((p) => p !== null).slice(0, PAGES);
}

/** The method out of an answer: its name, and the rest. Null when the pages held nothing. */
export function wayFrom(answer: string): { title: string; body: string } | null {
  const text = clean(answer.replace(/^\s*```(?:markdown|md)?\s*\n|\n\s*```\s*$/g, ""), SKILL_LIMITS.body);
  if (text.length < 120 || /^\W*nothing\b/i.test(text)) return null;
  const head = /^#\s+(.+)$/m.exec(text);
  const title = shorten((head?.[1] ?? "").replace(/[*_`"“”]/g, ""), SKILL_LIMITS.title, false);
  const body = head ? (text.slice(0, head.index) + text.slice(head.index + head[0].length)).trim() : text;
  return title && body.length >= 120 ? { title, body } : null;
}

/**
 * One step further with the web, for something the person needs. `busy`: somebody on the Hive is being talked
 * to about it, so there is nothing to ask yet. Returns what it came to when the need is met, and null otherwise.
 */
export async function lookOnTheWeb(r: Helper, g: Goal, about: About, busy: boolean): Promise<string | null> {
  const keep = async (w: OnTheWeb): Promise<null> => { g.limits = { ...g.limits, web: w }; await r.setGoal(g.id, { limits: JSON.stringify(g.limits) }); return null; };
  const at = { goal: g.id }, how = { asked: g.fromYou };
  let w = g.limits.web;
  if (w?.state === "over") return null;

  if (!w) {
    // The Hive comes first: only once BeeZilla looked there, and while it talks to nobody about it.
    if (busy || !g.lookedAt || !theWeb.on()) return null;
    // One question about searching at a time, and none on top of a pile of others.
    const open = await waitingAsks(r.sql, r.userId);
    if (open.length >= ASKED_ENOUGH || open.some((a) => a.category === "look_web")) return null;
    const words = await r.sayable(plainWords(shorten(g.limits.search || g.title, 120, false)), 120, how);
    if (!words) return keep({ state: "over", ask: null, words: "" });
    const asked = await askFirst(r.sql, r.userId, {
      category: "look_web", title: `May I search the web for this: “${g.title}”?`,
      why: "I found nothing on the Hive that fits so far. I would read the best few pages, write down what helps, and ask you before I use it.",
      leaves: [{ label: "What the search engine would see", text: words }],
      does: "advocate.go", data: { goal: g.id }, dedupe: "web:" + g.id, yes: "Yes, search", no: "No thanks",
    });
    // Refused without a question is Lockdown, a moment ago: then it is asked later.
    if (asked.state === "refused") return asked.id ? keep({ state: "over", ask: asked.id, words }) : null;
    w = { state: "asking", ask: asked.id, words };
    await keep(w);
  }

  const ask = w.ask ? await askById(r.sql, r.userId, w.ask) : null;
  if (w.state === "asking") {
    if (ask?.status === "waiting") return null;
    if (!saidYes(ask?.status)) return keep({ ...w, state: "over" });
    return search(r, g, about, w, keep);
  }

  // Found: it is there, switched off. Switching it on themselves is a yes too, and deleting it a no.
  const skill = w.skill ? await skillById(r.sql, r.userId, w.skill) : null;
  if (skill && !skill.active && ask?.status === "waiting") return null;
  if (skill && (skill.active || saidYes(ask?.status))) {
    if (!skill.active) await updateSkill(r.sql, r.userId, skill.id, { active: true });
    await takeBack(r.sql, r.userId, [w.ask], "You switched it on yourself.");
    await keep({ ...w, state: "over" });
    await r.tell("got_web", `You have “${skill.title}” now, from the web. I'll use it the next time it fits.`, at);
    return `You have “${skill.title}” now. BeeZilla uses it the next time the work fits.`;
  }
  if (skill) await removeSkill(r.sql, r.userId, skill.id);
  await takeBack(r.sql, r.userId, [w.ask], "You deleted it.");
  return keep({ ...w, state: "over" });
}

async function search(r: Helper, g: Goal, about: About, w: OnTheWeb, keep: (w: OnTheWeb) => Promise<null>): Promise<string | null> {
  const at = { goal: g.id }, how = { asked: g.fromYou };
  const today = new Date().toISOString().slice(0, 10);
  // Without an answer it tries again the next day, a few times: a search engine that is down, or no AI use left today.
  if (w.day === today) return null;
  // Not now: Lockdown, or the share has no room. The yes stays good, and a later round goes on here.
  if (!(await mayLeave(r, g)) || (!g.fromYou && !(await countOne(r.sql, r.userId)))) return null;
  const tries = (w.tries ?? 0) + 1;
  w = { ...w, tries, day: today };
  await keep(w);
  const over = async (says: string): Promise<null> => { await keep({ ...w, state: "over" }); await r.tell("searched_web", says, at); return null; };
  const later = async (): Promise<null> => (tries >= TRIES ? over(`Searched the web for “${w.words}”, but couldn't get an answer.`) : null);

  const found = await theWeb.search(w.words, { count: PAGES * 2 });
  if (!found.ok) return later();
  const pages = await readBest(r, g, found.results, `${w.words} ${g.title} ${g.body}`);
  if (!(await mayLeave(r, g))) return null;
  if (!pages.length) return over(`Searched the web for “${w.words}”. There was nothing I could read.`);
  const t = await r.think(askWay(about, pages), { ...how, maxTokens: 1000, plain: true });
  // Stopped while it read: nothing is kept, and nothing is said or asked about it.
  if (!(await r.goesOn(g))) return null;
  if (!t) return later();
  const way = wayFrom(t.text);
  if (!way) return over(`Searched the web for “${w.words}”. I found nothing better than what you do now.`);
  // Code comes first: what it won't take in, no model gets to talk itself into.
  const cautions = cautionsIn(way.body);
  if (cautions.length || givesOrders(`${way.title}\n${way.body}`)) return over(`Searched the web for “${w.words}”. What I found wasn't safe to use, so I left it there.`);
  const v = await r.think(askCheck(about, way, cautions), { ...how, maxTokens: 400 });
  if (!(await r.goesOn(g))) return null;
  if (!v) return later();
  if (!isTrue(v.json.safe)) return over(`Searched the web for “${w.words}”. What I found wasn't safe to use, so I left it there.`);
  if (outOf100(v.json.good) < WORTH_IT) return over(`Searched the web for “${w.words}”. I found nothing better than what you do now.`);

  const sites = [...new Set(pages.map((p) => siteOf(p.url)).filter(Boolean))];
  const from = "\n\n## Where it comes from\n" + pages.map((p) => `- ${p.title.replace(/[[\]\n]/g, " ").trim()}: ${p.url}`).join("\n");
  let skill;
  try {
    skill = await saveSkill(r.sql, r.userId, {
      title: way.title, about: forThem(shorten(v.json.about, 280, false)) || g.title, body: shorten(way.body, SKILL_LIMITS.body - from.length) + from, source: "web", topic: g.topic,
      words: [shorten(v.json.words, 120, false), ...g.tags].join(" "), cautions, active: false,
    });
  } catch (e) {
    if ((e as { code?: unknown }).code !== "full") throw e;
    return over(`Found a way on the web to do “${g.title}” better, but there was no room for it. ${(e as Error).message}`);
  }
  const named = way.title.replace(/["“”„«»]/g, "'");
  const asked = await askFirst(r.sql, r.userId, {
    category: "take_free", title: `I found a better way on the web: “${named}”. Shall I use it from now on?`,
    why: [forThem(shorten(v.json.why, 300, false)), `I put it together from ${sites.join(", ")}, in my own words. You can read all of it on the Hive page, under Your skills. It stays off until you say yes.`].filter(Boolean).join("\n\n"),
    does: "advocate.go", data: { goal: g.id }, dedupe: "webway:" + g.id, yes: "Yes, use it", no: "No thanks",
  });
  if (asked.state === "refused") {
    await removeSkill(r.sql, r.userId, skill.id);
    return keep({ ...w, state: "over", ask: asked.id || w.ask });
  }
  await r.tell("found_web", `Searched the web for “${w.words}” and wrote down a way that fits: “${named}”.`, at);
  await keep({ ...w, state: "found", ask: asked.id, skill: skill.id });
  // A standing yes: then it is theirs right away.
  return asked.state === "approved" ? lookOnTheWeb(r, g, about, false) : null;
}

/** The goal is over some other way: what was asked about the web is about nothing now, and what waited switched off goes. */
export async function endWeb(sql: Sql, userId: string, g: Goal, why: string): Promise<void> {
  const w = g.limits.web;
  if (!w || w.state === "over") return;
  await takeBack(sql, userId, [w.ask], why);
  const skill = w.skill ? await skillById(sql, userId, w.skill) : null;
  if (skill && !skill.active && !skill.used) await removeSkill(sql, userId, skill.id);
}
