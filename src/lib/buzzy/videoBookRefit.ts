/** Refit only an original book's untouched tail. The made opening and the final story event survive. */
import { CLIP_SECONDS, NARRATOR, beatSeconds, clipOf, planningCallCost, round2, shotsFromBeats, type Beat, type BookData, type PriceTable, type Scene } from "./videoBook";

export interface RefitQuote {
  fullMinutes: number;
  minutes: number;
  fullRemaining: number;
  remaining: number;
  fits: boolean;
  scenes: Scene[];
}

const minutesOf = (scene: Scene, fallback: number) => scene.beats.length
  ? scene.beats.reduce((total, beat) => total + beatSeconds(beat), 0) / 60 : (scene.plannedSeconds ?? fallback * 60) / 60;

export function quoteRemaining(data: BookData, left: number, prices: PriceTable): RefitQuote {
  const scenes = data.scenes;
  const average = data.brief.minutes / Math.max(1, scenes.length);
  const tailStart = scenes.findIndex((s) => s.state === "planned" && !s.beats.length && !s.shots.length && !s.music);
  const eligible = data.brief.source.kind === "original" && tailStart >= 0 &&
    scenes.slice(tailStart).every((s) => s.state === "planned" && !s.passage && !s.beats.length && !s.shots.length && !s.music);
  const groupCount = new Map(data.cast.map((c) => [c.id, Math.max(1, c.groupVoices?.length ?? 0)]));
  const ensembleMembers = new Set(data.cast.filter(c => !c.group && (c.kind === "person" || c.kind === "creature")).map(c => c.id));
  const takesFor = (b: Beat) => b.speakers?.length
    ? Math.max(1, new Set(b.speakers.filter(id => ensembleMembers.has(id))).size)
    : groupCount.get(b.who) ?? 1;
  const rawCost = (plan: Scene[], target: number) => {
    const needsSheets = data.brief.format !== "audiobook";
    // The job eventually makes every usable sheet, including ones never selected by a scene.
    let cost = needsSheets ? data.cast.filter((c) => !c.sheet && !c.sheetFailed &&
      !/\bnever (?:shown|pictured|depicted)\b/i.test(c.look)).length * prices.picture : 0;
    for (const scene of plan) {
      if (scene.state === "done") continue;
      const minutes = minutesOf(scene, target / Math.max(1, plan.length));
      const spoken = scene.beats.length
        ? scene.beats.filter((b) => !b.voice).reduce((t, b) => t + beatSeconds(b) * takesFor(b), 0) / 60
        : minutes + Math.max(0, ...scene.cast.map((id) => (groupCount.get(id) ?? 1) - 1)) * Math.min(minutes, 24 / 60);
      const pictures = scene.shots.length ? scene.shots : scene.beats.length ? shotsFromBeats(scene) : null;
      const estimatedPictures = pictures ? pictures.filter((s) => !s.picture && !s.failed).length : Math.ceil(minutes * 60 / 7);
      cost += spoken * prices.voicePerMinute;
      if (!data.musicOff && !scene.music) cost += Math.max(10, Math.min(300, Math.round(minutes * 60 + 3))) / 60 * prices.musicPerMinute;
      // A planned call, plus a possible speaker correction for an original cast scene.
      if (!scene.beats.length) cost += planningCallCost(prices) * (data.brief.source.kind === "original" && originalSpeakerIds(data, scene).size ? 2 : 1);
      if (needsSheets) cost += estimatedPictures * (prices.picture + prices.look);
      if (data.brief.format === "movie") cost += (pictures ? pictures.filter((s) => !clipOf(s) && !s.failed).length : estimatedPictures) * CLIP_SECONDS * prices.clipPerSecond;
    }
    return cost;
  };
  const fullMinutes = data.brief.minutes;
  const full = rawCost(scenes, fullMinutes);
  const unchanged = { fullMinutes, minutes: fullMinutes, fullRemaining: round2(full), remaining: round2(full), scenes, fits: full <= left };
  if (unchanged.fits || !eligible) return unchanged;
  const kept = scenes.slice(0, tailStart);
  const made = kept.reduce((t, scene) => t + minutesOf(scene, average), 0);
  const tail = scenes.slice(tailStart);
  let best: RefitQuote | undefined;
  for (let count = tail.length - (kept.length ? 1 : 0); count >= 1; count--) {
    const compact = Array.from({ length: count }, (_, i) => {
      const chunk = tail.slice(Math.floor(i * tail.length / count), Math.floor((i + 1) * tail.length / count));
      const last = chunk.at(-1)!;
      const summary = chunk.length === 1 ? last.summary : chunk.map((s) => `${s.title}: ${s.summary}`).join(" Then: ");
      return { ...last, n: kept.length + i + 1, summary, cast: [...new Set(chunk.flatMap((s) => s.cast))] };
    });
    // Keep the original pacing, but if fixed upfront costs are high, also consider half-minute episodes.
    // A plan of many tiny scenes is told in fewer of them at the same length, never more than a minute each.
    const fewer = average < 0.5 && (fullMinutes - made) / count <= 1 ? (fullMinutes - made) / count : 0;
    for (const perScene of [average, average / 2, fewer].filter((m) => m >= 0.25)) {
      const plan = [...kept, ...compact.map((scene) => ({ ...scene, plannedSeconds: 60 * perScene }))];
      const minutes = round2(made + count * perScene);
      const cost = rawCost(plan, minutes);
      if (cost <= left && (!best || minutes > best.minutes)) best = { fullMinutes, minutes, fullRemaining: round2(full), remaining: round2(cost), fits: true, scenes: plan };
    }
  }
  return best ?? unchanged;
}

export function originalSpeakerIds(data: BookData, scene: Scene): Set<string> {
  const present = new Set(scene.cast);
  return new Set(data.cast.filter((c) => present.has(c.id) && c.speaks && c.voice && (c.kind === "person" || c.kind === "creature")).map((c) => c.id));
}

/** Do not silently assign one character's words to another or assume the owner wants invented lines in a source. */
export function validOriginalDialogue(beats: Beat[], speakers: ReadonlySet<string>): boolean {
  const spoken = beats.filter((b) => b.who !== NARRATOR);
  return spoken.length >= (speakers.size ? 1 : 0) && spoken.length <= 3 && spoken.every((b) => speakers.has(b.who));
}
