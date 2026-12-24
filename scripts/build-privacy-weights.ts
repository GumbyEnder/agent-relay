/**
 * Works out the word weights of src/lib/buzzy/privacyScore.ts from the made-up sentences in fixtures/hive, and writes
 * them to src/lib/buzzy/privacyWeights.ts (issue #874).
 *
 * Plain logistic regression, all sentences at once, a fixed number of steps, no chance in it: the same sentences give the
 * same weights. A message is private when one part of it is, so for a private message only the part that sounds the most like
 * a life is learned as one (found again in each round), and for a work message every part is learned as work.
 *
 * Run: npx tsx scripts/build-privacy-weights.ts            writes the weights
 *      npx tsx scripts/build-privacy-weights.ts --measure  changes nothing: learns from five sixths of the sentences, tries
 *                                                          the last sixth, six times over, and says how often it was right
 * The held-out sentences in privacy-sentences.json are never learned from.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { hasWork, partsOf, saysItIsTheirs } from "../src/lib/buzzy/privacyScore";
import { piecesFor, MORE_LIKE_A_LIFE, MORE_LIKE_WORK, patternsIn } from "../src/lib/buzzy/privacyFirst";

export interface Said { text: string; private: boolean; from: "practice" | "taught" | "tuned"; how?: string }
const read = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/hive/${name}.json`, import.meta.url), "utf8"));
export function sentences(): Said[] {
  const { tuned } = read("privacy-sentences") as { tuned: Record<"private" | "work", Array<{ say: string }>> };
  const { practice, taught } = read("privacy-learned") as { practice: Array<{ text: string; private: boolean; how: string }>; taught: Record<"private" | "work", string[]> };
  const both = (["private", "work"] as const);
  return [
    ...practice.map((p) => ({ text: p.text, private: p.private, how: p.how, from: "practice" as const })),
    ...both.flatMap((k) => taught[k].map((text) => ({ text, private: k === "private", from: "taught" as const }))),
    ...both.flatMap((k) => tuned[k].map((l) => ({ text: l.say, private: k === "private", from: "tuned" as const }))),
  ];
}

const STEPS = 120, ROUNDS = 3, SMALL = 4, STEP = 0.3;
/** A word has to be in three messages before it says anything, a pair of words in four. */
const ENOUGH = 3;

export function learn(said: Said[]): Map<string, number> {
  const parts = said.map((m) => piecesFor(m.text).flatMap((s) => partsOf(s)));
  const seen = new Map<string, number>();
  for (const list of parts) for (const f of new Set(list.flatMap((p) => [...p]))) seen.set(f, (seen.get(f) ?? 0) + 1);
  const names = [...seen].filter(([f, n]) => n >= (f.includes(" ") ? ENOUGH + 1 : ENOUGH)).map(([f]) => f);
  const at = new Map(names.map((f, i) => [f, i]));
  const rows = parts.map((list) => list.map((p) => Int32Array.from([...p].flatMap((f) => at.get(f) ?? []))));
  const w = new Float64Array(names.length), moved = new Float64Array(names.length);
  let base = 0, baseMoved = 0;
  const sum = (x: Int32Array) => { let s = base; for (const i of x) s += w[i]!; return s; };
  for (let round = 0; round < ROUNDS; round++) {
    const learnt: Array<[x: Int32Array, y: number, counts: number]> = [];
    rows.forEach((list, i) => {
      if (!list.length) return;
      if (!said[i]!.private) { for (const x of list) learnt.push([x, 0, 1 / Math.sqrt(list.length)]); return; }
      const top = round ? list.reduce((a, b) => (sum(b) > sum(a) ? b : a)) : list[0]!;
      learnt.push([top, 1, 1]);
      if (top !== list[0]) learnt.push([list[0]!, 1, 0.5]);
    });
    for (let step = 0; step < STEPS; step++) {
      const pull = new Float64Array(w.length);
      let basePull = 0;
      for (const [x, y, counts] of learnt) {
        const off = (1 / (1 + Math.exp(-sum(x))) - y) * counts;
        basePull += off;
        for (const i of x) pull[i]! += off;
      }
      for (let i = 0; i < w.length; i++) {
        const g = pull[i]! + SMALL * w[i]!;
        moved[i]! += g * g;
        w[i]! -= (STEP * g) / Math.sqrt(moved[i]! + 1e-8);
      }
      baseMoved += basePull * basePull;
      base -= (STEP * basePull) / Math.sqrt(baseMoved + 1e-8);
    }
  }
  return new Map([["*", base], ...names.map((f, i) => [f, w[i]!] as const)]);
}

/** Tried on sentences it did not learn from: right out of how many, for each group. */
export function measure(all: Said[], folds = 6): Array<{ group: string; right: number; of: number }> {
  const groups = new Map<string, { right: number; of: number }>();
  const nth = new Map<string, number>();
  const fold = all.map((s) => { const k = s.from + s.private; const n = nth.get(k) ?? 0; nth.set(k, n + 1); return n % folds; });
  for (let k = 0; k < folds; k++) {
    const w = learn(all.filter((_, i) => fold[i] !== k));
    const score = (s: string) => Math.max(...partsOf(s).map((p) => { let t = w.get("*")!; for (const f of p) t += w.get(f) ?? 0; return t; }));
    all.forEach((s, i) => {
      if (fold[i] !== k) return;
      const found = piecesFor(s.text).some((p) => {
        const by = patternsIn(p), v = score(p);
        return by === "sure" || v > MORE_LIKE_A_LIFE || (by === "maybe" && (!hasWork(p) || v > MORE_LIKE_WORK || saysItIsTheirs(p)));
      });
      for (const g of [`${s.from}, ${s.private ? "private" : "work"}`, ...(s.how ? [`${s.from}, ${s.private ? "private" : "work"}, ${s.how}`] : [])]) {
        const c = groups.get(g) ?? { right: 0, of: 0 };
        c.of += 1; if (found === s.private) c.right += 1;
        groups.set(g, c);
      }
    });
  }
  return [...groups].map(([group, c]) => ({ group, ...c })).sort((a, b) => a.group.localeCompare(b.group));
}

/** Weights that hardly weigh anything are left out. */
export const written = (w: Map<string, number>): string =>
  [...w].map(([f, v]) => [f, Math.round(v * 100)] as const).filter(([, v]) => Math.abs(v) >= 4).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([f, v]) => `${f}=${v}`).join("|");

if (/build-privacy-weights\.ts$/.test(process.argv[1] ?? "")) {
  const all = sentences();
  if (process.argv.includes("--measure")) for (const g of measure(all)) console.log(`${g.group.padEnd(32)} ${g.right} of ${g.of}`);
  else {
    const text = written(learn(all));
    writeFileSync(new URL("../src/lib/buzzy/privacyWeights.ts", import.meta.url),
      `// Made by scripts/build-privacy-weights.ts from the made-up sentences in fixtures/hive. Don't edit it by hand: run the script.\n` +
      `// What is weighed (privacyScore.ts), "=", and hundredths. Above 0 sounds like somebody's life, below 0 like work.\n` +
      `export const WEIGHTS =\n  ${JSON.stringify(text)};\n`);
    console.log(`${text.split("|").length} weights from ${all.length} sentences`);
  }
}
