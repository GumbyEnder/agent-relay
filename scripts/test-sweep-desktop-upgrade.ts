// npx tsx scripts/test-sweep-desktop-upgrade.ts
// Someone who has the BeeZilla app from before (0.3.5, 0.3.7, or a build of the desktop line since)
// opens this one: their database is brought up to date in place, on disk, with what they had
// saved intact, and it ends up exactly like a fresh install's. The old app's SQL is still in
// migrations/ under the same names; it must stay byte for byte what those installs already ran.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What the desktop line ran, in order, each with the start of its SHA-256 (line ends as \n). */
const RAN = `
  0001_auth:f953cacc448c 0002_board:21ff1f51c9e2 0003_projects:543dcd170b68 0004_ops_p0_p2:192ab49bcfef 0005_operator_roles:f11a439052d9
  0006_board_owners:d0743d12b036 0007_agent_is_demo:f0b624f2f83d 0008_board_agents:03546c14b709 0009_key_suffix:1439ecf36f8e
  0010_board_archive:b4bec3c87eeb 0011_key_ciphertext:67590d0eb6ff 0012_operator_prefs:3e90a85ff550 0013_mission_usage:647ccede971b
  0014_team_tenancy_sketch:2d665f85c946 0015_user_admin:c33d6b07d442 0016_buzzy_chat:8ce310971484 0017_buzzy_sessions:8ad8f8888f0f
  0018_buzzy_backfill_sessions:be21df15d5f1 0019_buzzy_jobs:8ebe4b6874a1 0020_buzzy_companies:92d8fe71a81e 0021_buzzy_company_facts:c53801284950
  0022_buzzy_papers:f2e695e48cfe 0023_events_cold:cf0ce29ac94b 0024_buzzy_message_usage:4ff688d873a9 0025_buzzy_templates_memory:94f93970c737
  0026_buzzy_job_events:4ac1c40890a0 0027_buzzy_scheduled_connections:cb96d0b726bb 0028_buzzy_documents:64c32d9fd8c0
  0029_buzzy_document_provenance:d76e275fb42e 0030_buzzy_attempts:223a26c5ec88 0031_buzzy_contacts:72b2aefbe0f6 0032_buzzy_share_links:d266aabe9beb
  0033_buzzy_document_decisions:36ad4acd7910 0034_buzzy_connection_scope:e77033b36659 0035_buzzy_outbound_actions:b9040fcf1935
  0036_buzzy_telemetry:fd28ebfb1b05 0037_buzzy_team:bacb7c5d1c86 0038_buzzy_delegations:d8786955eadd 0039_buzzy_voice_metrics:265dc3b5f0a9
  0039_recipe_seal_bundles:920ebc44a747 0040_buzzy_tool_calls:9336dc67e745 0040_recipe_seal_licenses:69248e6d5b08
  0041_buzzy_session_recency:8ff16e4a9ffd 0041_recipe_seal_tokens:5644551ade85 0042_buzzy_session_activity_repair:8ef8c2d6843d
  0042_recipe_seal_metering:20cba70e7c8a 0043_recipe_seal_structural_guards:db7902c76d77 0044_recipe_listing:b452fc20d273
  0045_honey_drops_wallet:1f9ee7759f12 0046_buzzy_turn_lane:ce2da0aee0d6 0046_recipe_ratings:237ada2969d1 0047_buzzy_speech_time:3f3c33f0d527
  0047_recipe_blobs:54c20dd22c00 0048_buzzy_assets:7374867fb9f5 0049_buzzy_graphs:7c6817a71a54 0050_buzzy_frontier:ad73650d2e08
  0051_inference_entitlements:c6a607931bc6 0052_buzzy_project_deliverables:d939392c69d2 0054_buzzy_music_edits:4ee7d73879aa
  0055_local_graph_revisions:ce0d7ad3d99f
`.trim().split(/\s+/).map((x) => x.split(":") as [string, string]);
// What each app had run.
const LATER = new Set(["0054_buzzy_music_edits", "0055_local_graph_revisions"]);
const STARTS: Record<string, string[]> = {
  "0.3.5": RAN.map(([n]) => n).filter((n) => !LATER.has(n)),
  "0.3.7": RAN.map(([n]) => n).filter((n) => n !== "0055_local_graph_revisions"),
  "desktop line": RAN.map(([n]) => n),
};
/** The Postgres inside PGlite: a data folder opens only in the major version that made it. */
const PGLITE_LINE = "0.5."; // 0.5.x is Postgres 18; 0.6.0 is 19 and would refuse every installed app's folder
const root = fileURLToPath(new URL("..", import.meta.url));
const read = (name: string) => readFileSync(join(root, "migrations", `${name}.sql`), "utf8").replace(/\r\n/g, "\n");
const now = readdirSync(join(root, "migrations")).filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, -4)).sort((a, b) => `/${a}.sql`.localeCompare(`/${b}.sql`));

