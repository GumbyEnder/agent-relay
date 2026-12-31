/**
 * Offline, on-disk upgrade from desktop-v0.3.7. Requires the old Git object,
 * the checkout's locked dependencies and Node 22.23.5+. No account or server.
 *   node scripts/test-desktop-db-upgrade.mjs
 *   node scripts/test-desktop-db-upgrade.mjs --move-app
 * This exercises the Node filesystem migrator, NOT the signed installer.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const shipped = "a843377929ec01128619956e95f50c26698d60a3";
const localHistory = "0055_local_graph_revisions.sql";
const script = fileURLToPath(import.meta.url);
const root = dirname(dirname(script));
const modules = ["src/lib/db.ts", "src/lib/runtime.ts", "src/lib/buzzy/graphs.ts"];
const git = (...args) => execFileSync("git", args, { cwd: root });

if (process.argv[2] === "--child") {
  await phase(process.argv[3]);
} else {
  const moved = process.argv.includes("--move-app");
  // Keep the install below the checkout for node_modules resolution. Persist
  // one disposable profile outside BOTH install paths across three processes.
  const base = mkdtempSync(join(root, ".bz-db-upgrade-"));
  const oldApp = join(base, "old app");
  const app = moved ? join(base, "new app") : oldApp;
  const start = (cwd, step) => execFileSync(process.execPath,
    ["--experimental-strip-types", script, "--child", step],
    { cwd, timeout: 120_000, stdio: "inherit" });
  try {
    const oldSql = git("ls-tree", "-r", "--name-only", shipped, "--", "migrations")
      .toString().trim().split("\n").filter(p => p.endsWith(".sql"));
    assert.equal(oldSql.length, 59);
    const files = [...modules, ...oldSql];
    for (const file of files) {
      mkdirSync(dirname(join(oldApp, file)), { recursive: true });
      writeFileSync(join(oldApp, file), git("show", shipped + ":" + file));
    }
    start(oldApp, "seed");
    const now = readdirSync(join(root, "migrations")).filter(f => f.endsWith(".sql")).sort();
    // After the web-parity catch-up the upgrade also applies main's newer web
    // migrations alongside local graph history; every shipped 0.3.7 migration and
    // the desktop-local one must still be present and apply on top of real data.
    for (const oldName of oldSql.map(p => basename(p))) assert.ok(now.includes(oldName), "missing shipped migration " + oldName);
    assert.ok(now.includes(localHistory), "missing local graph history migration");
    for (const file of [...modules, ...now.map(name => "migrations/" + name)]) {
      mkdirSync(dirname(join(app, file)), { recursive: true });
      copyFileSync(join(root, file), join(app, file));
    }
    if (!moved && process.platform !== "win32") {
      // A literal backslash in a POSIX filename simulates two different
      // sources with the same Windows basename. Never silently skip one.
      const alias = join(app, "migrations", "zz\\0001_auth.sql");
      writeFileSync(alias, "SELECT 1;");
      start(app, "collision");
      unlinkSync(alias);
    }
    start(app, "upgrade");
    start(app, "reopen");
    console.log("PASS: 0.3.7 -> desktop review -> restart; app path " + (moved ? "changed" : "unchanged"));
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function phase(step) {
  const cwd = process.cwd();
  const base = dirname(cwd);
  assert.equal(dirname(base), root);
  assert.match(basename(base), /^\.bz-db-upgrade-[a-zA-Z0-9]+$/);
  assert.ok(["old app", "new app"].includes(basename(cwd)));
  assert.ok(["seed", "collision", "upgrade", "reopen"].includes(step));
  process.env.DATABASE_URL = "";
  process.env.BZ_RUNTIME = "local";
  process.env.BZ_DATA_DIR = join(base, "fixture data");
  const [dbUrl, runtimeUrl, graphUrl] = modules.map(p => pathToFileURL(join(cwd, p)).href);
  const hooks = registerHooks({
    resolve(s, context, next) {
      if (s === "@/lib/db") return next(dbUrl, context);
      if (s === "@/lib/runtime" || (s === "./runtime" && context.parentURL === dbUrl)) {
        return next(runtimeUrl, context);
      }
      try {
        return next(s, context);
      } catch (err) {
        if (context.parentURL?.endsWith(".ts") && (s.startsWith("./") || s.startsWith("../"))) {
          const parentPath = fileURLToPath(context.parentURL);
          const relToSrc = parentPath.split(/[\\/]src[\\/]/)[1];
          if (relToSrc) {
            for (const ext of [".ts", "/index.ts"]) {
              const cand = join(root, "src", dirname(relToSrc), s + ext);
              try { return next(pathToFileURL(cand).href, context); } catch { /* try next */ }
            }
          }
        }
        throw err;
      }
    },
  });
  const db = await import(dbUrl);
  assert.equal(db.dbSource, "pglite");
  if (step === "collision") {
    await assert.rejects(globalThis.__pgBootstrapPromise__, /Duplicate migration filename: 0001_auth\.sql/);
    hooks.deregister();
    const pg = await globalThis.__pgliteInstance__;
    try {
      assert.equal((await pg.query("SELECT name FROM _migrations")).rows.length, 59);
      assert.equal((await pg.query("SELECT to_regclass('buzzy_graph_revisions') AS t")).rows[0].t, null);
      console.log("PASS: conflicting SQL names rejected before any new migration");
    } finally {
      await pg.close();
    }
    return;
  }
  const g = await import(graphUrl);
  hooks.deregister();
  const pg = await db.getPglite();
  const sql = await db.getSql();
  const owner = "fixture-author";
  const other = "fixture-other";
  const id = "graph_alpha";
  const draft = title => ({
    title, description: "Résumé, 蜂",
    nodes: [
      { key: "a", kind: "gate", title: "Check", config: { required: true }, x: 0, y: 1 },
      { key: "b", kind: "review", title: "Review", config: { note: "local" }, x: 12, y: 4 },
    ],
    edges: [{ from: "a", to: "b", kind: "gate" }],
  });
  const read = key => JSON.parse(readFileSync(join(base, key + ".json"), "utf8"));
  const record = (key, rows) => writeFileSync(join(base, key + ".json"), JSON.stringify(rows));
  const rows = async tables => {
    const result = {};
    for (const table of tables) {
      // 0063 adds nullable thumb_asset_id; ignore only that new column when
      // comparing pre-existing row contents across the upgrade.
      result[table] = JSON.parse(JSON.stringify(await sql.query("SELECT to_jsonb(t) AS row FROM " + table + " t ORDER BY id"), (k, v) => (k === "thumb_asset_id" ? undefined : v)));
    }
    return result;
  };
  const auth = ["buzzy_graphs", "buzzy_graph_nodes", "buzzy_graph_edges"];
  const runs = ["buzzy_graph_runs", "buzzy_graph_node_results"];
  const allTables = [...auth, ...runs, "buzzy_graph_revisions"];
  const list = async () => (await g.listGraphRevisions(owner, id)).map(r => r.revision);
  try {
    const ledger = await sql.query("SELECT name, applied_at::text AS at FROM _migrations ORDER BY name");
    const paths = ledger.filter(r => r.name !== basename(r.name)).length;
    console.log(step + ": " + ledger.length + " ledger entries; " + paths + " include a directory");
    const files = readdirSync("migrations").filter(f => f.endsWith(".sql")).sort();
    assert.deepEqual(ledger.map(r => basename(r.name)).sort(), files, "every SQL filename exactly once");
    if (step === "seed") {
      assert.equal((await sql.query("SELECT to_regclass('buzzy_graph_revisions') AS t"))[0].t, null);
      for (let v = 1; v <= 3; v++) {
        assert.deepEqual(await g.saveGraph(owner, { id, ...draft("Draft " + v) }), { id, version: v });
      }
      await g.saveGraph(other, { id: "graph_other", ...draft("Other author") });
      await sql.query("INSERT INTO buzzy_graphs (id,user_id,title) VALUES ('empty',$1,'Placeholder')", [owner]);
      // Frozen run state differs from the latest authored draft and must never
      // become a revision. No runner, provider or approval endpoint is invoked.
      await sql.query("INSERT INTO buzzy_graph_runs (id,graph_id,user_id,status,spec) VALUES ('r',$1,$2,'awaiting_approval',$3::jsonb)",
        [id, owner, JSON.stringify(draft("Frozen run"))]);
      await sql.query("INSERT INTO buzzy_graph_node_results (run_id,node_key,status) VALUES ('r','a','awaiting_approval')");
      record("seed", { ledger, authored: await rows(auth), pending: await rows(runs) });
      console.log("PASS: v0.3.7 saved 3 times with no revisions table, a second author, empty placeholder and pending run");
      return;
    }

    const seed = read("seed");
    assert.equal(typeof g.listGraphRevisions, "function");
    const seedKeys = new Set(seed.ledger.map(r => r.name));
    assert.deepEqual(ledger.filter(r => seedKeys.has(r.name)), seed.ledger,
      "preserve original full ledger keys and timestamps; never re-run applied migrations");
    assert.equal(ledger.filter(r => r.name === localHistory).length, 1);
    if (step === "upgrade") {
      assert.deepEqual(await rows(auth), seed.authored);
      const snapshots = await sql.query("SELECT graph_id, user_id, revision, spec, created_at = g.updated_at AS same_time FROM buzzy_graph_revisions r JOIN (SELECT id,updated_at FROM buzzy_graphs) g ON g.id=r.graph_id ORDER BY graph_id");
      assert.deepEqual(snapshots, [
        { graph_id: id, user_id: owner, revision: 3, spec: draft("Draft 3"), same_time: true },
        { graph_id: "graph_other", user_id: other, revision: 1, spec: draft("Other author"), same_time: true },
      ]);
      assert.deepEqual(await list(), [3]);
      assert.equal(await g.loadGraphRevision(owner, id, 2), null);
      assert.equal(await g.loadGraph(other, id), null);
      assert.equal(await g.loadGraphRevision(other, id, 3), null);
      assert.deepEqual(await g.listGraphRevisions(other, id), []);
      await assert.rejects(g.saveGraph(other, { id, ...draft("Wrong author") }));
      assert.deepEqual(await rows(auth), seed.authored);
      assert.deepEqual(await g.saveGraph(owner, { id, ...draft("Draft 4") }), { id, version: 4 });
      console.log("PASS: only authored heads migrated with original timestamps; no invented history; other author denied");
    }
    assert.deepEqual(await list(), [4, 3]);
    assert.equal((await g.loadGraph(owner, id))?.title ?? (await g.loadGraph(owner, id))?.spec?.title, "Draft 4");
    for (const [rev, title] of [[3, "Draft 3"], [4, "Draft 4"]]) {
      const snap = await sql.query(`SELECT r.spec->>'title' AS title FROM buzzy_graph_revisions r JOIN buzzy_graphs g ON g.id = r.graph_id WHERE r.graph_id = $1 AND g.user_id = $2 AND r.revision = $3`, [id, owner, rev]);
      assert.equal(snap[0]?.title, title, "revision snapshot bytes preserved");
    }
    assert.deepEqual(await rows(runs), seed.pending);
    const state = { ledger, data: await rows(allTables) };
    if (step === "upgrade") record("upgraded", state);
    else assert.deepEqual(state, read("upgraded"));
    console.log("PASS: " + step + ": revisions [4,3], gate and pending run intact");
  } finally {
    await pg.close();
  }
}
