/**
 * Desktop graph snapshots, offline. Run from the repo root with
 *   node --experimental-strip-types scripts/test-desktop-graph-history.mjs
 * Uses the real store, migrations and a private PGlite directory. Never starts
 * the graph runner; a gate and its outgoing edge are just data in this test.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";

// Resolve only this store's TypeScript aliases in a bare Node checkout. No
// network install, build server or credentials are needed after npm ci.
const dbUrl = new URL("../src/lib/db.ts", import.meta.url).href;
const aliases = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/db") return nextResolve(dbUrl, context);
    if (specifier.startsWith("@/")) return nextResolve(new URL("../src/" + specifier.slice(2) + ".ts", import.meta.url).href, context);
    if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier) && context.parentURL?.includes("/src/lib/")) {
      return nextResolve(specifier + ".ts", context);
    }
    return nextResolve(specifier, context);
  },
});

const dir = mkdtempSync(join(tmpdir(), "bz-graph-history-"));
process.env.DATABASE_URL = "";
process.env.BZ_DATA_DIR = dir;
process.env.BZ_RUNTIME = "local";
const { getPglite, getSql } = await import(dbUrl);
const { validateGraph, saveGraph, loadGraph, listGraphRevisions, loadGraphRevision } =
  await import("../src/lib/buzzy/graphs.ts");
aliases.deregister();
const pg = await getPglite();
const sql = await getSql();
try {
  const fixture = {
    title: "First draft",
    description: "Local only",
    nodes: [
      { key: "a", kind: "gate", title: "Check first", config: { required: true }, x: 0, y: 8 },
      { key: "b", kind: "review", title: "Check again", config: { note: "Résumé" } },
    ],
    edges: [{ from: "a", to: "b", kind: "gate" }],
  };
  const owner = "fixture-owner";
  const other = "fixture-other";
  const checked = validateGraph(fixture);
  assert.ok(checked.ok);
  const { id, version } = await saveGraph(owner, checked.graph);
  assert.equal(version, 1);
  assert.deepEqual(await loadGraphRevision(owner, id, 1), { revision: 1, spec: fixture });
  const second = await saveGraph(owner, { ...fixture, id, title: "Second draft" });
  assert.equal(second.version, 2);
  const revisions = () => listGraphRevisions(owner, id).then((r) => r.map((v) => v.revision));
  assert.deepEqual(await revisions(), [2, 1]);
  assert.deepEqual((await loadGraphRevision(owner, id, 1))?.spec, fixture);
  const before = await loadGraph(owner, id);
  assert.equal(before?.title, "Second draft");
  assert.equal(before?.nodes[0]?.kind, "gate");
  assert.deepEqual(before?.edges, fixture.edges);
  assert.equal((await sql`SELECT id FROM buzzy_graph_runs WHERE graph_id = ${id}`).length, 0);
  console.log("PASS: immutable snapshots and gate, no runs");

  assert.deepEqual(await listGraphRevisions(other, id), []);
  assert.equal(await loadGraphRevision(other, id, 1), null);
  assert.equal(await loadGraph(other, id), null);
  await assert.rejects(saveGraph(other, { ...fixture, id }), /unique|duplicate/i);
  assert.deepEqual(await revisions(), [2, 1]);
  console.log("PASS: cross-owner history and update refused");

  // Bypass the route's validator on purpose: fail a UNIQUE constraint after
  // the parent row, snapshot and first child have all been written.
  await assert.rejects(saveGraph(owner, {
    ...fixture, id, nodes: [fixture.nodes[0], fixture.nodes[0]],
  }), /unique|duplicate/i);
  assert.deepEqual(await loadGraph(owner, id), before);
  assert.deepEqual(await revisions(), [2, 1]);
  assert.equal(await loadGraphRevision(owner, id, 3), null);
  console.log("PASS: failed child insert rolls back graph, children and revision together");

  const versions = await Promise.all(["A", "B", "C"].map((title) => saveGraph(owner, { ...fixture, id, title })));
  assert.deepEqual(versions.map((v) => v.version).sort(), [3, 4, 5]);
  assert.deepEqual(await revisions(), [5, 4, 3, 2, 1]);
  const foreign = await saveGraph(other, fixture);
  for (let n = 6; n <= 52; n++) await saveGraph(owner, { ...fixture, id, title: String(n) });
  assert.deepEqual(await revisions(), Array.from({ length: 50 }, (_, i) => 52 - i));
  assert.equal(await loadGraphRevision(owner, id, 2), null);
  assert.equal((await listGraphRevisions(other, foreign.id)).length, 1);
  console.log("PASS: simultaneous saves allocate distinct versions; newest 50 kept per graph");

  // Simulate a pre-history install: the only recoverable version is its head.
  const upgrade = readFileSync("migrations/0055_local_graph_revisions.sql", "utf8");
  await sql`INSERT INTO buzzy_graphs (id,user_id,title,version,spec)
    VALUES ('old', ${owner}, ${fixture.title}, 9, ${JSON.stringify(fixture)}::jsonb)`;
  await pg.exec(upgrade);
  await pg.exec(upgrade);
  assert.deepEqual((await listGraphRevisions(owner, "old")).map((r) => r.revision), [9]);
  assert.deepEqual((await loadGraphRevision(owner, "old", 9))?.spec, fixture);
  assert.equal(await loadGraphRevision(owner, "old", 8), null);
  assert.equal((await saveGraph(owner, { ...fixture, id: "old" })).version, 10);
  assert.deepEqual((await listGraphRevisions(owner, "old")).map((r) => r.revision), [10, 9]);
  console.log("PASS: upgrade is idempotent, preserves current draft and invents no history");
} finally {
  await pg.close();
  rmSync(dir, { recursive: true, force: true });
}