const start = process.env.UPGRADE_FROM;
if (!start) {
  assert.deepEqual([STARTS["0.3.5"]!.length, STARTS["0.3.7"]!.length, RAN.length], [58, 59, 60]);
  for (const [name, hash] of RAN) {
    assert.ok(now.includes(name), `${name}.sql is gone, and installed apps have run it`);
    assert.equal(createHash("sha256").update(read(name)).digest("hex").slice(0, 12), hash, `${name}.sql was changed after installed apps ran it: put it back and add a new file`);
  }
  console.log(`  ok   the ${RAN.length} files installed apps have run are here, unchanged (${now.length - RAN.length} new)`);
  const website = readFileSync(join(root, "scripts/migrate.mjs"), "utf8");
  assert.match(website, /APP_ONLY = new Set\(\["0055_local_graph_revisions\.sql"\]\)/, "the app's own file is not run on the website's database");
  assert.match(website, /!APP_ONLY\.has\(f\)/);
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as { packages: Record<string, { version?: string }> };
  const pglite = lock.packages["node_modules/@electric-sql/pglite"]?.version ?? "";
  assert.ok(pglite.startsWith(PGLITE_LINE), `PGlite ${pglite} may hold another Postgres than the one installed apps' data folders were made with: they need a way over first`);
  console.log(`  ok   PGlite ${pglite} opens what 0.5.4, the installed apps' version, wrote`);
  let bad = 0;
  for (const from of Object.keys(STARTS)) {
    const env = { ...process.env, UPGRADE_FROM: from, BZ_RUNTIME: "local", BZ_DATA_DIR: mkdtempSync(join(tmpdir(), "bz-upgrade-")), DATABASE_URL: "" };
    if (spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], { cwd: root, stdio: "inherit", env }).status !== 0) bad++;
    rmSync(env.BZ_DATA_DIR, { recursive: true, force: true, maxRetries: 5 });
  }
  console.log(bad ? `FAIL: ${bad} upgrade(s)` : "PASS: every installed app upgrades in place");
  process.exit(bad ? 1 : 0);
}

const { PGlite } = await import("@electric-sql/pglite");
type Pg = InstanceType<typeof PGlite>;
const rowsOf = async <T = Record<string, unknown>>(pg: Pg, text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows;
const dataDir = process.env.BZ_DATA_DIR!;
const apply = async (pg: Pg, names: string[], recorded: (n: string) => string) => {
  await pg.exec("create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())");
  for (const n of names) {
    await pg.transaction(async (tx) => {
      await tx.exec(read(n));
      await tx.query("insert into _migrations (name) values ($1)", [recorded(n)]);
    });
  }
};

// ── the old app: its schema, and what a person had saved in it ──
const pg = new PGlite({ dataDir });
await pg.waitReady;
// Older Windows apps recorded the whole install path as the name.
await apply(pg, STARTS[start]!, (n) => (start === "0.3.5" ? `C:\\Users\\someone\\BeeZilla\\resources\\app\\migrations\\${n}.sql` : `${n}.sql`));
const flow = { title: "Weekly quotes", nodes: [{ key: "a", kind: "gate", x: 1, y: 2 }, { key: "b", kind: "review" }], edges: [{ from: "a", to: "b", kind: "gate" }] };
await pg.exec(`
  insert into "user" (id, name, email, "emailVerified") values ('local_owner', 'Owner', 'owner@beezilla.local', true);
  insert into buzzy_sessions (id, user_id, title) values ('s1', 'local_owner', 'Fence quote');
  insert into buzzy_jobs (id, user_id, title, status, data) values ('j1', 'local_owner', 'Fence quote', 'Deliverable ready', '{"draft":"The quote, 蜂"}');
  insert into buzzy_chat_messages (user_id, job_id, session_id, role, content) values
    ('local_owner', 'j1', 's1', 'user', 'Quote a fence'), ('local_owner', 'j1', 's1', 'assistant', 'Here it is');
  insert into buzzy_user_memory (user_id, job_id, key, value) values ('local_owner', 'j1', 'challenge', 'A broken fence');
  insert into buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body) values ('local_owner', 'abc', 'a.png', 'a.png', 'image/png', 3, '\\x010203');
  insert into buzzy_scheduled_jobs (id, user_id, name, prompt, cadence, next_run_at) values ('sch_1', 'local_owner', 'Monday note', 'Write the note', 'weekly', now() + interval '3 days');
  insert into ar_projects (id, name, slug) values ('p1', 'My board', 'my-board');
  insert into ar_missions (id, project_id, title, column_id, updated_at) values ('m1', 'p1', 'Paint the gate', 'running', now() - interval '9 days');
`);
await pg.query("insert into buzzy_graphs (id, user_id, title, version, spec) values ('graph_old', 'local_owner', $1, 3, $2::jsonb)", [flow.title, JSON.stringify(flow)]);
await pg.exec("insert into buzzy_graph_nodes (id, graph_id, node_key, kind) values ('n1', 'graph_old', 'a', 'gate'), ('n2', 'graph_old', 'b', 'review')");
// The desktop line kept a version with every save.
if (start === "desktop line") await pg.exec("insert into buzzy_graph_revisions (graph_id, user_id, revision, spec) select id, user_id, version, spec from buzzy_graphs");
const TABLES = ['"user"', "buzzy_sessions", "buzzy_jobs", "buzzy_chat_messages", "buzzy_user_memory", "buzzy_assets", "buzzy_scheduled_jobs", "ar_projects", "ar_missions", "buzzy_graphs", "buzzy_graph_nodes"];
const columns = Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await rowsOf<{ c: string }>(pg,
  "select quote_ident(column_name) as c from information_schema.columns where table_schema = 'public' and table_name = $1 order by 1", [t.replaceAll('"', "")])).map((r) => r.c)])));
