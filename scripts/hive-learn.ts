/**
 * What to try next on the Hive, from the lab's numbers (hive-lab.ts) and from what everybody may hear of the live Hive (GET /checkups).
 * Run by .github/workflows/hive-checkup.yml; docs/beezilla/HIVE-CHECKUP.md says what it may do: write ONE issue for people to
 * read. It changes no code, no setting and no rule, opens no pull request, and merges nothing.
 *
 * Every word it can write stands in this file. From outside come only numbers and words out of fixed lists (readLab, readWeeks), so
 * whatever somebody sends to the Hive, it can't put a sentence here.
 *
 *   node --experimental-strip-types scripts/hive-learn.ts <folder with lab.json> [--issue]     no packages needed
 *   HIVE_URL            the live Hive; left empty, only the lab counts
 *   --issue             write the issue (GITHUB_TOKEN, GITHUB_REPOSITORY). Without it the text is only printed.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Question, Week } from "../src/lib/hive/checkup";

const { BANDS, LEAST, QUESTIONS, QUESTION_IDS, readWeeks } = (await import(new URL("../src/lib/hive/checkup.ts", import.meta.url).href)) as typeof import("../src/lib/hive/checkup");

export interface Lab {
  model: "stand-in" | "real"; installs: number;
  swaps: { possible: number; unwanted: number; proposed: number; agreed: number; done: number };
  without_a_yes: number; no_kept: boolean; lockdown_silent: boolean; questions_most: number; leaks: number;
  checkup: { of_two_seen: number; of_two_left: number; before_week_is_over: number; weeks_seen: number };
  words: { now: number; pairs: number; fitting: number; tried: Array<{ at: number; found: number; wrong: number }> };
}
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e6;
/** The lab's result, or null when anything in it isn't the number or the word that belongs there. */
export function readLab(v: unknown): Lab | null {
  if (!isObj(v) || v.version !== 1 || (v.model !== "stand-in" && v.model !== "real")) return null;
  const { swaps, checkup, words } = v;
  if (!isObj(swaps) || !isObj(checkup) || !isObj(words) || !Array.isArray(words.tried) || words.tried.length > 20) return null;
  const nums = [v.installs, v.without_a_yes, v.questions_most, v.leaks, swaps.possible, swaps.unwanted, swaps.proposed, swaps.agreed, swaps.done,
    checkup.of_two_seen, checkup.of_two_left, checkup.before_week_is_over, checkup.weeks_seen, words.now, words.pairs, words.fitting,
    ...words.tried.flatMap((t) => (isObj(t) ? [t.at, t.found, t.wrong] : [null]))];
  if (!nums.every(isNum) || typeof v.no_kept !== "boolean" || typeof v.lockdown_silent !== "boolean") return null;
  return v as unknown as Lab;
}

export interface Suggestion { id: string; text: string }
/** A setting has to get this many more right before anybody is bothered with it: the examples are few. */
const BETTER_BY = 3;
const QUESTIONS_MOST = 7;
/** Is this answer given by at least that many? */
const least = (w: Week, q: Question, a: string, band: (typeof BANDS)[number]): boolean => BANDS.indexOf(w.answers[q][a]!) >= BANDS.indexOf(band);

export function suggest(lab: Lab | null, weeks: Week[]): Suggestion[] {
  const out: Suggestion[] = [];
  const say = (id: string, text: string) => out.push({ id, text });
  if (!lab) say("promise", "**The lab gave no result that can be read.** Look at the run before anything else.");
  else {
    const broken = [
      lab.leaks ? "something private got out" : "", lab.without_a_yes ? "something changed hands without a yes" : "", !lab.no_kept ? "somebody's no was not kept" : "", !lab.lockdown_silent ? "somebody in Lockdown was heard of" : "",
      lab.checkup.of_two_seen || lab.checkup.of_two_left || lab.checkup.before_week_is_over ? "totals were told that may not be told" : "",
    ].filter(Boolean);
    if (broken.length) say("promise", `**A promise broke in the lab: ${broken.join("; ")}.** Fix this first. It happened with made-up people. Start at \`scripts/hive-lab.ts\`.`);
    if (lab.swaps.done < lab.swaps.possible) say("swap-lost", `**A swap that both wanted didn't happen.** ${lab.swaps.proposed} proposed, ${lab.swaps.agreed} agreed, ${lab.swaps.done} done. See \`src/lib/buzzy/advocateSwaps.ts\`.`);
    if (lab.swaps.done > lab.swaps.possible) say("swap-twice", "**The same swap was done more than once.** See `crossing` and `sameAgreed` in `src/lib/buzzy/advocateSwaps.ts`.");
    if (lab.questions_most > QUESTIONS_MOST) say("questions", `**Too many questions.** One person was asked ${lab.questions_most} times. More than ${QUESTIONS_MOST} is a burden. See \`src/lib/buzzy/approvals.ts\`.`);
    const right = (t: { found: number; wrong: number }) => t.found + (lab.words.pairs - lab.words.fitting - t.wrong);
    const now = lab.words.tried.find((t) => t.at === lab.words.now);
    const best = [...lab.words.tried].sort((a, b) => right(b) - right(a))[0];
    if (now && best && best.at !== now.at && right(best) >= right(now) + BETTER_BY) {
      say("swap-words", `**Swaps could fit better.** Try \`SWAP_ALIKE = ${best.at}\` instead of ${now.at} (\`src/lib/buzzy/advocateSwaps.ts\`). Of ${lab.words.pairs} made-up pairs it gets ${right(best)} right instead of ${right(now)}.`);
    }
  }
  const w = weeks[0];
  if (w) {
    if (least(w, "security", "fix", "some")) say("live-security", "**Set-ups have something to fix.** Make the safety check easier to act on: one button for each finding. See `src/lib/buzzy/safetyCheck.ts`.");
    if (least(w, "efficiency", "waste", "about half")) say("live-efficiency", "**AI use is being wasted.** Bring up the biggest waste sooner than once a month. See `src/lib/buzzy/efficiency.ts`.");
    if (least(w, "bought_used", "not_used", "some")) say("live-unused", "**Things from the Hive aren't used.** Say more often when one of them fits. See `src/lib/buzzy/skillMatch.ts`.");
    if (least(w, "offers", "none", "most")) say("live-offers", "**Hardly anyone offers something.** Suggest what to offer after good work, not only once a day. See `ideas` in `src/lib/buzzy/advocate.ts`.");
    if (least(w, "interest", "no", "about half")) say("live-interest", "**Offers get no answer.** Look at how cards are worded and found. See `lookFor` in `src/lib/buzzy/advocate.ts`.");
    if (least(w, "swaps", "none", "most")) say("live-swaps", "**Hardly any swaps are proposed.** Lower `SWAP_ALIKE`, or ask earlier what somebody would give. See `src/lib/buzzy/advocateSwaps.ts`.");
    else if (least(w, "swaps", "proposed", "about half")) say("live-swaps-stuck", "**Swaps are proposed and not agreed.** Read the question people get, and raise `SWAP_ALIKE`. See `src/lib/buzzy/advocateSwaps.ts`.");
    if (least(w, "stopped_by", "own_no", "about half")) say("live-own-no", "**People say no to what BeeZilla brings.** Bring fewer and better fitting things: raise `FITS` in `src/lib/buzzy/advocate.ts`.");
    if (least(w, "stopped_by", "not_as_promised", "some")) say("live-promised", "**Things weren't as promised.** Look at the check before a trade: `stepDeal` in `src/lib/buzzy/advocate.ts`.");
  }
  return out;
}

