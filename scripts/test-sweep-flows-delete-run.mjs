/** BZ020: a graph delete must not cascade a run created after its live-run check.
 * Real PGlite, migrations and runner; barriers force the old losing interleaving.
 * PGlite serializes transactions, so also check the parent FOR UPDATE lock that
 * conflicts with a run INSERT's FK KEY SHARE lock on multi-connection Postgres.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";

process.env.DATABASE_URL = "test-only";
globalThis.fetch = async () => { throw new Error("This regression must not call a provider"); };
const db = new PGlite();
for (const file of readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort()) {
  await db.exec(readFileSync(`migrations/${file}`, "utf8"));
}

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
let race = null;
let trace = [];
let failDelete = false;
const sqlFor = (client, inTransaction = false) => {
  const query = async (text, values = []) => {
    const q = text.replace(/\s+/g, " ").trim();
    trace.push({ q, inTransaction });
    const isRunInsert = q.startsWith("INSERT INTO buzzy_graph_runs");
    const currentRace = race;
    if (isRunInsert && currentRace) {
      currentRace.ready.resolve(); // startRun has already loaded and frozen the graph.
      await currentRace.release.promise;
    }
    const pending = client.query(text, values);
    if (isRunInsert && currentRace) currentRace.queued.resolve();
    const { rows } = await pending;
    if (isRunInsert && currentRace) currentRace.inserted = true;
    if (q.startsWith("SELECT status FROM buzzy_graph_runs") && currentRace) {
      currentRace.release.resolve();
      // Queue the competing INSERT before the delete's next query. With the fix,
      // it waits for the transaction; before it, it commits before the DELETE.
      await currentRace.queued.promise;
    }
    if (q.startsWith("DELETE FROM buzzy_graphs") && failDelete) throw new Error("BZ020 rollback probe");
    return rows;
  };
  const sql = (strings, ...values) => query(strings.reduce((out, s, i) => out + s + (i < values.length ? `$${i + 1}` : ""), ""), values);
  sql.query = query;
  return sql;
};
const sql = sqlFor(db);
sql.transaction = (fn) => db.transaction((tx) => fn(sqlFor(tx, true)));
// The runner uses the same instrumented, real database; the sentinel URL is
// never connected to, and importing db.ts does not bootstrap another PGlite.
globalThis.__pgSqlPromise__ = Promise.resolve(sql);
const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` } });
const { deleteGraph, saveGraph } = await jiti.import("../src/lib/buzzy/graphs.ts");
const { startRun, readRun } = await jiti.import("../src/lib/buzzy/runner.ts");
const makeGraph = (id) => saveGraph("owner", {
  id, title: "Delete/run race", nodes: [{ key: "gate", kind: "gate" }], edges: [],
}, sql);

try {
  await makeGraph("graph_delete_wins");
  race = { ready: deferred(), release: deferred(), queued: deferred(), inserted: false };
  const attempted = startRun("owner", "graph_delete_wins").then(
    (value) => ({ ok: true, value }), (error) => ({ ok: false, error }),
  );
  await race.ready.promise;
  trace = [];
  const deleted = await deleteGraph("owner", "graph_delete_wins", sql);
  const started = await attempted;
  assert.equal(race.inserted, false, "deletion must not cascade a run whose INSERT succeeded after the live-run check");
  assert.deepEqual(deleted, { ok: true, runs: 0 });
  assert.equal(started.ok, false, "a deleted graph cannot start executing");
  assert.equal(started.error.code, "23503", "the losing start is refused by the graph foreign key");
  const lock = trace.findIndex(({ q, inTransaction }) => inTransaction && /FROM buzzy_graphs .*FOR UPDATE$/.test(q));
  const live = trace.findIndex(({ q }) => q.startsWith("SELECT status FROM buzzy_graph_runs"));
  assert.ok(lock >= 0 && lock < live, "Postgres needs a parent FOR UPDATE lock before the separate live-run read");
  assert.ok(trace.filter(({ q }) => !q.startsWith("INSERT INTO buzzy_graph_runs")).every(({ inTransaction }) => inTransaction), "all delete queries must use the transaction connection");
  assert.deepEqual(await sql`SELECT id FROM buzzy_graph_runs WHERE graph_id = 'graph_delete_wins'`, []);
  assert.deepEqual(await sql`SELECT id FROM buzzy_graph_node_results`, [], "the losing start executes no nodes");
  race = null;
  console.log("ok: deletion wins the forced interleaving; competing start is refused before execution");

  await makeGraph("graph_run_wins");
  const run = await startRun("owner", "graph_run_wins");
  assert.equal(run.status, "awaiting_approval");
  for (const status of ["pending", "running", "awaiting_approval"]) {
    await sql`UPDATE buzzy_graph_runs SET status = ${status} WHERE id = ${run.runId}`;
    assert.deepEqual(await deleteGraph("owner", "graph_run_wins", sql), { ok: false, code: "active_run", status });
    assert.ok(await readRun("owner", run.runId), "the winning run and its results must survive");
  }
  assert.deepEqual(await deleteGraph("stranger", "graph_run_wins", sql), { ok: false, code: "not_found" });
  console.log("ok: a winning run survives deletion in every active status; ownership stays enforced");

  await sql`UPDATE buzzy_graph_runs SET status = 'done' WHERE id = ${run.runId}`;
  failDelete = true;
  await assert.rejects(deleteGraph("owner", "graph_run_wins", sql), /BZ020 rollback probe/);
  failDelete = false;
  assert.ok(await readRun("owner", run.runId), "a failed delete rolls the cascade back");
  assert.deepEqual(await deleteGraph("owner", "graph_run_wins", sql), { ok: true, runs: 1 });
  assert.equal(await readRun("owner", run.runId), null);
  assert.deepEqual(await sql`SELECT id FROM buzzy_graph_node_results`, []);
  assert.deepEqual(await deleteGraph("owner", "graph_run_wins", sql), { ok: false, code: "not_found" });
  console.log("ok: failed deletes roll back; completed history still cascades and is counted");

  await makeGraph("graph_double_delete");
  const results = await Promise.all([deleteGraph("owner", "graph_double_delete", sql), deleteGraph("owner", "graph_double_delete", sql)]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(results.filter((r) => r.code === "not_found").length, 1);
  trace = [];
  await assert.rejects(deleteGraph("owner", "missing", sqlFor(db)), /graph transactions/);
  assert.deepEqual(trace, [], "a client without transactions must be refused before querying");
  console.log("ok: concurrent deletes agree; unsafe clients cannot silently skip the lock");
} finally {
  await db.close();
}
