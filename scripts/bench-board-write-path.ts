/**
 * #226 — how much work is one write? (benchmark, not a test)
 *
 * The issue says `withLock` promise-chains every mutation across all boards and
 * that an ingest storm stalls an unrelated claim. The lock is real, but the
 * larger cost is what happens inside it: `applyEngine` loads **every** mission on
 * **every** board (`src/lib/board-store.server.ts:686`) and `persistBoard`
 * re-upserts **every** mission row (`:508-520`) for each mutation. So a write's
 * cost should grow with the size of the whole corpus, not with the board it
 * touches.
 *
 * This measures that: same board, same operation, two corpus sizes.
 *
 *   FILLER=30  npx tsx scripts/bench-board-write-path.ts
 *   FILLER=300 npx tsx scripts/bench-board-write-path.ts
 *
 * Filler missions are inserted by SQL (seeding through the API would itself be
 * the quadratic thing being measured). Nothing here is a pass/fail gate; it
 * prints a number the fix can be compared against.
 */
import { performance } from "node:perf_hooks";
import { getSql } from "../src/lib/db";
import { durableBoard } from "../src/lib/board-store.server";

const FILLER = Number(process.env.FILLER ?? "30");
const SAMPLES = Number(process.env.SAMPLES ?? "8");

const sql = await getSql();

// One board under test, two boards carrying the rest of the corpus.
const under = await durableBoard.createProject({ name: `bench-under-${FILLER}` });
const noiseA = await durableBoard.createProject({ name: `bench-noise-a-${FILLER}` });
const noiseB = await durableBoard.createProject({ name: `bench-noise-b-${FILLER}` });

const boards = [noiseA.id, noiseB.id];
for (let i = 0; i < FILLER; i += 1) {
  const pid = boards[i % boards.length]!;
  await sql`
    insert into ar_missions (id, project_id, title, objective, column_id)
    values (${`msn_fill_${FILLER}_${i}`}, ${pid}, ${`filler ${i}`}, ${"noise"}, ${"ready"})
    on conflict (id) do nothing
  `;
}

const countRows = async () => {
  const rows = (await sql`select count(*)::int as c from ar_missions`) as Array<{ c: number }>;
  return Number(rows[0]!.c);
};
const totalMissions = await countRows();

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const time = async (fn: () => Promise<unknown>) => {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
};

// ── 1. create on the board under test, corpus already large ─────────────
const creates: number[] = [];
const created: string[] = [];
for (let i = 0; i < SAMPLES; i += 1) {
  let id = "";
  creates.push(
    await time(async () => {
      const r = await durableBoard.createMission({
        title: `bench create ${i}`,
        objective: "measure",
        projectId: under.id,
      });
      id = (r as { data?: { mission?: { id?: string } } }).data?.mission?.id ?? "";
    }),
  );
  if (id) created.push(id);
}

// ── 2. claim once, then heartbeat the same mission ──────────────────────
const target = created[0] ?? "";
let claimMs = -1;
if (target) claimMs = await time(() => durableBoard.claim(target, "bench-agent"));
const beats: number[] = [];
for (let i = 0; i < SAMPLES; i += 1) {
  if (!target) break;
  beats.push(await time(() => durableBoard.heartbeat(target, "bench-agent", `beat ${i}`)));
}

// ── 2b. head-of-line blocking: does board B's storm delay board A? ─────
// One mission on a noise board, claimed by its own agent, hammered by K
// workers while we time heartbeats on the board under test. With one global
// lock the storm serialises with us; with a per-board key it should not.
let parallelMs = -1;
if (target) {
  const noiseMission = await durableBoard.createMission({
    title: "noise target",
    objective: "be hammered",
    projectId: noiseA.id,
  });
  const noiseId = (noiseMission as { data?: { mission?: { id?: string } } }).data?.mission?.id ?? "";
  if (noiseId) {
    await durableBoard.claim(noiseId, "noise-agent");
    // Bounded so a stuck write cannot hang the benchmark; 6 x 30 is far more
    // load than the queue needs to show head-of-line blocking.
    const workers = Array.from({ length: 6 }, async () => {
      for (let n = 0; n < 30; n += 1) {
        await durableBoard.heartbeat(noiseId, "noise-agent", "storm").catch(() => undefined);
      }
    });
    await new Promise((r) => setTimeout(r, 200)); // let the storm start
    const during: number[] = [];
    for (let i = 0; i < SAMPLES; i += 1) {
      during.push(await time(() => durableBoard.heartbeat(target, "bench-agent", `a ${i}`)));
    }
    await Promise.all(workers);
    parallelMs = Math.round(median(during) * 10) / 10;
  }
}

// ── 3. comment (the ingest verb in the issue's storm) ───────────────────
const comments: number[] = [];
for (let i = 0; i < SAMPLES; i += 1) {
  if (!target) break;
  comments.push(await time(() => durableBoard.comment(target, "bench-agent", `note ${i}`)));
}

// Before #226 every write re-upserted the whole corpus; after it, only the
// rows the turn touched. Report the corpus so the two runs are comparable.
const corpus = totalMissions;
console.log(
  JSON.stringify(
    {
      filler: FILLER,
      missionsAtStart: totalMissions,
      missionsAtEnd: await countRows(),
      corpusMissions: corpus,
      createMedMs: Math.round(median(creates) * 10) / 10,
      claimMs: Math.round(claimMs * 10) / 10,
      heartbeatMedMs: Math.round(median(beats) * 10) / 10,
      commentMedMs: Math.round(median(comments) * 10) / 10,
      beatDuringStormMedMs: parallelMs,
      samples: SAMPLES,
    },
    null,
    2,
  ),
);