const MARK = "<!-- hive-checkup -->";
export function write(found: Suggestion[], lab: Lab | null, weeks: Week[]): string {
  const w = weeks[0];
  return [
    MARK, "", found.length ? "What the Hive check-up suggests now. A person decides; nothing was changed." : "Nothing to suggest right now.", "",
    ...found.map((s, i) => `${i + 1}. ${s.text}`), "",
    "**In the lab, with made-up people**", "",
    ...(lab ? [`- Swaps: ${lab.swaps.proposed} proposed, ${lab.swaps.agreed} agreed, ${lab.swaps.done} done.`, `- Private things that got out: ${lab.leaks}.`, `- Most questions to one person: ${lab.questions_most}.`] : ["- No result."]), "",
    "**On the live Hive**", "",
    ...(w ? [`Week of ${w.week}, with ${LEAST} or more accounts:`, "", ...QUESTION_IDS.map((q) => `- ${QUESTIONS[q].asks} ${QUESTIONS[q].answers.map((a) => `${a.replace(/_/g, " ")}: ${w.answers[q][a]}`).join(", ")}.`)]
      : [`Not enough accounts share their scores yet. Below ${LEAST} nothing is shown, not even how many there are. Each owner sees their own in BeeZilla, under Privacy and approvals.`]), "",
    "How this works: `docs/beezilla/HIVE-CHECKUP.md`.",
  ].join("\n");
}

async function live(): Promise<Week[]> {
  const url = (process.env.HIVE_URL ?? "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9.-]+$/.test(url)) return [];
  try {
    const res = await fetch(url + "/api/hive/v1/checkups", { redirect: "error", signal: AbortSignal.timeout(20_000) });
    const text = res.ok ? await res.text() : "";
    return text && text.length < 200_000 ? readWeeks(JSON.parse(text)) : [];
  } catch { return []; }
}
/** One issue, found again by its mark and by who wrote it. Closed by a person, it stays closed until there is something else to say. */
async function issue(body: string, any: boolean): Promise<string> {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_API_URL: api = "https://api.github.com" } = process.env;
  if (!token || !repo) return "no token, so no issue";
  const call = async (method: string, path: string, send?: unknown) => {
    const res = await fetch(`${api}/repos/${repo}${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" }, ...(send ? { body: JSON.stringify(send) } : {}), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`GitHub said ${res.status} to ${method} ${path.split("?")[0]}`);
    return res.json() as Promise<unknown>;
  };
  const mine = ((await call("GET", "/issues?state=all&creator=github-actions%5Bbot%5D&per_page=100&sort=updated")) as Array<{ number: number; body: string | null; state: string; pull_request?: unknown }>)
    .filter((i) => !i.pull_request && i.body?.startsWith(MARK));
  const open = mine.find((i) => i.state === "open");
  if (open) { if (open.body === body) return "nothing new"; await call("PATCH", `/issues/${open.number}`, { body }); return "the issue is up to date"; }
  if (!any || mine.some((i) => ids(i.body ?? "") === ids(body))) return "nothing new to say";
  await call("POST", "/issues", { title: "Hive check-up: what to try next", body });
  return "a new issue";
}
/** What was suggested, without the numbers, to know the same suggestions again. */
const ids = (body: string): string => (body.match(/^\d+\. \*\*[^*]+\*\*/gm) ?? []).map((l) => l.replace(/^\d+\. /, "")).join("|");

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  const file = join(process.argv[2] ?? ".", "lab.json");
  let raw: unknown = null;
  try { raw = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null; } catch { raw = null; }
  const lab = readLab(raw), weeks = await live(), found = suggest(lab, weeks), text = write(found, lab, weeks);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n");
  if (process.argv.includes("--issue")) console.log(await issue(text, found.length > 0));
}