const saved = async (db: Pg) => { await db.exec("set time zone 'UTC'"); return Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, await rowsOf(db, `select ${columns[t]!.map((c: string) => `${c}::text as ${c}`).join(", ")} from ${t} order by id::text`)]))); };
const before = await saved(pg);
for (const t of TABLES) assert.ok((before[t] as unknown[]).length > 0, `${t} has something to lose`);

// ── this app opens it, through the same code the app runs ──
await pg.exec("set time zone 'Etc/GMT+5'"); // PGlite before 0.5.12 kept the computer's own zone
(globalThis as { __pgliteInstance__?: Promise<Pg> }).__pgliteInstance__ = Promise.resolve(pg);
const began = Date.now();
const { getSql } = await import("../src/lib/db");
await getSql();
const took = Date.now() - began;
assert.equal((await rowsOf<{ z: string }>(pg, "select current_setting('TimeZone') as z"))[0]!.z, "UTC", "days and months are counted as on the website");
const ran = await rowsOf<{ name: string }>(pg, "select name from _migrations");
assert.equal(ran.length, now.length, "every file is recorded once, and none was run a second time under a shorter name");
assert.deepEqual(await saved(pg), before, "what they had saved is what they have");
const history = await rowsOf<{ revision: number; spec: { title: string } }>(pg, "select revision, spec from buzzy_graph_revisions where graph_id = 'graph_old'");
assert.deepEqual(history.map((r) => [r.revision, r.spec.title]), [[3, flow.title]], "their flow is in the history");

// ── and it is the database a fresh install has ──
const shape = async (db: Pg) => ({
  columns: await rowsOf(db, `select table_name, column_name, data_type, udt_name, is_nullable, column_default from information_schema.columns
    where table_schema = 'public' order by table_name, column_name`),
  constraints: await rowsOf(db, `select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
    where connamespace = 'public'::regnamespace order by 1, 2`),
  indexes: await rowsOf(db, "select indexname, indexdef from pg_indexes where schemaname = 'public' order by 1"),
  triggers: await rowsOf(db, "select tgrelid::regclass::text as t, tgname, pg_get_triggerdef(oid) as def from pg_trigger where not tgisinternal order by 1, 2"),
  functions: await rowsOf(db, "select proname, pg_get_functiondef(p.oid) as def from pg_proc p where pronamespace = 'public'::regnamespace and prokind = 'f' order by 1, 2"),
});
const fresh = new PGlite();
await fresh.waitReady;
const freshBegan = Date.now();
await apply(fresh, now, (n) => `${n}.sql`);
const freshTook = Date.now() - freshBegan;
const [upgraded, wanted] = [await shape(pg), await shape(fresh)];
await fresh.close();
for (const part of Object.keys(wanted) as Array<keyof typeof wanted>) assert.deepEqual(upgraded[part], wanted[part], `${part} are a fresh install's`);
await pg.close();

// ── closed and opened again, from the disk (the local stand-in for PGlite keeps nothing there) ──
let disk = "not checked: no database files here";
if (existsSync(join(dataDir, "PG_VERSION"))) {
  const again = new PGlite({ dataDir });
  await again.waitReady;
  assert.deepEqual(await saved(again), before, "it is all there after a restart");
  await again.close();
  disk = "there after a restart";
}
// The app waits 60 s for its first start (scripts/beezilla-local.mjs); leave most of that to a slower disk.
assert.ok(took < 30_000 && freshTook < 30_000, `the database took ${took} ms to upgrade and ${freshTook} ms to make`);
console.log(`  ok   from ${start}: ${now.length - STARTS[start]!.length} new files in ${took} ms (a fresh database: ${freshTook} ms), rows and shape right; ${disk}`);
process.exit(0);
