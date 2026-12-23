/**
 * CR-3 PR2 — the graph store is the record.
 *
 * The editor's spec must survive a save byte-for-byte, every save must leave a
 * revision behind in the same transaction as its projection, and a version counter
 * must never be the only history. Also: concurrent saves cannot mix projections,
 * failed saves roll back, the widened node-kind CHECK accepts the new vocabulary,
 * another account can neither read nor write a graph, and 50 revisions are kept.
 *
 * Hermetic: in-memory PGlite, every migration in order, no HTTP.
 *   npx tsx scripts/test-orchestration-store.ts
 */
import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "../src/lib/db";
import {
  deleteGraph,
  loadGraph,
  loadGraphRevision,
  listGraphRevisions,
  saveGraph,
  saveOrchestrationGraph,
} from "../src/lib/buzzy/graphs";
import { canonicalSpec, toGraphRows, validateOrchestration, type OrchSpec } from "../src/lib/buzzy/orchestration";

let pass = 0, fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
};
const eq = (a: unknown, b: unknown, msg = "") => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error(`${msg} expected ${B}, got ${A}`);
};
const truthy = (v: unknown, msg = "expected truthy") => { if (!v) throw new Error(msg); };

const golden: any = JSON.parse(readFileSync(join(process.cwd(), "scripts/fixtures/orchestration-golden.json"), "utf8"));
const clone = (): Record<string, any> => JSON.parse(JSON.stringify(golden));

