/**
 * The cloud comes down; this computer stays here (src/lib/buzzy/cloudSync*.ts).
 *
 * Owner, 2026-11-30: "if you create a session, a box, anything in the cloud version, that it
 * pushes that down to your local version. But the stuff on your local version does not go to
 * the cloud version by default. And that it should know that, like the agents should know that
 * and make that clear to the user. That they have to deliberately want that change to be pushed
 * to the cloud for that to be done for them."
 *
 * Two real databases (PGlite, every migration): one is the cloud, one is a person's computer.
 * The computer talks to the cloud through a fetch that answers exactly as cloudSync.nitro.ts
 * does, calling the same functions. Proves, end to end: linking needs the person's yes on the
 * website; everything made in the cloud comes down (a conversation, its messages, the Idea
 * Board's boxes, files, documents, agents, orchestrations, memory…) with file addresses
 * pointing at this computer's copies; nothing made on the computer goes up until it is pushed
 * with confirm: true; nothing here is overwritten or deleted by what comes down; a push sends
 * exactly what was chosen and comes back down as the same thing, not a copy; and the cloud
 * never lets a computer read or write another person's rows.
 *
 * Run: npx tsx scripts/test-cloud-sync.ts
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Sql } from "../src/lib/db";
import {
  ALREADY_THE_CLOUD, COMES_DOWN, PUSH_OFF, PUSH_OFF_THERE, PUSH_ONE_THING, PUSH_QUESTION, PUSH_YES, STAYS_HERE, SYNC_KINDS, asksToPush, asksToPushEverything, rowHash, stampSql,
  asksToPushSomethingElse, cleanCloudUrl, filesComingDown, filesGoingUp, offerIdOfChoice, whereThingsLiveNote,
} from "../src/lib/buzzy/cloudSync";
import {
  approveLinkCode, collectDeviceKey, describeLinkCode, deviceOf, deviceStatus, fileForDevice, pullPage, receiveFile,
  receiveRows, startLinkCode, unlinkDevice,
} from "../src/lib/buzzy/cloudSyncCloud";
import {
  acceptOffer, bothChanged, checkLink, linkStatus, offerPush, onlyHere, pullNow, pushUnits, resolveConflict, startLink,
  cloudFileHere,
} from "../src/lib/buzzy/cloudSyncLocal";
import { getWhiteboard, saveWhiteboard, cleanWhiteboard } from "../src/lib/buzzy/whiteboards";
import { saveOrchestrationGraph } from "../src/lib/buzzy/graphs";
import { ensureSeeded } from "../src/lib/buzzy/agents";
import { DELETION_STATEMENTS } from "../src/lib/buzzy/portability";
import { patchSession } from "../src/lib/buzzy/sessionList";
import { summarizeSessionNow } from "../src/lib/buzzy/sessions";

// The computer keeps its key only where there is a real secret to lock it with (test-sweep-key-seal.ts).
process.env.BZ_KEY_SEAL_SECRET = "test-only-seal-secret-for-cloud-sync";

let pass = 0, fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 3).join(" | ")}`); }
};
const eq = (a: unknown, b: unknown, msg = "") => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error(`${msg} expected ${B}, got ${A}`);
};
const truthy = (v: unknown, msg = "expected truthy") => { if (!v) throw new Error(msg); };

/** The real summariser, with its model answering `reply` (no network: fetch is stubbed for the call). */
async function summarizeWith(sql: Sql, sessionId: string, userId: string, reply: { title: string; summary: string; category: string }) {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    model: "test-model", choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }],
  }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  try { await summarizeSessionNow(sql, sessionId, userId); } finally { globalThis.fetch = real; }
}

async function db(): Promise<{ sql: Sql; pg: PGlite }> {
  // Same parsers as src/lib/db.ts: a bigint id is a number on both drivers.
  const pg = new PGlite({ parsers: { 20: Number, 1082: (v: string) => v, 1186: (v: string) => v } });
  const dir = join(process.cwd(), "migrations");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await pg.exec(readFileSync(join(dir, f), "utf8"));
  const sqlFor = (client: Pick<PGlite, "query">): Sql => {
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      let text = "";
      strings.forEach((s, i) => { text += s + (i < values.length ? "$" + (i + 1) : ""); });
      return client.query(text, values).then((r) => r.rows);
    }) as unknown as Sql;
    sql.query = async <T>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    return sql;
  };
  const sql = sqlFor(pg);
  sql.transaction = (fn) => pg.transaction((tx) => fn(sqlFor(tx)));
  return { sql, pg };
}

const CLOUD = "https://cloud.test";
const U = "u_sam";          // the person, in the cloud
const U2 = "u_someone_else"; // another person, in the cloud
const L = "local_owner";     // the same person, on their computer

