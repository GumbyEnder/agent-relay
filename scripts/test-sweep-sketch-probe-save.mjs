import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Run B30b itself with controlled save arrivals: no browser or real timeout needed.
// In particular, an older yellow raster must not stand in for the post-Undo save.
const source = readFileSync(new URL("./probe-sketch-tools.mjs", import.meta.url), "utf8");
const start = source.indexOf("  const job30 = st.jobId;");
const end = source.indexOf('  await page.click("#shot");', start);
assert.ok(start >= 0 && end > start, "found B30b's persistence check");
const b30b = source.slice(start, end);
const current = { raster: "yellow", strokes: [], images: [] };
const save = (board = current, status = 200, jobId = "undo-job") => ({ board, status, jobId });

async function run({ before = [], after = [], later = [], timedOut = false, expected = current }) {
  let outcome;
  const saves = [...before];
  const context = {
    st: { jobId: "undo-job" }, saves, savesAt29: saves.length, page: {},
    board: async () => structuredClone(expected),
    cameTrue: async (predicate) => {
      saves.push(...after);
      const ready = await predicate();
      saves.push(...later);
      return !timedOut && (ready || await predicate());
    },
    sleep: async () => {},
    samples: async (_page, raster) => ({ px: [raster === "yellow" ? [255, 212, 13, 255] : [0, 0, 0, 0]] }),
    check: (name, ok) => {
      assert.match(name, /^B30b /);
      outcome = Boolean(ok);
    },
  };
  await vm.runInNewContext(`(async () => { ${b30b} })()`, context);
  assert.notEqual(outcome, undefined, "B30b must report an outcome");
  return outcome;
}

test("B30b rejects an older accepted save when no post-Undo save arrives", async () => {
  assert.equal(await run({ before: [save()] }), false);
});
test("B30b rejects an older accepted save when the post-Undo save is refused", async () => {
  assert.equal(await run({ before: [save()], after: [save(null, 413)] }), false);
});
test("B30b rejects accepted saves for a different board", async () => {
  assert.equal(await run({ before: [save()], after: [save(current, 200, "other-job")] }), false);
});
test("B30b rejects a delayed pre-Undo snapshot even when it arrives after Undo", async () => {
  assert.equal(await run({ after: [save({ ...current, strokes: [{ id: "undone-mark" }] })] }), false);
});
test("B30b accepts a matching post-Undo save, including one following a refused attempt", async () => {
  assert.equal(await run({ after: [save(null, 413)], later: [save()] }), true);
});
test("B30b still checks the persisted raster pixels", async () => {
  const hole = { ...current, raster: "hole" };
  assert.equal(await run({ expected: hole, after: [save(hole)] }), false);
});
test("B30b cannot pass after its wait times out", async () => {
  assert.equal(await run({ after: [save()], timedOut: true }), false);
});
test("B30b rejects a later accepted snapshot that overwrites the restored board", async () => {
  assert.equal(await run({ after: [save(), save({ ...current, strokes: [{ id: "stale" }] })] }), false);
});