(async () => {
  const db = new PGlite();
  const dir = join(process.cwd(), "migrations");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    try { await db.exec(readFileSync(join(dir, f), "utf8")); }
    catch (e) { console.error(`migration ${f} failed: ${(e as Error).message}`); process.exit(1); }
  }
  const sqlFor = (client: Pick<PGlite, "query">): Sql => {
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      let text = "";
      strings.forEach((s, i) => { text += s + (i < values.length ? "$" + (i + 1) : ""); });
      return client.query(text, values).then((r) => r.rows);
    }) as unknown as Sql;
    sql.query = async <T>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    return sql;
  };
  const sql = sqlFor(db);
  sql.transaction = (fn) => db.transaction((tx) => fn(sqlFor(tx)));

  // Read the actual projection: loadGraph derives orchestration nodes from the
  // spec, so using it alone would hide corrupted child rows (BZ019).
  const projectionMatches = async (graphId: string) => {
    const [g] = await sql<{ spec: any; version: number }>`SELECT spec, version FROM buzzy_graphs WHERE id = ${graphId}`;
    truthy(g, "the graph should exist");
    const expected = g.spec.schema === "beezilla/orchestration" ? toGraphRows(validateOrchestration(g.spec).spec) : g.spec;
    const nodes = await sql`SELECT node_key AS key, kind, title, config, pos_x AS x, pos_y AS y
      FROM buzzy_graph_nodes WHERE graph_id = ${graphId} ORDER BY node_key`;
    const byJson = (a: unknown, b: unknown) => JSON.stringify(a).localeCompare(JSON.stringify(b));
    assert.deepEqual(nodes, expected.nodes.map((n: any) => ({
      key: n.key, kind: n.kind, title: n.title ?? null, config: n.config ?? {}, x: n.x ?? null, y: n.y ?? null,
    })).sort((a: any, b: any) => a.key.localeCompare(b.key)));
    const edges = await sql`SELECT from_key AS "from", to_key AS "to", kind
      FROM buzzy_graph_edges WHERE graph_id = ${graphId}`;
    assert.deepEqual(edges.sort(byJson), expected.edges.map((e: any) => ({ from: e.from, to: e.to, kind: e.kind ?? "data" })).sort(byJson));
    const [revision] = await sql<{ spec: unknown }>`SELECT spec FROM buzzy_graph_revisions
      WHERE graph_id = ${graphId} AND revision = ${g.version}`;
    assert.deepEqual(revision?.spec, g.spec, "latest revision and parent must agree");
  };
  const snapshot = (graphId: string) => Promise.all([
    sql`SELECT * FROM buzzy_graphs WHERE id = ${graphId}`,
    sql`SELECT * FROM buzzy_graph_revisions WHERE graph_id = ${graphId} ORDER BY revision`,
    sql`SELECT * FROM buzzy_graph_nodes WHERE graph_id = ${graphId} ORDER BY node_key`,
    sql`SELECT * FROM buzzy_graph_edges WHERE graph_id = ${graphId} ORDER BY id`,
  ]);
  const legacy = (graphId: string, title: string) => ({
    id: graphId, title,
    nodes: [{ key: "a", kind: "agent", title }, { key: "b", kind: "gate", title }],
    edges: [{ from: "a", to: "b", kind: "gate" }],
  });
  const orchestration = (graphId: string, name: string) => {
    const spec = clone();
    for (const node of spec.nodes) node.name = `${name}: ${node.name}`;
    return { ...spec, id: graphId, name };
  };

  console.log("\nCR-3 store — spec as the record\n");

  let id = "";

  await ok("first save is revision 1 and returns the spec it stored", async () => {
    const saved = await saveOrchestrationGraph("u1", golden, sql);
    id = saved.id;
    eq(saved.version, 1);
    eq(saved.spec.id, id);
    const loaded = await loadGraph("u1", id, sql);
    truthy(loaded, "graph should exist");
    eq(canonicalSpec(loaded!.spec as OrchSpec), canonicalSpec(validateOrchestration(golden).spec));
    eq(loaded!.version, 1);
  });

  await ok("the projection carries the new node kinds (CHECK widened)", async () => {
    const rows = await db.query<{ kind: string }>("SELECT kind FROM buzzy_graph_nodes WHERE graph_id = $1 ORDER BY kind", [id]);
    const kinds = rows.rows.map((r) => r.kind);
    for (const k of ["approval", "decision", "loop", "parallel", "start", "end", "note"]) {
      truthy(kinds.includes(k === "approval" ? "gate" : k), `projection missing ${k} (got ${kinds.join(",")})`);
    }
  });

  await ok("a second save bumps to revision 2 and keeps revision 1 intact", async () => {
    const changed = clone();
    changed.name = "Research and ship a brief v2";
    const saved = await saveOrchestrationGraph("u1", { ...changed, id }, sql);
    eq(saved.version, 2);
    const revs = await listGraphRevisions("u1", id, sql);
    eq(revs.map((r) => r.revision), [2, 1]);
    const first = await loadGraphRevision("u1", id, 1, sql);
    truthy(first, "revision 1 should exist");
    eq(first!.spec.name, golden.name);
    const latest = await loadGraph("u1", id, sql);
    eq(latest!.spec!.name, "Research and ship a brief v2");
  });

  await ok("another account can neither read nor write it", async () => {
    const other = clone();
    other.name = "stolen";
    const saved = await saveOrchestrationGraph("u2", { ...other, id: "graph_u1_taken" }, sql);
    eq(saved.version, 1, "u2 gets its own new graph under its own id");
    eq(await loadGraph("u2", id, sql), null);
    eq(await loadGraphRevision("u2", id, 1, sql), null);
    eq(await listGraphRevisions("u2", id, sql), []);
  });

  await ok("an invalid spec is refused and writes nothing", async () => {
    const bad = clone();
    bad.nodes = bad.nodes.filter((n: any) => n.id !== "n_start");
    let threw = false;
    try { await saveOrchestrationGraph("u1", bad, sql); } catch (e) {
      threw = true;
      const code = (e as { code?: string }).code || "";
      truthy(/^ORCH\d+$/.test(code), `code was ${code}`);
    }
    truthy(threw, "invalid spec must throw");
    const count = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM buzzy_graphs WHERE user_id = 'u1'", []);
    eq(count.rows[0]!.n, 1);
  });

  await ok("50 revisions retained, oldest dropped", async () => {
    const base = clone();
    base.id = "graph_retention";
    for (let i = 1; i <= 55; i++) {
      const v = clone();
      v.id = "graph_retention";
      v.name = `retention ${i}`;
      await saveOrchestrationGraph("u1", v, sql);
    }
    const revs = await listGraphRevisions("u1", "graph_retention", sql);
    eq(revs.length, 50);
    eq(revs[0]!.revision, 55);
    eq(revs[49]!.revision, 6);
    void base;
  });

  await ok("the legacy save path also writes a revision (one history, not two)", async () => {
    const r = await saveGraph("u1", {
      title: "old whiteboard",
      nodes: [{ key: "a", kind: "agent", title: "A" }, { key: "b", kind: "gate", title: "B" }],
      edges: [{ from: "a", to: "b", kind: "gate" }],
    }, sql);
    const revs = await listGraphRevisions("u1", r.id, sql);
    eq(revs.length, 1);
    const loaded = await loadGraph("u1", r.id, sql);
    eq(loaded!.spec, null, "legacy graph has no orchestration spec");
    eq(loaded!.nodes.map((n) => n.key), ["a", "b"]);
  });

  await ok("a saved orchestration round-trips through the API's shape", async () => {
    const loaded = await loadGraph("u1", id, sql);
    const spec = loaded!.spec!;
    eq(spec.edges.length, golden.edges.length);
    eq(spec.nodes.length, golden.nodes.length);
    eq(loaded!.nodes.find((n) => n.key === "n_dec")!.kind, "decision");
  });

  for (const path of ["legacy", "orchestration", "mixed"]) {
    await ok(`${path}: concurrent saves leave one whole graph, with matching revisions`, async () => {
      const graphId = `graph_concurrent_${path}`;
      await saveGraph("u1", legacy(graphId, "initial"), sql);
      const saves = await Promise.allSettled([
        path === "orchestration" ? saveOrchestrationGraph("u1", orchestration(graphId, "first"), sql)
          : saveGraph("u1", legacy(graphId, "first"), sql),
        path === "legacy" ? saveGraph("u1", legacy(graphId, "second"), sql)
          : saveOrchestrationGraph("u1", orchestration(graphId, "second"), sql),
      ]);
      const versions = saves.map((r) => {
        if (r.status === "rejected") throw r.reason;
        return r.value.version;
      });
      eq(versions.sort(), [2, 3]);
      await projectionMatches(graphId);
      eq((await listGraphRevisions("u1", graphId, sql)).map((r) => r.revision), [3, 2, 1]);
    });
  }

  await ok("concurrent version-checked saves accept one writer and refuse the stale one", async () => {
    const graphId = "graph_concurrent_cas";
    await saveOrchestrationGraph("u1", orchestration(graphId, "initial"), sql);
    const saves = await Promise.allSettled(["first", "second"].map((name) =>
      saveOrchestrationGraph("u1", orchestration(graphId, name), sql, { expectVersion: 1 })));
    eq(saves.filter((r) => r.status === "fulfilled").length, 1);
    const rejected = saves.find((r) => r.status === "rejected") as PromiseRejectedResult;
    eq(rejected?.reason?.code, "changed");
    await projectionMatches(graphId);
    eq((await listGraphRevisions("u1", graphId, sql)).map((r) => r.revision), [2, 1]);
  });

  await ok("concurrent create-only saves keep only the winning graph", async () => {
    const graphId = "graph_concurrent_create";
    const saves = await Promise.allSettled(["first", "second"].map((name) =>
      saveOrchestrationGraph("u1", orchestration(graphId, name), sql, { createOnly: true })));
    eq(saves.filter((r) => r.status === "fulfilled").length, 1);
    const rejected = saves.find((r) => r.status === "rejected") as PromiseRejectedResult;
    eq(rejected?.reason?.code, "changed");
    await projectionMatches(graphId);
    eq((await listGraphRevisions("u1", graphId, sql)).map((r) => r.revision), [1]);
  });

  for (const path of ["legacy", "orchestration"]) {
    await ok(`${path}: a failed child write rolls back both updates and new graphs`, async () => {
      const graphId = `graph_rollback_${path}`;
      const save = (id: string, name: string) => path === "legacy"
        ? saveGraph("u1", legacy(id, name), sql) : saveOrchestrationGraph("u1", orchestration(id, name), sql);
      await save(graphId, "initial");
      const before = await snapshot(graphId);
      // Fail after the parent, revision, nodes and some edges have been written.
      await db.exec(`CREATE FUNCTION bz019_fail_edge() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'BZ019 simulated child write failure'; END $$;
        CREATE TRIGGER bz019_fail_edge AFTER INSERT ON buzzy_graph_edges
        FOR EACH ROW EXECUTE FUNCTION bz019_fail_edge()`);
      try {
        await assert.rejects(save(graphId, "must roll back"), /BZ019 simulated child write failure/);
        assert.deepEqual(await snapshot(graphId), before, "failed update must preserve every previous row");
        await assert.rejects(save(`${graphId}_new`, "must not exist"), /BZ019 simulated child write failure/);
        assert.deepEqual(await snapshot(`${graphId}_new`), [[], [], [], []]);
      } finally {
        await db.exec("DROP TRIGGER bz019_fail_edge ON buzzy_graph_edges; DROP FUNCTION bz019_fail_edge()");
      }
      await projectionMatches(graphId);
      eq((await save(graphId, "retry")).version, 2, "retry after rollback must work without a skipped revision");
    });
  }

  await ok("neither save path can replace another account's graph or children", async () => {
    const graphId = "graph_concurrent_mixed";
    const before = await snapshot(graphId);
    await assert.rejects(saveGraph("u2", legacy(graphId, "stolen"), sql));
    await assert.rejects(saveOrchestrationGraph("u2", orchestration(graphId, "stolen"), sql));
    assert.deepEqual(await snapshot(graphId), before);
  });

  await ok("a client without transactions is refused before either save writes anything", async () => {
    const graphId = "graph_concurrent_mixed";
    const before = await snapshot(graphId);
    const noTransaction = sqlFor(db);
    await assert.rejects(saveGraph("u1", legacy(graphId, "unsafe"), noTransaction), /graph transactions/);
    await assert.rejects(saveOrchestrationGraph("u1", orchestration(graphId, "unsafe"), noTransaction), /graph transactions/);
    assert.deepEqual(await snapshot(graphId), before);
  });

  // ── deleting a graph a person created ────────────────────────────────
  // The API answered 405 to DELETE for every graph, so a scratch workflow could
  // not be removed at all. These hold the rule at the store, where the cascade
  // and the ownership check actually live.
  await ok("a stranger's delete matches nothing and leaves the graph alone", async () => {
    const r = await deleteGraph("u2", id, sql);
    eq(r, { ok: false, code: "not_found" });
    truthy(await loadGraph("u1", id, sql), "owner's graph must still exist");
  });

  await ok("a live run refuses the delete instead of being cascaded away", async () => {
    await db.query(
      "INSERT INTO buzzy_graph_runs (id, graph_id, user_id, status, spec) VALUES ($1, $2, $3, $4, $5::jsonb)",
      ["run_live", id, "u1", "running", JSON.stringify({ schema: "beezilla/orchestration", schemaVersion: 1 })],
    );
    const refused = await deleteGraph("u1", id, sql);
    eq(refused, { ok: false, code: "active_run", status: "running" });
    truthy(await loadGraph("u1", id, sql), "refused delete must not remove the graph");
    await db.query("UPDATE buzzy_graph_runs SET status = 'done', finished_at = now() WHERE id = $1", ["run_live"]);
  });

  await ok("the owner's delete takes the graph and its whole subtree", async () => {
    const nodesBefore = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM buzzy_graph_nodes WHERE graph_id = $1", [id]);
    truthy(nodesBefore.rows[0]!.n > 0, "fixture should have node rows");
    const r = await deleteGraph("u1", id, sql);
    eq(r, { ok: true, runs: 1 });
    eq(await loadGraph("u1", id, sql), null);
    eq(await listGraphRevisions("u1", id, sql), []);
    for (const table of ["buzzy_graph_nodes", "buzzy_graph_edges", "buzzy_graph_revisions", "buzzy_graph_runs"]) {
      const left = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table} WHERE graph_id = $1`, [id]);
      eq(left.rows[0]!.n, 0, `${table} should cascade`);
    }
    eq(await deleteGraph("u1", id, sql), { ok: false, code: "not_found" });
  });

  await ok("a deleted graph's id can be saved again as a new graph", async () => {
    const again = clone();
    again.id = id;
    again.name = "reused id";
    const saved = await saveOrchestrationGraph("u1", again, sql);
    eq([saved.id, saved.version], [id, 1]);
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  await db.close();
  if (fail) process.exit(1);
})();