(async () => {
  const cloud = await db();
  const here = await db();
  const c = cloud.sql;
  const h = here.sql;

  /** The cloud, answering as cloudSync.nitro.ts does (same functions, same statuses). */
  let calls: string[] = [];
  /** Runs once, right after the cloud took a batch (something happens here during a push). */
  let afterBatch: (() => Promise<void>) | null = null;
  const fakeFetch = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api\/buzzy\/sync\/?/, "");
    const method = (init.method ?? "GET").toUpperCase();
    calls.push(`${method} ${path}`);
    const headers = new Headers(init.headers as HeadersInit);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const json = () => JSON.parse(String(init.body ?? "{}"));
    if (path === "device/start") return reply(200, await startLinkCode(c, { deviceName: json().name, origin: CLOUD }));
    if (path === "device/key") { const r = await collectDeviceKey(c, json().deviceCode); return reply(r.ok ? 200 : r.status, r); }
    const key = /^Bearer\s+(\S+)$/.exec(headers.get("authorization") ?? "")?.[1] ?? null;
    const device = await deviceOf(c, key);
    if (!device) return reply(401, { ok: false, code: "unlinked" });
    if (path === "device/status") return reply(200, await deviceStatus(c, device));
    if (path === "device/unlink") { await unlinkDevice(c, device.userId, device.id); return reply(200, { ok: true }); }
    if (path === "pull") {
      const r = await pullPage(c, device, u.searchParams.get("kind"), { s: u.searchParams.get("s") ?? "", k: u.searchParams.get("k") ?? "" });
      return reply(r.ok ? 200 : r.status, r);
    }
    const f = /^file\/(\d+)$/.exec(path);
    if (f && method === "GET") {
      const file = await fileForDevice(c, device, f[1]);
      if (!file) return reply(404, { ok: false, code: "not_found" });
      return new Response(new Uint8Array(file.body), { status: 200, headers: { "content-type": file.content_type ?? "application/octet-stream", "x-bz-sha256": file.sha256, "x-bz-filename": encodeURIComponent(file.filename) } });
    }
    if (path === "file" && method === "PUT") {
      const bytes = new Uint8Array(init.body as Uint8Array);
      const r = await receiveFile(c, device, {
        sha256: headers.get("x-bz-sha256"), filename: decodeURIComponent(headers.get("x-bz-filename") ?? ""),
        relPath: decodeURIComponent(headers.get("x-bz-rel-path") ?? ""), contentType: headers.get("x-bz-content-type"),
        sessionId: headers.get("x-bz-session-id"), jobId: headers.get("x-bz-job-id"),
      }, bytes);
      return reply(r.ok ? 200 : r.status, r);
    }
    if (path === "push") {
      const b = json();
      const r = await receiveRows(c, device, b.rows, b.force === true);
      const then = afterBatch;
      afterBatch = null;
      await then?.();
      return Array.isArray(r) ? reply(200, { ok: true, results: r }) : reply(r.status, r);
    }
    return reply(404, { ok: false, code: "not_found" });
  }) as unknown as typeof fetch;
  const deps = { fetch: fakeFetch, cloud: CLOUD };

  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const count = async (sql: Sql, text: string, params: unknown[] = []) => Number((await sql.query<{ n: number }>(text, params))[0]?.n ?? 0);

  console.log("\nThe words — one copy, said the same way everywhere\n");

  await ok("on a computer, agents are told it stays here until the person pushes it", () => {
    const n = whereThingsLiveNote(true);
    truthy(/stays on this computer only/.test(n), n);
    truthy(/deliberately push/.test(n) && /after they press Yes/.test(n), "the yes is named");
    truthy(/comes down here by itself/.test(n), "the other direction is named");
    truthy(/never push anything without their yes/.test(n), "never without the yes");
  });
  await ok("on the website, agents are told the cloud comes down and the app's work may be only there", () => {
    const n = whereThingsLiveNote(false);
    truthy(/comes down by itself/.test(n) && /stays on that computer until they push it/.test(n), n);
  });
  await ok("on the website, a file that was never brought here is offered the website's own intake, not the app", () => {
    const n = whereThingsLiveNote(false);
    truthy(
      /paper clip/.test(n) && /drop/.test(n) && /past/.test(n) && /do NOT send them to the/.test(n),
      "H-05: the web note must offer paper clip / drop / paste instead of Push to the cloud"
    );
    // The local note is the opposite case: there the file IS here, and push is the way out.
    truthy(!/paper clip/.test(whereThingsLiveNote(true)), "the local note keeps its own wording");
  });
  await ok("the page sentences say the rule plainly", () => {
    truthy(/only when you choose Push to the cloud/.test(STAYS_HERE));
    truthy(/comes down to this computer by itself/.test(COMES_DOWN));
    truthy(/already the cloud/.test(ALREADY_THE_CLOUD));
  });
  await ok("asking to push is recognised; questions and other sends are not", () => {
    // A typed "yes, push it" is a request too: it gets the question again, never a push.
    for (const m of ["push this to the cloud", "Can you push this conversation to the cloud?", "upload my files to my BeeZilla account",
      "Yes, push it to the cloud",
      "send everything up to the cloud", "please back this up to the cloud", "save it in the cloud", "sync this board to the website"]) {
      truthy(asksToPush(m), `should be a push: ${m}`);
    }
    for (const m of ["does what I make here go to the cloud?", "is this in the cloud?", "send this to my mom", "save this document",
      "put the recipe I found online on the board", "don't push this to the cloud", "what is cloud computing?", "how do I push to the cloud?",
      "Write a post about how to push your app to the cloud", "Plan how we move our servers to the cloud"]) {
      truthy(!asksToPush(m), `should not be a push: ${m}`);
    }
    truthy(asksToPushEverything("push everything to the cloud"));
    truthy(!asksToPushEverything("push this to the cloud"));
  });
  await ok("only a well-formed Yes press names an offer", () => {
    eq(offerIdOfChoice("cloud-push:off_0123456789abcdef01234567"), "off_0123456789abcdef01234567");
    eq(offerIdOfChoice("cloud-push:off_x"), null);
    eq(offerIdOfChoice("go"), null);
    eq(offerIdOfChoice(undefined), null);
  });
  await ok("a cloud address must be https (or this computer itself)", () => {
    eq(cleanCloudUrl("https://beezilla.net/"), "https://beezilla.net");
    eq(cleanCloudUrl("http://127.0.0.1:3141"), "http://127.0.0.1:3141");
    eq(cleanCloudUrl("http://beezilla.net"), null);
    eq(cleanCloudUrl("https://user:pw@beezilla.net"), null);
    eq(cleanCloudUrl("javascript:alert(1)"), null);
  });
  await ok("file addresses swap sides and never land on a different file", () => {
    const down = filesComingDown("see /api/buzzy/assets/5 and /api/buzzy/assets/77?x=1", (n) => (n === 5 ? 12 : null));
    eq(down, "see /api/buzzy/assets/12 and /api/buzzy/sync/cloud-file/77?x=1");
    eq(filesGoingUp(down, (n) => (n === 12 ? 5 : null)), "see /api/buzzy/assets/5 and /api/buzzy/assets/77?x=1");
    eq(filesComingDown("/api/buzzy/assets/123456", () => 9), "/api/buzzy/assets/9");
  });
  await ok("every table a computer keeps for the person goes when the account is closed", () => {
    for (const t of ["buzzy_sync_devices", "buzzy_sync_link_codes", "buzzy_sync_link", "buzzy_sync_map", "buzzy_sync_offers"]) {
      truthy(DELETION_STATEMENTS[t] && /WHERE user_id = \$1/.test(DELETION_STATEMENTS[t]!), `${t} is not in the deletion list`);
    }
  });

  await ok("migration 0085 names the agent every existing starter marker gave", async () => {
    // A database from before 0085: starters given the old way (no agent_id on the markers).
    const old = new PGlite({ parsers: { 20: Number } });
    const dir = join(process.cwd(), "migrations");
    const files = readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
    for (const f of files.filter((n) => n < "0085")) await old.exec(readFileSync(join(dir, f), "utf8"));
    await old.exec(`
      WITH m AS (INSERT INTO buzzy_agent_seed (user_id) VALUES ('old') RETURNING user_id)
      INSERT INTO buzzy_agents (id, user_id, creature, name, color) SELECT 'ag_oldbunny0001', user_id, 'bunny', 'Bunnyzilla', '#F08CA0' FROM m;
      WITH m AS (INSERT INTO buzzy_agent_starters (user_id, starter) VALUES ('old', 'code-monkey') RETURNING user_id)
      INSERT INTO buzzy_agents (id, user_id, creature, name, color, role) SELECT 'ag_oldmonkey001', user_id, 'monkey', 'Code Monkey', '#B8591F', 'coding' FROM m;
      INSERT INTO buzzy_agents (id, user_id, creature, name, color) VALUES ('ag_mine00000001', 'old', 'frog', 'Froggy', '#8CB83A');`);
    for (const f of files.filter((n) => n >= "0085")) await old.exec(readFileSync(join(dir, f), "utf8"));
    eq((await old.query("SELECT agent_id FROM buzzy_agent_seed WHERE user_id = 'old'")).rows, [{ agent_id: "ag_oldbunny0001" }]);
    eq((await old.query("SELECT agent_id FROM buzzy_agent_starters WHERE user_id = 'old'")).rows, [{ agent_id: "ag_oldmonkey001" }]);
    await old.close();
  });

  console.log("\nLinking needs the person's yes on the website\n");

  let userCode = "";
  await ok("the computer gets a code and a link to the website; nothing is linked yet", async () => {
    const r = await startLink(h, L, deps, "Sam's laptop");
    truthy(r.ok, JSON.stringify(r));
    if (!r.ok) return;
    userCode = r.userCode;
    truthy(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(userCode), userCode);
    eq(r.verifyUrl, `${CLOUD}/buzzy/cloud?code=${encodeURIComponent(userCode)}`);
    const st = await checkLink(h, L, deps);
    eq((st as { linked: boolean }).linked, false);
    eq((st as { waiting: boolean }).waiting, true);
  });
  await ok("the website shows which computer is asking, and the question", async () => {
    const d = await describeLinkCode(c, userCode.toLowerCase().replace("-", " "));
    truthy(d.ok && d.deviceName === "Sam's laptop" && /Everything in your account will come down to it/.test(d.question), JSON.stringify(d));
  });
  await ok("a yes without confirm: true links nothing", async () => {
    const r = await approveLinkCode(c, { id: U, email: "sam@example.com" }, { code: userCode });
    eq(r.ok, false);
    eq((r as { code: string }).code, "confirm_required");
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_sync_devices"), 0);
  });
  await ok("the person's yes links it; the key is kept sealed, never in clear", async () => {
    const r = await approveLinkCode(c, { id: U, email: "sam@example.com" }, { code: userCode, confirm: true });
    truthy(r.ok, JSON.stringify(r));
    const st = await checkLink(h, L, deps);
    eq((st as { linked: boolean }).linked, true);
    eq((st as { email: string }).email, "sam@example.com");
    const row = (await h`SELECT token_sealed FROM buzzy_sync_link WHERE user_id = ${L}`)[0] as { token_sealed: string };
    truthy(row.token_sealed.startsWith("v1.") && !row.token_sealed.includes("bzd1."), "the key must be sealed");
    const dev = (await c`SELECT token_hash FROM buzzy_sync_devices`)[0] as { token_hash: string };
    truthy(/^[a-f0-9]{64}$/.test(dev.token_hash), "the cloud keeps only a hash");
  });
  await ok("a code works once", async () => {
    const again = await approveLinkCode(c, { id: U2, email: "x@example.com" }, { code: userCode, confirm: true });
    eq(again.ok, false);
    eq((await collectDeviceKey(c, "bzc1.not-a-real-code-at-all-but-long-enough-to-look-real-xyz")).ok, false);
  });

  console.log("\nAnything made in the cloud comes down by itself\n");

  // The cloud: Sam's conversation with two messages, an Idea Board with boxes and a line, a
  // picture on a box, a document, an agent in a colony, an orchestration, what BeeZilla
  // remembers, a business… and someone else's conversation that must never come down.
  const png = "PNG-bytes-of-a-picture";
  const fileRow = (await c`
    INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body, session_id)
    VALUES (${U}, ${sha(png)}, 'beach.png', 'beach.png', 'image/png', ${png.length}, ${new TextEncoder().encode(png)}, 'sess_c1')
    RETURNING id`)[0] as { id: number };
  // Make the cloud's file number differ from what the computer will give it.
  await c`INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) VALUES (${U2}, ${sha("other")}, 'o.txt', 'o.txt', 5, ${new TextEncoder().encode("other")})`;
  await h`INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) VALUES (${L}, ${sha("local-a")}, 'a.txt', 'a.txt', 7, ${new TextEncoder().encode("local-a")})`;
  await h`INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) VALUES (${L}, ${sha("local-b")}, 'b.txt', 'b.txt', 7, ${new TextEncoder().encode("local-b")})`;
  const cloudFile = Number(fileRow.id);
  await c`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_c1', ${U}, 'Holiday plan')`;
  await c`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_c2', ${U}, 'Shopping list')`;
  await c`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_other', ${U2}, 'Not Sam''s')`;
  await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${U}, 'sess_c1', 'user', 'Plan a beach week')`;
  await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${U}, 'sess_c1', 'assistant', ${"Here is the beach: /api/buzzy/assets/" + cloudFile})`;
  await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${U2}, 'sess_other', 'user', 'private')`;
  const board = (cards: Array<Record<string, unknown>>) => {
    const clean = cleanWhiteboard({ v: 2, cards, links: cards.length > 1 ? [{ id: "l1", from: cards[0]!.id, to: cards[1]!.id }] : [], view: { x: 0, y: 0, z: 1 } });
    if (!clean.ok) throw new Error(clean.error);
    return clean;
  };
  const box = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, kind: "note", title, body: "", x: 10, y: 20, ...extra });
  eq((await saveWhiteboard(c, U, "sess_c1", board([box("b1", "Flights"), box("b2", "Beach", { url: `/api/buzzy/assets/${cloudFile}`, contentType: "image/png" })]), null)).ok, true);
  await c`INSERT INTO buzzy_documents (id, user_id, title) VALUES ('doc_1', ${U}, 'Packing list')`;
  await c`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES ('doc_1', 1, 'Sunscreen, hat')`;
  const officeArtifact = { filename: "packing.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytesB64: "UEsDBA==" };
  await c`UPDATE buzzy_document_versions SET artifact = ${JSON.stringify(officeArtifact)}::jsonb WHERE doc_id = 'doc_1' AND version = 1`;
  await c`INSERT INTO buzzy_agent_colonies (id, user_id, name, purpose) VALUES ('col_1', ${U}, 'Travel', 'Trips')`;
  await c`INSERT INTO buzzy_agents (id, user_id, creature, name, color, role, colony_id) VALUES ('agt_1', ${U}, 'bunny', 'Hops', '#ffd40d', 'Books trips', 'col_1')`;
  const golden = JSON.parse(readFileSync(join(process.cwd(), "scripts/fixtures/orchestration-golden.json"), "utf8"));
  const orch = await saveOrchestrationGraph(U, golden, c);
  await c`INSERT INTO buzzy_user_memory (user_id, job_id, key, value) VALUES (${U}, NULL, 'favourite colour', 'blue')`;
  await c`INSERT INTO buzzy_companies (id, user_id, name) VALUES ('co_1', ${U}, 'Sam''s Surf Shop')`;
  await c`INSERT INTO buzzy_company_facts (id, company_id, user_id, fact_key, label, value) VALUES ('cf_1', 'co_1', ${U}, 'city', 'City', 'Brighton')`;
  await c`INSERT INTO buzzy_brain_folders (user_id, path) VALUES (${U}, 'knowledge/travel')`;
  await c`INSERT INTO buzzy_asset_tags (asset_id, user_id, description, tags, tag_count) VALUES (${cloudFile}, ${U}, 'a beach', 'beach sea sand', 3)`;
  // Both sides gave Sam the starter helpers (Code Monkey and the bunny), each with its own id.
  // In the cloud Sam renamed Code Monkey and talked to it.
  await ensureSeeded(c, U);
  await ensureSeeded(h, L);
  const cloudMonkey = ((await c`SELECT id FROM buzzy_agents WHERE user_id = ${U} AND creature = 'monkey'`)[0] as { id: string }).id;
  const hereMonkey = ((await h`SELECT id FROM buzzy_agents WHERE user_id = ${L} AND creature = 'monkey'`)[0] as { id: string }).id;
  await c`UPDATE buzzy_agents SET name = 'Coder Monkey', updated_at = now() WHERE id = ${cloudMonkey}`;
  await c`INSERT INTO buzzy_sessions (id, user_id, title, agent_id) VALUES ('sess_cm', ${U}, 'Build my website', ${cloudMonkey})`;

  let localFile = 0;
  await ok("one pull brings everything of Sam's down, and nothing of anyone else's", async () => {
    const r = await pullNow(h, L, deps);
    truthy(r.ok, JSON.stringify(r));
    const s = (await h`SELECT user_id, title FROM buzzy_sessions WHERE id = 'sess_c1'`)[0] as { user_id: string; title: string };
    eq(s, { user_id: L, title: "Holiday plan" });
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_other'"), 0);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE content = 'private'"), 0);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_c1' AND user_id = $1", [L]), 2);
    const f = (await h`SELECT id, filename FROM buzzy_assets WHERE user_id = ${L} AND sha256 = ${sha(png)}`)[0] as { id: number; filename: string };
    truthy(f && f.filename === "beach.png", "the file came down");
    localFile = Number(f.id);
    truthy(localFile !== cloudFile, `the test needs the two numbers to differ (${localFile} vs ${cloudFile})`);
  });
  await ok("a message that shows the file now shows this computer's copy", async () => {
    const m = (await h`SELECT content FROM buzzy_chat_messages WHERE user_id = ${L} AND role = 'assistant' AND session_id = 'sess_c1'`)[0] as { content: string };
    eq(m.content, `Here is the beach: /api/buzzy/assets/${localFile}`);
  });
  await ok("the Idea Board comes down with its boxes and line, the picture box on this computer's file, with History", async () => {
    const b = await getWhiteboard(h, L, "sess_c1");
    truthy(b, "board came down");
    eq(b!.state.cards.map((x) => x.title), ["Flights", "Beach"]);
    eq(b!.state.cards[1]!.url, `/api/buzzy/assets/${localFile}`);
    eq(b!.state.links.length, 1);
    truthy(await count(h, "SELECT count(*)::int AS n FROM buzzy_whiteboard_versions WHERE user_id = $1 AND session_id = 'sess_c1'", [L]) >= 1, "history entry");
  });
  await ok("documents, agents, colonies, orchestrations, memory, the business and the brain come down too", async () => {
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_documents WHERE id = 'doc_1' AND user_id = $1", [L]), 1);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_document_versions WHERE doc_id = 'doc_1'"), 1);
    truthy(isDeepStrictEqual((await h`SELECT artifact FROM buzzy_document_versions WHERE doc_id = 'doc_1' AND version = 1`)[0]?.artifact, officeArtifact), "original Office bytes come down with their version");
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_agents WHERE id = 'agt_1' AND user_id = $1 AND colony_id = 'col_1'", [L]), 1);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_agent_colonies WHERE id = 'col_1' AND user_id = $1", [L]), 1);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_graphs WHERE id = $1 AND user_id = $2", [orch.id, L]), 1);
    truthy(await count(h, "SELECT count(*)::int AS n FROM buzzy_graph_nodes WHERE graph_id = $1", [orch.id]) > 0, "the orchestration's nodes are laid out here");
    eq((await h`SELECT value FROM buzzy_user_memory WHERE user_id = ${L} AND key = 'favourite colour'`)[0], { value: "blue" });
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_company_facts WHERE id = 'cf_1' AND user_id = $1", [L]), 1);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_brain_folders WHERE user_id = $1 AND path = 'knowledge/travel'", [L]), 1);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_asset_tags WHERE asset_id = $1 AND user_id = $2", [localFile, L]), 1);
  });
  await ok("the starter helpers are paired, never doubled; the cloud's rename lands on this computer's", async () => {
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_agents WHERE user_id = $1 AND creature = 'monkey'", [L]), 1, "one Code Monkey");
    // (Hops, Sam's own bunny agent from the cloud, is a second bunny on purpose.)
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_agents WHERE user_id = $1 AND creature = 'bunny' AND name = 'Bunnyzilla'", [L]), 1, "one starter bunny");
    eq((await h`SELECT id, name FROM buzzy_agents WHERE user_id = ${L} AND creature = 'monkey'`)[0], { id: hereMonkey, name: "Coder Monkey" });
    eq((await h`SELECT agent_id FROM buzzy_sessions WHERE id = 'sess_cm'`)[0], { agent_id: hereMonkey }, "the conversation is with this computer's Code Monkey");
    truthy(!(await onlyHere(h, L)).some((u) => u.kind === "agent" && u.name === "Bunnyzilla"), "an untouched starter is not 'made here'");
  });
  await ok("a computer that never had starters gets the cloud's, and never makes a second one", async () => {
    const fresh = "fresh_owner";
    await h`INSERT INTO buzzy_sync_link (user_id, cloud_url, token_sealed) SELECT ${fresh}, cloud_url, token_sealed FROM buzzy_sync_link WHERE user_id = ${L}`;
    await pullNow(h, fresh, deps);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_agents WHERE user_id = $1 AND creature = 'monkey'", [fresh]), 1);
    await ensureSeeded(h, fresh);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_agents WHERE user_id = $1 AND creature = 'monkey'", [fresh]), 1, "seeding after the pull adds no second Code Monkey");
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_agents WHERE user_id = $1 AND creature = 'bunny' AND name = 'Bunnyzilla'", [fresh]), 1, "nor a second bunny");
  });
  await ok("pulling again brings nothing twice", async () => {
    const r = await pullNow(h, L, deps) as { added: number; updated: number };
    eq([r.added, r.updated], [0, 0]);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_c1'"), 2);
  });
  await ok("every kind in the list is read without an error", async () => {
    const device = (await deviceOf(c, null)) ?? { id: "dev_x", userId: U, email: null, name: "" };
    for (const k of SYNC_KINDS) {
      const r = await pullPage(c, device, k.kind, { s: "", k: "" });
      truthy(r.ok, `${k.kind}: ${JSON.stringify(r)}`);
    }
  });

  console.log("\nWhat is made on the computer stays there by default\n");

  await h`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_l1', ${L}, 'My secret novel')`;
  await h`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content, created_at) VALUES (${L}, 'sess_l1', 'user', 'Chapter one', now() - interval '2 days')`;
  await h`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${L}, 'sess_l1', 'assistant', ${"Done: /api/buzzy/assets/" + localFile})`;
  await h`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_empty', ${L}, 'New session')`;
  eq((await saveWhiteboard(h, L, "sess_l1", board([box("n1", "Plot"), box("n2", "Cover", { url: `/api/buzzy/assets/${localFile}` })]), null)).ok, true);
  const draft = "a local draft";
  const draftId = Number(((await h`
    INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) VALUES (${L}, ${sha(draft)}, 'draft.txt', 'draft.txt', ${draft.length}, ${new TextEncoder().encode(draft)})
    RETURNING id`)[0] as { id: number }).id);

  await ok("pulling never sends what was made here", async () => {
    calls = [];
    await pullNow(h, L, deps);
    truthy(calls.every((x) => x.startsWith("GET pull") || x.startsWith("GET file/")), `a pull only reads: ${calls.filter((x) => !x.startsWith("GET pull")).join(", ")}`);
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_l1'"), 0);
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_assets WHERE filename = 'draft.txt'"), 0);
  });
  await ok("the Cloud page lists what is only here (and leaves empty conversations out)", async () => {
    const list = await onlyHere(h, L);
    const conv = list.find((u) => u.kind === "conversation" && u.id === "sess_l1");
    truthy(conv && conv.state === "made_here" && /2 messages/.test(conv.detail), JSON.stringify(conv));
    truthy(!list.some((u) => u.id === "sess_empty"), "an empty conversation is not listed");
    truthy(list.some((u) => u.kind === "file" && u.id === String(draftId)), "the local file is listed");
    truthy(!list.some((u) => u.kind === "conversation" && u.id === "sess_c1"), "what came down unchanged is not listed");
  });
  await ok("a push without the person's yes sends nothing", async () => {
    calls = [];
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_l1" }], { confirm: undefined }, deps);
    eq(r.ok, false);
    eq((r as { code: string }).code, "confirm_required");
    truthy((r as { error: string }).error.startsWith(PUSH_QUESTION));
    eq(calls.length, 0);
    const r2 = await pushUnits(h, L, [{ kind: "conversation", id: "sess_l1" }], { confirm: "true" }, deps);
    eq(r2.ok, false, "only the boolean true is a yes");
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_l1'"), 0);
  });

  console.log("\nNothing here is overwritten or deleted by what comes down\n");

  await ok("a change in the cloud comes down over a thing not changed here", async () => {
    await c`UPDATE buzzy_sessions SET title = 'Holiday plan (Spain)', updated_at = now() WHERE id = 'sess_c1'`;
    eq((await saveWhiteboard(c, U, "sess_c1", board([box("b1", "Flights"), box("b2", "Beach", { url: `/api/buzzy/assets/${cloudFile}` }), box("b3", "Hotel")]), (await getWhiteboard(c, U, "sess_c1"))!.rev)).ok, true);
    await pullNow(h, L, deps);
    eq((await h`SELECT title FROM buzzy_sessions WHERE id = 'sess_c1'`)[0], { title: "Holiday plan (Spain)" });
    eq((await getWhiteboard(h, L, "sess_c1"))!.state.cards.map((x) => x.title), ["Flights", "Beach", "Hotel"]);
  });
  await ok("changed here AND in the cloud: this computer's stays, the cloud's waits beside it", async () => {
    const mine = await getWhiteboard(h, L, "sess_c1");
    eq((await saveWhiteboard(h, L, "sess_c1", board([...mine!.state.cards, box("m1", "My own idea")]), mine!.rev)).ok, true);
    eq((await saveWhiteboard(c, U, "sess_c1", board([box("b1", "Flights"), box("b4", "Car hire")]), (await getWhiteboard(c, U, "sess_c1"))!.rev)).ok, true);
    const r = await pullNow(h, L, deps) as { conflict: number };
    truthy(r.conflict >= 1, JSON.stringify(r));
    truthy((await getWhiteboard(h, L, "sess_c1"))!.state.cards.some((x) => x.title === "My own idea"), "this computer's board is untouched");
    const waiting = await bothChanged(h, L);
    truthy(waiting.some((w) => w.kind === "board" && w.name === "Holiday plan (Spain)"), JSON.stringify(waiting));
  });
  await ok("taking the cloud's keeps this computer's in the board's History", async () => {
    const before = await count(h, "SELECT count(*)::int AS n FROM buzzy_whiteboard_versions WHERE user_id = $1 AND session_id = 'sess_c1'", [L]);
    const w = (await bothChanged(h, L)).find((x) => x.kind === "board")!;
    const r = await resolveConflict(h, L, "board", w.key, "cloud");
    truthy(r.ok, JSON.stringify(r));
    eq((await getWhiteboard(h, L, "sess_c1"))!.state.cards.map((x) => x.title), ["Flights", "Car hire"]);
    const hist = await h`SELECT state FROM buzzy_whiteboard_versions WHERE user_id = ${L} AND session_id = 'sess_c1' ORDER BY id DESC`;
    truthy(hist.length >= before, "history kept");
    truthy(hist.some((v) => JSON.stringify((v as { state: unknown }).state).includes("My own idea")), "this computer's board is in History");
  });
  await ok("keeping this computer's leaves it as a change waiting to be pushed", async () => {
    await h`UPDATE buzzy_agents SET name = 'Hopper' WHERE id = 'agt_1'`;
    await c`UPDATE buzzy_agents SET name = 'Bounce', updated_at = now() WHERE id = 'agt_1'`;
    await pullNow(h, L, deps);
    eq((await h`SELECT name FROM buzzy_agents WHERE id = 'agt_1'`)[0], { name: "Hopper" });
    const w = (await bothChanged(h, L)).find((x) => x.kind === "agent");
    truthy(w, "the agent waits for a pick");
    eq((await resolveConflict(h, L, "agent", w!.key, "here")).ok, true);
    eq((await h`SELECT name FROM buzzy_agents WHERE id = 'agt_1'`)[0], { name: "Hopper" });
    truthy((await onlyHere(h, L)).some((u) => u.kind === "agent" && u.id === "agt_1" && u.state === "changed_here"), "listed as changed here");
  });
  await ok("deleting in the cloud never deletes here", async () => {
    await c`DELETE FROM buzzy_documents WHERE id = 'doc_1'`;
    await pullNow(h, L, deps);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_documents WHERE id = 'doc_1'"), 1);
  });
  await ok("what the person deleted here does not come back", async () => {
    await h`DELETE FROM buzzy_chat_messages WHERE session_id = 'sess_c2'`;
    await h`DELETE FROM buzzy_sessions WHERE id = 'sess_c2'`;
    await c`UPDATE buzzy_sessions SET title = 'Shopping list (new)', updated_at = now() WHERE id = 'sess_c2'`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${U}, 'sess_c2', 'user', 'milk')`;
    await pullNow(h, L, deps);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_c2'"), 0);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE content = 'milk'"), 0);
  });
  await ok("a pin, a category and a typed title made in the cloud come down with the conversation", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_c3', ${U}, 'Garden')`;
    await pullNow(h, L, deps);
    eq((await h`SELECT title, title_custom, category, pinned_at FROM buzzy_sessions WHERE id = 'sess_c3'`)[0], { title: "Garden", title_custom: false, category: null, pinned_at: null });
    await c`UPDATE buzzy_sessions SET pinned_at = now(), category = 'travel', title = 'My garden', title_custom = true, updated_at = now() WHERE id = 'sess_c3'`;
    await pullNow(h, L, deps);
    eq((await h`SELECT title, title_custom, category, pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_c3'`)[0],
      { title: "My garden", title_custom: true, category: "travel", pinned: true });
  });
  await ok("a pin made here is never undone by what comes down: the cloud's change waits beside it", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_c4', ${U}, 'Recipes')`;
    await pullNow(h, L, deps);
    await h`UPDATE buzzy_sessions SET pinned_at = now() WHERE id = 'sess_c4'`;
    await c`UPDATE buzzy_sessions SET title = 'Recipes (new)', updated_at = now() WHERE id = 'sess_c4'`;
    await pullNow(h, L, deps);
    eq((await h`SELECT title, pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_c4'`)[0], { title: "Recipes", pinned: true });
    truthy((await bothChanged(h, L)).some((w) => w.kind === "conversation" && w.name === "Recipes"), "the cloud's version waits for a pick");
  });
  await ok("a conversation that came down before pins existed is not taken as changed here", () => {
    const conv = SYNC_KINDS.find((x) => x.kind === "conversation")!;
    const row = { title: "Holiday plan", job_id: null, company_id: null, agent_id: null, pinned_at: null, title_custom: true, category: "travel" };
    const before = rowHash({ ...conv, laterEdits: undefined }, row);
    eq(rowHash(conv, row), before, "no pin: the same hash as before pins");
    truthy(rowHash(conv, { ...row, pinned_at: new Date().toISOString() }) !== before, "a pin made here is a change here");
  });
  await ok("a version that came down before files were kept is not taken as changed here, and an accept still comes down", async () => {
    const kind = SYNC_KINDS.find((x) => x.kind === "document_version")!;
    const row = { content: "Sunscreen", created_at: new Date().toISOString(), parent_version: null, creator: null, brief_revision: null, expert: null, policy_version: null, review: null, accepted_at: null, accepted_by: null };
    eq(rowHash(kind, { ...row, artifact: null }), rowHash({ ...kind, laterEdits: undefined }, row), "no file: the same hash as before files were kept");
    truthy(rowHash(kind, { ...row, artifact: { bytesB64: "UEsDBA==" } }) !== rowHash(kind, { ...row, artifact: null }), "a kept file is part of the version");
    await c`INSERT INTO buzzy_documents (id, user_id, title) VALUES ('doc_plain', ${U}, 'Plain list')`;
    await c`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES ('doc_plain', 1, 'Towel')`;
    await pullNow(h, L, deps);
    await c`UPDATE buzzy_document_versions SET accepted_at = now(), accepted_by = ${U} WHERE doc_id = 'doc_plain' AND version = 1`;
    await pullNow(h, L, deps);
    eq((await h`SELECT accepted_at IS NOT NULL AS accepted FROM buzzy_document_versions WHERE doc_id = 'doc_plain'`)[0], { accepted: true }, "the accept came down");
    truthy(!(await bothChanged(h, L)).some((w) => w.kind === "document_version"), "nothing waits for a pick");
  });
  await ok("a pin and an unpin made on the website come down, though a pin is not activity", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_c5', ${U}, 'Reading list')`;
    await pullNow(h, L, deps);
    const before = (await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_c5'`)[0];
    truthy(await patchSession(c, { id: "sess_c5", userId: U, pinned: true }), "pinned on the website");
    eq((await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_c5'`)[0], before, "a pin is not activity");
    await pullNow(h, L, deps);
    eq((await h`SELECT pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_c5'`)[0], { pinned: true }, "the pin came down");
    await patchSession(c, { id: "sess_c5", userId: U, pinned: false });
    await pullNow(h, L, deps);
    eq((await h`SELECT pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_c5'`)[0], { pinned: false }, "the unpin came down");
  });
  await ok("the summariser's new title, summary and category come down, though they are not activity", async () => {
    // The last activity a minute ago, so the summariser's write is always later than it.
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES ('sess_c6', ${U}, 'New session', now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_c6', 'user', 'When should I sow the tomato seeds?'), (${U}, 'sess_c6', 'assistant', 'Six weeks before the last frost.')`;
    await pullNow(h, L, deps);
    eq((await h`SELECT title FROM buzzy_sessions WHERE id = 'sess_c6'`)[0], { title: "New session" });
    const before = (await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_c6'`)[0];
    await summarizeWith(c, "sess_c6", U, { title: "Tomato sowing dates", summary: "When to sow tomato seeds indoors.", category: "plans" });
    eq((await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_c6'`)[0], before, "a summary is not activity");
    await pullNow(h, L, deps);
    eq((await h`SELECT title, summary, category, title_custom FROM buzzy_sessions WHERE id = 'sess_c6'`)[0],
      { title: "Tomato sowing dates", summary: "When to sow tomato seeds indoors.", category: "plans", title_custom: false });
  });

  console.log("\nPushing: only what was chosen, only with the yes\n");

  await ok("with the yes, the conversation goes up with its messages, its board and its files", async () => {
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_l1" }], { confirm: true }, deps);
    truthy(r.ok, JSON.stringify(r));
    eq((await c`SELECT user_id, title FROM buzzy_sessions WHERE id = 'sess_l1'`)[0], { user_id: U, title: "My secret novel" });
    const msgs = await c`SELECT content, created_at FROM buzzy_chat_messages WHERE session_id = 'sess_l1' ORDER BY created_at`;
    eq(msgs.length, 2);
    truthy(Date.now() - new Date(String((msgs[0] as { created_at: unknown }).created_at)).getTime() > 36 * 3600_000, "a message keeps the time it was written");
    const beach = Number(((await c`SELECT id FROM buzzy_assets WHERE user_id = ${U} AND sha256 = ${sha(png)}`)[0] as { id: number }).id);
    eq((msgs[1] as { content: string }).content, `Done: /api/buzzy/assets/${beach}`, "the file is named by its cloud number");
    const b = await getWhiteboard(c, U, "sess_l1");
    eq(b!.state.cards.map((x) => x.title), ["Plot", "Cover"]);
    eq(b!.state.cards[1]!.url, `/api/buzzy/assets/${beach}`);
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_assets WHERE filename = 'draft.txt'"), 0, "a file not chosen stays here");
  });
  await ok("pushed again: nothing new to send", async () => {
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_l1" }], { confirm: true }, deps);
    truthy(r.ok && (r as { pushed: number }).pushed === 0, JSON.stringify(r));
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_l1'"), 2);
  });
  await ok("what was pushed comes back down as the same thing, not a copy", async () => {
    await pullNow(h, L, deps);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_l1'"), 1);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_l1'"), 2);
    truthy(!(await onlyHere(h, L)).some((u) => u.id === "sess_l1"), "no longer only here");
  });
  await ok("a new message here in a conversation from the cloud is pushed on its own", async () => {
    await h`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${L}, 'sess_c1', 'user', 'Add snorkels')`;
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_c1");
    truthy(u && u.state === "changed_here" && /1 message/.test(u.detail), JSON.stringify(u));
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_c1" }], { confirm: true }, deps);
    truthy(r.ok, JSON.stringify(r));
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_c1' AND content = 'Add snorkels'"), 1);
  });
  await ok("a push never overwrites a cloud change it has not seen (cloud_changed)", async () => {
    await h`UPDATE buzzy_sessions SET title = 'Novel (draft 2)' WHERE id = 'sess_l1'`;
    await c`UPDATE buzzy_sessions SET title = 'Novel (edited online)', updated_at = now() WHERE id = 'sess_l1'`;
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_l1" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: Array<{ code: string }> }).refused.some((x) => x.code === "cloud_changed"), JSON.stringify(r));
    eq((await c`SELECT title FROM buzzy_sessions WHERE id = 'sess_l1'`)[0], { title: "Novel (edited online)" });
  });
  await ok("a summary the summariser wrote here goes up, and the cloud keeps when the conversation was last used", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, title_custom, updated_at) VALUES ('sess_q1', ${U}, 'Bake sale', true, now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q1', 'user', 'What should we bake for the school sale?'), (${U}, 'sess_q1', 'assistant', 'Cupcakes and flapjacks sell best.')`;
    await pullNow(h, L, deps);
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q1"), "just came down: nothing changed here");
    await summarizeWith(h, "sess_q1", L, { title: "Bake sale", summary: "Planning the school bake sale.", category: "plans" });
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q1");
    truthy(u && u.state === "changed_here" && /summary/.test(u.detail), JSON.stringify(u));
    const before = (await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_q1'`)[0];
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q1" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0 && (r as { pushed: number }).pushed > 0, JSON.stringify(r));
    eq((await c`SELECT title, summary, category FROM buzzy_sessions WHERE id = 'sess_q1'`)[0],
      { title: "Bake sale", summary: "Planning the school bake sale.", category: "plans" });
    eq((await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_q1'`)[0], before, "a summary is not activity, in the cloud either");
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q1"), "once pushed, no longer changed here");
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q1")), "nothing to pick between");
  });
  await ok("a pin made here goes up without moving the conversation up the cloud's list", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES ('sess_q2', ${U}, 'Packing list', now() - interval '1 minute')`;
    await pullNow(h, L, deps);
    truthy(await patchSession(h, { id: "sess_q2", userId: L, pinned: true }), "pinned here");
    await patchSession(h, { id: "sess_q2", userId: L, pinned: false });
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q2"), "pinned and unpinned again: nothing to push");
    await patchSession(h, { id: "sess_q2", userId: L, pinned: true });
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q2");
    truthy(u && u.state === "changed_here" && /pin/.test(u.detail), JSON.stringify(u));
    const before = (await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_q2'`)[0];
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q2" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0, JSON.stringify(r));
    eq((await c`SELECT pinned_at IS NOT NULL AS pinned, meta_changed_at IS NOT NULL AS seen FROM buzzy_sessions WHERE id = 'sess_q2'`)[0],
      { pinned: true, seen: true }, "pinned in the cloud, and its stamp moved for the other computers");
    eq((await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_q2'`)[0], before, "a pin is not activity, in the cloud either");
  });
  await ok("renamed here while the cloud's summariser wrote a summary: no clash, the name waits to go up", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, title_custom, updated_at) VALUES ('sess_q3', ${U}, 'Garden plan', true, now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q3', 'user', 'What can I plant in May?'), (${U}, 'sess_q3', 'assistant', 'Beans, courgettes and sweetcorn.')`;
    await pullNow(h, L, deps);
    truthy(await patchSession(h, { id: "sess_q3", userId: L, title: "Garden plan (May)" }), "renamed here");
    await summarizeWith(c, "sess_q3", U, { title: "Planting in May", summary: "What to plant in May.", category: "plans" });
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q3")), "nothing to pick between");
    eq((await h`SELECT title, title_custom, summary, category FROM buzzy_sessions WHERE id = 'sess_q3'`)[0],
      { title: "Garden plan (May)", title_custom: true, summary: "What to plant in May.", category: "plans" }, "the name typed here stays; the summary came down");
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q3");
    truthy(u && u.state === "changed_here" && /name/.test(u.detail), JSON.stringify(u));
    const before = (await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_q3'`)[0];
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q3" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0, JSON.stringify(r));
    eq((await c`SELECT title, title_custom, summary, category FROM buzzy_sessions WHERE id = 'sess_q3'`)[0],
      { title: "Garden plan (May)", title_custom: true, summary: "What to plant in May.", category: "plans" });
    truthy(JSON.stringify((await c`SELECT updated_at::text AS u FROM buzzy_sessions WHERE id = 'sess_q3'`)[0]) !== JSON.stringify(before),
      "a rename is activity: the conversation moves up the cloud's list");
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q3"), "once pushed, no longer changed here");
  });
  const waitABit = () => new Promise<void>((done) => { setTimeout(done, 10); });
  await ok("pinned here while the cloud's summariser renamed it: no clash, the new name comes down, the pin waits to go up", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES ('sess_q4', ${U}, 'Trip ideas', now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q4', 'user', 'Where should we go in June?'), (${U}, 'sess_q4', 'assistant', 'The coast is lovely then.')`;
    await pullNow(h, L, deps);
    truthy(await patchSession(h, { id: "sess_q4", userId: L, pinned: true }), "pinned here");
    await summarizeWith(c, "sess_q4", U, { title: "June coast trip", summary: "Planning a June trip to the coast.", category: "plans" });
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q4")), "nothing to pick between");
    eq((await h`SELECT title, title_custom, summary, category, pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_q4'`)[0],
      { title: "June coast trip", title_custom: false, summary: "Planning a June trip to the coast.", category: "plans", pinned: true },
      "the new name and summary came down; the pin stays");
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q4");
    truthy(u && u.state === "changed_here" && /pin/.test(u.detail), JSON.stringify(u));
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q4" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0, JSON.stringify(r));
    eq((await c`SELECT title, title_custom, pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_q4'`)[0],
      { title: "June coast trip", title_custom: false, pinned: true });
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q4"), "once pushed, no longer changed here");
  });
  await ok("named here by the summariser while the cloud pinned it: no clash, the pin comes down, the name waits to go up", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES ('sess_q5', ${U}, 'Recipe swap', now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q5', 'user', 'Can I use honey instead of sugar?'), (${U}, 'sess_q5', 'assistant', 'Yes, use a little less.')`;
    await pullNow(h, L, deps);
    await summarizeWith(h, "sess_q5", L, { title: "Honey instead of sugar", summary: "Swapping sugar for honey in baking.", category: "plans" });
    truthy(await patchSession(c, { id: "sess_q5", userId: U, pinned: true }), "pinned in the cloud");
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q5")), "nothing to pick between");
    eq((await h`SELECT title, title_custom, summary, pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_q5'`)[0],
      { title: "Honey instead of sugar", title_custom: false, summary: "Swapping sugar for honey in baking.", pinned: true },
      "the name made here stays; the pin came down");
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q5");
    truthy(u && u.state === "changed_here" && /name/.test(u.detail), JSON.stringify(u));
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q5" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0, JSON.stringify(r));
    eq((await c`SELECT title, title_custom, summary, pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_q5'`)[0],
      { title: "Honey instead of sugar", title_custom: false, summary: "Swapping sugar for honey in baking.", pinned: true });
  });
  await ok("both summarisers renamed it: no clash, the name from the newer summary stays", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES
      ('sess_q6', ${U}, 'Old car', now() - interval '1 minute'), ('sess_q9', ${U}, 'Garden shed', now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q6', 'user', 'What is my old car worth?'), (${U}, 'sess_q6', 'assistant', 'About two thousand.'),
      (${U}, 'sess_q9', 'user', 'How do I build a shed?'), (${U}, 'sess_q9', 'assistant', 'Start with a level base.')`;
    await pullNow(h, L, deps);
    // Old car: the cloud's summary first, then this computer's (newer, so its name stays).
    // Garden shed: this computer's summary first, then the cloud's (newer, so its name comes down).
    await summarizeWith(c, "sess_q6", U, { title: "Selling the old car", summary: "Selling an old car.", category: "plans" });
    await summarizeWith(h, "sess_q9", L, { title: "Shed plans", summary: "Planning a shed.", category: "plans" });
    await waitABit();
    await summarizeWith(h, "sess_q6", L, { title: "Car sale price", summary: "What the old car would sell for.", category: "plans" });
    await summarizeWith(c, "sess_q9", U, { title: "Building a garden shed", summary: "How to build a garden shed.", category: "plans" });
    await pullNow(h, L, deps);
    const clashes = JSON.stringify(await bothChanged(h, L));
    truthy(!clashes.includes("sess_q6") && !clashes.includes("sess_q9"), "nothing to pick between: " + clashes);
    eq((await h`SELECT title, summary FROM buzzy_sessions WHERE id = 'sess_q6'`)[0],
      { title: "Car sale price", summary: "What the old car would sell for." }, "the newer summary here keeps its name");
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q6");
    truthy(u && u.state === "changed_here" && /name/.test(u.detail), JSON.stringify(u));
    eq((await h`SELECT title, summary FROM buzzy_sessions WHERE id = 'sess_q9'`)[0],
      { title: "Building a garden shed", summary: "How to build a garden shed." }, "the cloud's newer summary brings its name");
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q9"), "nothing of it left to push");
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q6" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0, JSON.stringify(r));
    eq((await c`SELECT title, title_custom, summary FROM buzzy_sessions WHERE id = 'sess_q6'`)[0],
      { title: "Car sale price", title_custom: false, summary: "What the old car would sell for." });
  });
  await ok("named here by the summariser while a name was typed in the cloud: no clash, the typed name comes down", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES ('sess_q13', ${U}, 'Bike repair', now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q13', 'user', 'How do I fix a flat tyre?'), (${U}, 'sess_q13', 'assistant', 'Find the hole, then patch it.')`;
    await pullNow(h, L, deps);
    await summarizeWith(h, "sess_q13", L, { title: "Fixing a flat tyre", summary: "Patching a flat bike tyre.", category: "plans" });
    truthy(await patchSession(c, { id: "sess_q13", userId: U, title: "Bike stuff" }), "named in the cloud");
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q13")), "nothing to pick between");
    eq((await h`SELECT title, title_custom, summary FROM buzzy_sessions WHERE id = 'sess_q13'`)[0],
      { title: "Bike stuff", title_custom: true, summary: "Patching a flat bike tyre." }, "the typed name came down; the summary made here stays");
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q13");
    truthy(u && u.state === "changed_here" && /summary/.test(u.detail), JSON.stringify(u));
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q13" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0, JSON.stringify(r));
    eq((await c`SELECT title, title_custom, summary FROM buzzy_sessions WHERE id = 'sess_q13'`)[0],
      { title: "Bike stuff", title_custom: true, summary: "Patching a flat bike tyre." });
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q13"), "once pushed, no longer changed here");
  });
  await ok("named here by hand while the cloud's summariser renamed it: no clash, the typed name stays and goes up", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES ('sess_q14', ${U}, 'Paint colours', now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q14', 'user', 'Which paint suits a small kitchen?'), (${U}, 'sess_q14', 'assistant', 'A light warm white.')`;
    await pullNow(h, L, deps);
    truthy(await patchSession(h, { id: "sess_q14", userId: L, title: "Kitchen paint" }), "named here");
    await summarizeWith(c, "sess_q14", U, { title: "Choosing kitchen paint", summary: "Picking paint for a small kitchen.", category: "plans" });
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q14")), "nothing to pick between");
    eq((await h`SELECT title, title_custom, summary, category FROM buzzy_sessions WHERE id = 'sess_q14'`)[0],
      { title: "Kitchen paint", title_custom: true, summary: "Picking paint for a small kitchen.", category: "plans" },
      "the name typed here stays; the summary came down");
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q14");
    truthy(u && u.state === "changed_here" && /name/.test(u.detail), JSON.stringify(u));
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q14" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0, JSON.stringify(r));
    eq((await c`SELECT title, title_custom, summary FROM buzzy_sessions WHERE id = 'sess_q14'`)[0],
      { title: "Kitchen paint", title_custom: true, summary: "Picking paint for a small kitchen." });
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q14"), "once pushed, no longer changed here");
  });
  await ok("a summary written here after the cloud's stays here, and goes up", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, title_custom, updated_at) VALUES ('sess_q7', ${U}, 'Book club', true, now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q7', 'user', 'Which book next month?'), (${U}, 'sess_q7', 'assistant', 'A short mystery would suit everyone.')`;
    await pullNow(h, L, deps);
    await summarizeWith(c, "sess_q7", U, { title: "Book club", summary: "Older summary from the cloud.", category: "plans" });
    await waitABit();
    await summarizeWith(h, "sess_q7", L, { title: "Book club", summary: "Newer summary written here.", category: "plans" });
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q7")), "nothing to pick between");
    eq((await h`SELECT summary FROM buzzy_sessions WHERE id = 'sess_q7'`)[0], { summary: "Newer summary written here." }, "the newer summary stays");
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q7");
    truthy(u && u.state === "changed_here" && /summary/.test(u.detail), JSON.stringify(u));
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q7" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0 && (r as { pushed: number }).pushed > 0, JSON.stringify(r));
    eq((await c`SELECT summary FROM buzzy_sessions WHERE id = 'sess_q7'`)[0], { summary: "Newer summary written here." });
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q7"), "once pushed, no longer changed here");
  });
  await ok("a summary written here after the question was asked stays here, and goes up next time", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, title_custom, updated_at) VALUES ('sess_q8', ${U}, 'Move house', true, now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q8', 'user', 'When should we book the van?'), (${U}, 'sess_q8', 'assistant', 'About a month before.')`;
    await pullNow(h, L, deps);
    await summarizeWith(h, "sess_q8", L, { title: "Move house", summary: "First summary.", category: "plans" });
    const o = await offerPush(h, L, { sessionId: "sess_q8", everything: false }, deps);
    const offer = offerIdOfChoice(o.options?.[0]?.value);
    truthy(offer, o.text);
    await waitABit();
    await summarizeWith(h, "sess_q8", L, { title: "Move house", summary: "Second summary.", category: "plans" });
    const said = (await acceptOffer(h, L, offer!, deps)).text;
    truthy(/Still only on this computer/.test(said), said);
    eq((await c`SELECT summary FROM buzzy_sessions WHERE id = 'sess_q8'`)[0], { summary: "First summary." }, "what the question showed went");
    const u = (await onlyHere(h, L)).find((x) => x.id === "sess_q8");
    truthy(u && u.state === "changed_here" && /summary/.test(u.detail), JSON.stringify(u));
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q8" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0, JSON.stringify(r));
    eq((await c`SELECT summary FROM buzzy_sessions WHERE id = 'sess_q8'`)[0], { summary: "Second summary." });
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q8"), "once pushed, no longer changed here");
  });
  await ok("pinned on both sides before a sync: no clash, one pin on both", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, title_custom, updated_at) VALUES ('sess_q10', ${U}, 'Tax return', true, now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q10', 'user', 'When is the tax deadline?'), (${U}, 'sess_q10', 'assistant', 'The end of April.')`;
    await pullNow(h, L, deps);
    truthy(await patchSession(c, { id: "sess_q10", userId: U, pinned: true }), "pinned in the cloud");
    await waitABit();
    truthy(await patchSession(h, { id: "sess_q10", userId: L, pinned: true }), "pinned here too, a moment later");
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q10")), "nothing to pick between");
    const pinMs = async (s: Sql) =>
      (await s`SELECT floor(extract(epoch FROM pinned_at) * 1000)::bigint::text AS p FROM buzzy_sessions WHERE id = 'sess_q10'`)[0]?.p;
    const here = await pinMs(h);
    truthy(here, "still pinned here");
    eq(here, await pinMs(c), "the cloud's pin time came down: one pin, the same on both");
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q10"), "nothing of it left to push");
  });
  await ok("the same name typed on both sides: no clash", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, title_custom, updated_at) VALUES ('sess_q11', ${U}, 'Bike', true, now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q11', 'user', 'Which bike should I buy?'), (${U}, 'sess_q11', 'assistant', 'A hybrid suits town and trail.')`;
    await pullNow(h, L, deps);
    truthy(await patchSession(c, { id: "sess_q11", userId: U, title: "New bike" }), "renamed in the cloud");
    truthy(await patchSession(h, { id: "sess_q11", userId: L, title: "New bike" }), "the same name typed here");
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q11")), "nothing to pick between");
    eq((await h`SELECT title, title_custom FROM buzzy_sessions WHERE id = 'sess_q11'`)[0], { title: "New bike", title_custom: true });
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q11"), "nothing of it left to push");
  });
  await ok("a name typed here that the cloud's summariser chose too stays typed, and the typed mark goes up", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES ('sess_q12', ${U}, 'New session', now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES
      (${U}, 'sess_q12', 'user', 'My bike chain keeps slipping'), (${U}, 'sess_q12', 'assistant', 'The chain may be worn.')`;
    await pullNow(h, L, deps);
    await summarizeWith(c, "sess_q12", U, { title: "Bike repair", summary: "Fixing a slipping bike chain.", category: "plans" });
    eq((await c`SELECT title, title_custom FROM buzzy_sessions WHERE id = 'sess_q12'`)[0], { title: "Bike repair", title_custom: false }, "named by the cloud's summariser");
    truthy(await patchSession(h, { id: "sess_q12", userId: L, title: "Bike repair" }), "the same name typed here");
    await pullNow(h, L, deps);
    truthy(!(await bothChanged(h, L)).some((w) => JSON.stringify(w).includes("sess_q12")), "nothing to pick between");
    eq((await h`SELECT title, title_custom, summary FROM buzzy_sessions WHERE id = 'sess_q12'`)[0],
      { title: "Bike repair", title_custom: true, summary: "Fixing a slipping bike chain." }, "typed here, so it stays typed; the summary came down");
    truthy((await onlyHere(h, L)).some((x) => x.id === "sess_q12"), "the typed mark still waits to go up");
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_q12" }], { confirm: true }, deps);
    truthy(r.ok, JSON.stringify(r));
    eq((await c`SELECT title, title_custom FROM buzzy_sessions WHERE id = 'sess_q12'`)[0], { title: "Bike repair", title_custom: true }, "typed in the cloud too");
    truthy(!(await onlyHere(h, L)).some((x) => x.id === "sess_q12"), "nothing of it left to push");
  });
  await ok("the agent kept here, once pushed, replaces the cloud's", async () => {
    const r = await pushUnits(h, L, [{ kind: "agent", id: "agt_1" }], { confirm: true }, deps);
    truthy(r.ok && (r as { pushed: number }).pushed >= 1, JSON.stringify(r));
    eq((await c`SELECT name, user_id FROM buzzy_agents WHERE id = 'agt_1'`)[0], { name: "Hopper", user_id: U });
  });

  console.log("\nAsking in a conversation: BeeZilla asks, only the press of Yes pushes\n");

  await h`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_l2', ${L}, 'Birthday party')`;
  await h`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${L}, 'sess_l2', 'user', 'Ideas for a party')`;
  let offerId = "";
  await ok("the offer names what would go and waits", async () => {
    const o = await offerPush(h, L, { sessionId: "sess_l2", everything: false }, deps);
    truthy(o.text.startsWith(PUSH_QUESTION) && /Birthday party/.test(o.text) && /stays on this computer only/.test(o.text), o.text);
    eq(o.options?.map((x) => x.label), [PUSH_YES, "Not now"]);
    offerId = offerIdOfChoice(o.options![0]!.value) ?? "";
    truthy(offerId, "the Yes carries the offer");
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_l2'"), 0, "nothing went yet");
  });
  await ok("the press of Yes pushes exactly that, once", async () => {
    const said = (await acceptOffer(h, L, offerId, deps)).text;
    truthy(/^Pushed to the cloud: “Birthday party”/.test(said), said);
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_l2'"), 1);
    const again = (await acceptOffer(h, L, offerId, deps)).text;
    truthy(/expired/.test(again), again);
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_l1' AND title = 'Novel (draft 2)'"), 0, "nothing else went");
  });
  await ok("a Yes sends exactly what the question showed; what came after stays here", async () => {
    await h`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_l4', ${L}, 'Diary')`;
    await h`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${L}, 'sess_l4', 'user', 'Monday')`;
    const o = await offerPush(h, L, { sessionId: "sess_l4", everything: false }, deps);
    const first = offerIdOfChoice(o.options![0]!.value)!;
    // After the question: a private line, a new name (BeeZilla names a conversation by itself
    // after its first answer), and the first line edited.
    await h`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${L}, 'sess_l4', 'user', 'Tuesday: something private')`;
    await h`UPDATE buzzy_sessions SET title = 'My week' WHERE id = 'sess_l4'`;
    const r = await acceptOffer(h, L, first, deps);
    truthy(/^Pushed to the cloud: “My week”/.test(r.text) && /Still only on this computer, because it changed after I asked: 1 message, its name/.test(r.text), r.text);
    eq((await c`SELECT title FROM buzzy_sessions WHERE id = 'sess_l4'`)[0], { title: "Diary" }, "the name the question showed");
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_l4' AND content = 'Monday'"), 1);
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_l4' AND content LIKE 'Tuesday%'"), 0, "the private line stayed here");
    const left = (await onlyHere(h, L)).find((u) => u.id === "sess_l4");
    truthy(left && /1 message/.test(left.detail) && /its name/.test(left.detail), JSON.stringify(left));
  });
  await ok("the question counts from the very copy it froze; a file changed after it is not sent", async () => {
    await h`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_l5', ${L}, 'Recipes')`;
    await h`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${L}, 'sess_l5', 'user', 'Pancakes')`;
    const body = "photo-of-pancakes";
    const fid = Number(((await h`
      INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body, session_id) VALUES (${L}, ${sha(body)}, 'pancakes.png', 'pancakes.png', ${body.length}, ${new TextEncoder().encode(body)}, 'sess_l5')
      RETURNING id`)[0] as { id: number }).id);
    const o = await offerPush(h, L, { sessionId: "sess_l5", everything: false }, deps);
    truthy(/1 message, 1 file/.test(o.text), o.text);
    // After the question, the picture's bytes are swapped (no normal path does this; the push must
    // still never send what was not shown).
    const other = "a-different-picture";
    await h`UPDATE buzzy_assets SET body = ${new TextEncoder().encode(other)}, bytes = ${other.length} WHERE id = ${fid}`;
    const r = await acceptOffer(h, L, offerIdOfChoice(o.options![0]!.value)!, deps);
    truthy(/pancakes\.png \(It changed on this computer after it was chosen/.test(r.text), r.text);
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_assets WHERE filename = 'pancakes.png'"), 0, "the changed file did not go");
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_l5' AND content = 'Pancakes'"), 1, "the message did");
  });
  await ok("asked for one document or file in a conversation, BeeZilla says where that is done", () => {
    truthy(asksToPushSomethingElse("push my document to the cloud"));
    truthy(asksToPushSomethingElse("upload my files to my BeeZilla account"));
    truthy(!asksToPushSomethingElse("push this conversation to the cloud"));
    truthy(!asksToPushSomethingElse("push this to the cloud"));
    truthy(!asksToPushSomethingElse("push everything to the cloud"));
    truthy(/Push to the cloud next to it/.test(PUSH_ONE_THING));
  });
  await ok("a long conversation goes up in batches, every message", async () => {
    await h`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_long', ${L}, 'Long chat')`;
    await h.query(`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content)
                   SELECT $1, 'sess_long', CASE WHEN g % 2 = 0 THEN 'user' ELSE 'assistant' END, 'line ' || g FROM generate_series(1, 1200) g`, [L]);
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_long" }], { confirm: true }, deps);
    truthy(r.ok && (r as { refused: unknown[] }).refused.length === 0, JSON.stringify(r).slice(0, 300));
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_long'"), 1200);
  });
  const setMode = (sql: Sql, who: string, mode: string) =>
    sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${who}, ${mode}) ON CONFLICT (user_id) DO UPDATE SET mode = ${mode}`;
  await ok("in Lockdown nothing goes up, and what the website makes still comes down", async () => {
    await h`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_lock', ${L}, 'Locked chat')`;
    await h.query(`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content)
                   SELECT $1, 'sess_lock', CASE WHEN g % 2 = 0 THEN 'user' ELSE 'assistant' END, 'line ' || g FROM generate_series(1, 1200) g`, [L]);
    const asked = offerIdOfChoice((await offerPush(h, L, { sessionId: "sess_lock", everything: false }, deps)).options![0]!.value)!;
    await setMode(h, L, "lockdown");
    calls = [];
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_lock" }], { confirm: true }, deps);
    eq([r.ok, (r as { status: number }).status, (r as { code: string }).code], [false, 403, "lockdown"]);
    const o = await offerPush(h, L, { sessionId: "sess_lock", everything: false }, deps);
    eq([o.text, o.options], [PUSH_OFF, undefined]);
    eq((await acceptOffer(h, L, asked, deps)).text, PUSH_OFF, "a Yes to a question from before Lockdown");
    eq((await linkStatus(h, L)).pushOff, PUSH_OFF);
    eq(calls, [], "nothing was asked of the cloud");
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_lock'"), 0);
    await c`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_down', ${U}, 'Made on the website')`;
    await pullNow(h, L, deps);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_down'"), 1);
  });
  await ok("Lockdown switched on during a push: the next batch stays here, and goes after Lockdown", async () => {
    const inCloud = () => count(c, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE session_id = 'sess_lock'");
    await setMode(h, L, "advocate");
    afterBatch = async () => { await setMode(h, L, "lockdown"); };
    calls = [];
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_lock" }], { confirm: true }, deps);
    eq(calls, ["POST push"], "one batch of three");
    truthy(r.ok && r.refused.some((x) => x.code === "lockdown") && /Only part of “Locked chat” went/.test(r.said), JSON.stringify(r));
    eq(await inCloud(), 499, "the conversation and its first messages");
    await setMode(h, L, "advocate");
    const rest = await pushUnits(h, L, [{ kind: "conversation", id: "sess_lock" }], { confirm: true }, deps);
    truthy(rest.ok && rest.refused.length === 0, JSON.stringify(rest).slice(0, 300));
    eq(await inCloud(), 1200, "every message, none twice");
  });
  await ok("new search words for a file on the website come down (any update moves sync_at)", async () => {
    await c`UPDATE buzzy_asset_tags SET description = 'a sunny beach' WHERE asset_id = ${cloudFile}`;
    await pullNow(h, L, deps);
    eq((await h`SELECT description FROM buzzy_asset_tags WHERE asset_id = ${localFile}`)[0], { description: "a sunny beach" });
  });
  await ok("a message that arrives before its conversation waits for it, never left out", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_late', ${U}, 'Arrived late')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${U}, 'sess_late', 'user', 'first words')`;
    // This round has already read conversations past it (as if it was made a moment after).
    const link = (await h`SELECT cursors FROM buzzy_sync_link WHERE user_id = ${L}`)[0] as { cursors: Record<string, unknown> };
    const kept = link.cursors.conversation;
    await h`UPDATE buzzy_sync_link SET cursors = jsonb_set(cursors, '{conversation}', ${JSON.stringify({ s: "2999-01-01T00:00:00.000000Z", k: "" })}::jsonb) WHERE user_id = ${L}`;
    await pullNow(h, L, deps);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE content = 'first words'"), 0, "not yet: its conversation is not here");
    await h`UPDATE buzzy_sync_link SET cursors = jsonb_set(cursors, '{conversation}', ${JSON.stringify(kept)}::jsonb) WHERE user_id = ${L}`;
    await pullNow(h, L, deps);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_late'"), 1);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE content = 'first words'"), 1, "the message came down with it");
  });
  await ok("in Open, the offer says a pushed board is shared with everyone", async () => {
    await c`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${U}, 'open') ON CONFLICT (user_id) DO UPDATE SET mode = 'open'`;
    await h`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_l3', ${L}, 'Mood board')`;
    await h`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${L}, 'sess_l3', 'user', 'colours')`;
    const o = await offerPush(h, L, { sessionId: "sess_l3", everything: false }, deps);
    truthy(/shared with everyone signed in/.test(o.text), o.text);
  });

  console.log("\nThe cloud never trusts a computer\n");

  const device = (await c`SELECT id, user_id, email, name FROM buzzy_sync_devices WHERE revoked_at IS NULL LIMIT 1`)[0] as { id: string; user_id: string; email: string; name: string };
  const dev = { id: device.id, userId: device.user_id, email: device.email, name: device.name };
  await ok("an account in Lockdown on the website takes nothing from any computer", async () => {
    await setMode(c, U, "lockdown");
    await c`UPDATE buzzy_sync_devices SET last_push_at = NULL WHERE id = ${dev.id}`;
    const secret = "never-to-arrive";
    const rows = await receiveRows(c, dev, [{ kind: "conversation", key: ["sess_never"], local: '["sess_never"]', values: { title: "Never" }, base: null }], true);
    const file = await receiveFile(c, dev, { sha256: sha(secret), filename: "never.txt" }, new TextEncoder().encode(secret));
    eq([rows, file], [
      { ok: false, status: 403, code: "lockdown", error: PUSH_OFF_THERE },
      { ok: false, status: 403, code: "lockdown", error: PUSH_OFF_THERE },
    ]);
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_never'"), 0);
    eq(await count(c, "SELECT count(*)::int AS n FROM buzzy_assets WHERE filename = 'never.txt'"), 0);
    eq((await c`SELECT last_push_at FROM buzzy_sync_devices WHERE id = ${dev.id}`)[0], { last_push_at: null });
    const r = await pushUnits(h, L, [{ kind: "conversation", id: "sess_l3" }], { confirm: true }, deps);
    eq([r.ok, (r as { error: string }).error], [false, PUSH_OFF_THERE], "the computer says which side it is");
    await setMode(c, U, "advocate");
  });
  await ok("a push cannot touch someone else's conversation", async () => {
    const r = await receiveRows(c, dev, [{ kind: "conversation", key: ["sess_other"], local: '["sess_other"]', values: { title: "pwned" }, base: null }], true);
    truthy(Array.isArray(r) && r[0]!.ok === false && r[0]!.code === "not_yours", JSON.stringify(r));
    eq((await c`SELECT title, user_id FROM buzzy_sessions WHERE id = 'sess_other'`)[0], { title: "Not Sam's", user_id: U2 });
  });
  await ok("nor add messages to it, nor a board", async () => {
    const r = await receiveRows(c, dev, [
      { kind: "message", key: [null], local: '["999"]', values: { session_id: "sess_other", role: "user", content: "x" }, base: null },
      { kind: "board", key: ["sess_other"], local: '["sess_other"]', values: { state: { v: 2, cards: [], links: [], view: { x: 0, y: 0, z: 1 } } }, base: null },
    ], true);
    truthy(Array.isArray(r) && r.every((x) => !x.ok && x.code === "not_yours"), JSON.stringify(r));
  });
  await ok("an id in the values is never the owner: the key's account is", async () => {
    const r = await receiveRows(c, dev, [{ kind: "conversation", key: ["sess_new"], local: '["sess_new"]', values: { title: "Mine", user_id: U2, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), summary_messages: 0 }, base: null }]);
    truthy(Array.isArray(r) && r[0]!.ok, JSON.stringify(r));
    eq((await c`SELECT user_id FROM buzzy_sessions WHERE id = 'sess_new'`)[0], { user_id: U });
  });
  await ok("a computer that does not know pins yet leaves the cloud's pin, category and typed title alone", async () => {
    await c`UPDATE buzzy_sessions SET pinned_at = now(), category = 'travel', title_custom = true WHERE id = 'sess_new'`;
    const r = await receiveRows(c, dev, [{ kind: "conversation", key: ["sess_new"], local: '["sess_new"]', values: { title: "Mine again", summary_messages: 0 }, base: null }], true);
    truthy(Array.isArray(r) && r[0]!.ok, JSON.stringify(r));
    eq((await c`SELECT title, title_custom, category, pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_new'`)[0],
      { title: "Mine again", title_custom: true, category: "travel", pinned: true });
  });
  await ok("a computer that has not seen a pin made on the website cannot push over it", async () => {
    const conv = SYNC_KINDS.find((x) => x.kind === "conversation")!;
    // Made a minute ago: the test database's clock counts whole milliseconds, so a pin in the
    // same millisecond as the row's making would leave its stamp unchanged.
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES ('sess_pin', ${U}, 'Trip', now() - interval '1 minute')`;
    const seen = String((await c.query<{ s: string }>(`SELECT ${stampSql(conv)} AS s FROM buzzy_sessions t WHERE t.id = 'sess_pin'`))[0]!.s);
    await patchSession(c, { id: "sess_pin", userId: U, pinned: true });
    const r = await receiveRows(c, dev, [{ kind: "conversation", key: ["sess_pin"], local: '["sess_pin"]', values: { title: "Trip", pinned_at: null, title_custom: false, summary_messages: 0 }, base: seen }]);
    truthy(Array.isArray(r) && r[0]!.ok === false && r[0]!.code === "cloud_changed", JSON.stringify(r));
    eq((await c`SELECT pinned_at IS NOT NULL AS pinned FROM buzzy_sessions WHERE id = 'sess_pin'`)[0], { pinned: true }, "the website's pin stays");
  });
  await ok("a computer that has not seen the summariser's new title cannot push the old one over it", async () => {
    const conv = SYNC_KINDS.find((x) => x.kind === "conversation")!;
    await c`INSERT INTO buzzy_sessions (id, user_id, title, updated_at) VALUES ('sess_auto', ${U}, 'New session', now() - interval '1 minute')`;
    await c`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${U}, 'sess_auto', 'user', 'Plan the bake sale')`;
    const seen = String((await c.query<{ s: string }>(`SELECT ${stampSql(conv)} AS s FROM buzzy_sessions t WHERE t.id = 'sess_auto'`))[0]!.s);
    await summarizeWith(c, "sess_auto", U, { title: "Bake sale plan", summary: "Planning the school bake sale.", category: "plans" });
    const r = await receiveRows(c, dev, [{ kind: "conversation", key: ["sess_auto"], local: '["sess_auto"]', values: { title: "New session", summary_messages: 0 }, base: seen }]);
    truthy(Array.isArray(r) && r[0]!.ok === false && r[0]!.code === "cloud_changed", JSON.stringify(r));
    eq((await c`SELECT title, title_custom FROM buzzy_sessions WHERE id = 'sess_auto'`)[0], { title: "Bake sale plan", title_custom: false }, "the summariser's title stays, still automatic");
  });
  await ok("a title a computer from before typed titles changes is kept as typed; one it leaves alone stays automatic", async () => {
    await c`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_old', ${U}, 'Notes'), ('sess_same', ${U}, 'Errands')`;
    const r = await receiveRows(c, dev, [
      { kind: "conversation", key: ["sess_old"], local: '["sess_old"]', values: { title: "Wedding speech", summary_messages: 0 }, base: null },
      { kind: "conversation", key: ["sess_same"], local: '["sess_same"]', values: { title: "Errands", summary_messages: 0 }, base: null },
    ], true);
    truthy(Array.isArray(r) && r.every((x) => x.ok), JSON.stringify(r));
    eq(await c`SELECT id, title, title_custom FROM buzzy_sessions WHERE id IN ('sess_old', 'sess_same') ORDER BY id`,
      [{ id: "sess_old", title: "Wedding speech", title_custom: true }, { id: "sess_same", title: "Errands", title_custom: false }]);
  });
  await ok("a conversation a computer from before typed titles makes keeps its own name as typed; an unnamed one stays automatic", async () => {
    const r = await receiveRows(c, dev, [
      { kind: "conversation", key: ["sess_oldnew"], local: '["sess_oldnew"]', values: { title: "Wedding toast", summary_messages: 0 }, base: null },
      { kind: "conversation", key: ["sess_oldblank"], local: '["sess_oldblank"]', values: { title: "New session", summary_messages: 0 }, base: null },
    ]);
    truthy(Array.isArray(r) && r.every((x) => x.ok), JSON.stringify(r));
    eq(await c`SELECT id, title, title_custom FROM buzzy_sessions WHERE id IN ('sess_oldnew', 'sess_oldblank') ORDER BY id`,
      [{ id: "sess_oldblank", title: "New session", title_custom: false }, { id: "sess_oldnew", title: "Wedding toast", title_custom: true }]);
  });
  await ok("unknown kinds and unknown columns are refused or ignored", async () => {
    const r = await receiveRows(c, dev, [{ kind: "buzzy_user_ai_keys", key: ["x"], local: "x", values: {}, base: null }]);
    truthy(Array.isArray(r) && r[0]!.code === "unknown_kind", JSON.stringify(r));
    const r2 = await receiveRows(c, dev, [{ kind: "memory", key: ["1"], local: '["1"]', values: { key: "k", value: "v" }, base: null }]);
    truthy(Array.isArray(r2) && r2[0]!.code === "unknown_kind", "memory is not pushable");
  });
  await ok("a file pushed damaged is refused", async () => {
    const r = await receiveFile(c, dev, { sha256: sha("something else"), filename: "x.txt" }, new TextEncoder().encode("hello"));
    eq(r.ok, false);
    eq((r as { code: string }).code, "damaged");
  });
  await ok("a file named by its cloud number is fetched once, then shown from here", async () => {
    const other = "fresh picture";
    const id = Number(((await c`INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) VALUES (${U}, ${sha(other)}, 'p.png', 'p.png', ${other.length}, ${new TextEncoder().encode(other)}) RETURNING id`)[0] as { id: number }).id);
    const r = await cloudFileHere(h, L, id, deps);
    truthy(r.ok, JSON.stringify(r));
    const again = await cloudFileHere(h, L, id, deps);
    eq(again, r);
    const refused = await cloudFileHere(h, L, 99999, deps);
    eq(refused.ok, false);
  });

  console.log("\nUnlinking\n");

  await ok("unlinked on the website: the computer stops, keeps everything, and says so", async () => {
    await unlinkDevice(c, U, dev.id);
    const r = await pullNow(h, L, deps);
    eq(r.ok, false);
    const st = await linkStatus(h, L);
    eq(st.linked, false);
    truthy(/unlinked on the website/.test(st.note), st.note);
    eq(await count(h, "SELECT count(*)::int AS n FROM buzzy_sessions WHERE id = 'sess_c1'"), 1, "what came down stays");
    const push = await pushUnits(h, L, [{ kind: "conversation", id: "sess_l3" }], { confirm: true }, deps);
    eq((push as { code: string }).code, "not_linked");
  });

  console.log(`\ncloud-sync: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
