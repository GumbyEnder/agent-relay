/**
 * The Orchestration Store lists open-source orchestrations (#604 / CR-50).
 *
 * Part of what #767 (060e7ed0) left unwritten, per docs/decisions/
 * CR-50-ORCHESTRATION-STORE.md option (b): open source only, and it moves no
 * money. Pinned here, on an in-memory database with every migration:
 *
 *   - nothing is listed without `confirm: true` — a stored `share` on an area is
 *     a preference, never consent (the pageShare.ts:269-270 pattern);
 *   - open-source only, structurally: the table has no price, charge, payout or
 *     Drops column; `terms` is CHECKed to 'open'; a body carrying a price or a
 *     term is ignored — there is nothing for money to land in;
 *   - the copy is built server-side from the person's own rows: the area's graph
 *     (anchor geometry mirrored from the board), "Who it serves" left blank even
 *     when the board holds it, private paths never leaving, the conversation card
 *     never riding along;
 *   - one live listing per person, board and area; listing again updates the copy;
 *     turning it off empties it and the store front and search_inspiration stop
 *     reading it; only Open lists — Advocate, Lockdown and the desktop runtime
 *     refuse; the store front never says whose account a listing came from;
 *   - the store joins search_inspiration, as its header has always said;
 *   - deleting the account deletes the listings;
 *   - the coming-soon state is replaced: no "Coming soon" promise left in the sell
 *     flow, the area tag says "· listed" / "· ready to list", the confirm window
 *     says in words that copies already opened cannot be recalled, and the board
 *     lists through the store endpoint with the confirm.
 *
 * Run: npx tsx scripts/test-store-listings.ts   (wired into test:ci)
 */
import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as wb from "../src/lib/buzzy/whiteboards";
import { LISTING_ID_RE, MAX_LIVE_LISTINGS, PERSON_WITHHELD, storeListingsRoute } from "../src/lib/buzzy/storeListings";
import { searchInspiration } from "../src/lib/buzzy/inspirationSearch";
import { deleteAccountData, DELETION_STATEMENTS } from "../src/lib/buzzy/portability";
import type { Sql } from "../src/lib/db";

let pass = 0;
let fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
};

// ── an in-memory database, every migration ────────────────────────────────
const db = new PGlite();
const dir = join(process.cwd(), "migrations");
for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
  try { await db.exec(readFileSync(join(dir, f), "utf8")); }
  catch (e) { console.error(`migration ${f} failed: ${(e as Error).message}`); process.exit(1); }
}
const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
  let text = "";
  strings.forEach((s, i) => { text += s + (i < values.length ? "$" + (i + 1) : ""); });
  return db.query(text, values).then((r) => r.rows);
}) as unknown as Sql;
(sql as unknown as { query: unknown }).query = (text: string, params?: unknown[]) => db.query(text, params ?? []).then((r) => r.rows);

const card = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, kind: "note", title: id, body: "", url: "", contentType: "", x: 0, y: 0, ...extra });
const saveBoard = async (user: string, boardId: string, cards: Record<string, unknown>[], links: Record<string, unknown>[] = []) => {
  const clean = wb.cleanWhiteboard({ v: 2, cards, links, view: { x: 0, y: 0, z: 1 } });
  assert.ok(clean.ok, "board cleans");
  const existing = await wb.getWhiteboard(sql, user, boardId);
  const saved = await wb.saveWhiteboard(sql, user, boardId, clean as wb.CleanBoard, existing ? existing.rev : null);
  assert.ok(saved.ok, "board saved");
};
const route = (user: string, method: string, rest: string, body?: unknown, query = "", env: Record<string, string | undefined> = {}) =>
  storeListingsRoute(sql, user, method, rest, new URLSearchParams(query), body, env);
const mode = (user: string, m: string) => db.query("INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode", [user, m]);
const listings = async (user: string) => (await db.query("SELECT * FROM buzzy_store_listings WHERE user_id = $1 ORDER BY created_at", [user])).rows as Array<Record<string, unknown>>;
// The route's answers, typed: body is Record<string, unknown> at the edge.
interface Answer { id: string; title: string; cardCount: number; examples: string; mine: boolean; terms: string }
const oneListing = (r: { body: Record<string, unknown> }) => r.body.listing as Answer;
const manyListings = (r: { body: Record<string, unknown> }) => r.body.listings as Answer[];
// Everyone starts on Advocate now (owner, 2026-11-28), and only Open lists. The people in
// these tests chose Open (and said yes to it), except where a test says otherwise.
for (const u of ["u1", "u2", "u3", "u4"]) await mode(u, "open");
await mode("u5", "advocate");
await mode("u6", "lockdown");

// A conversation with one area holding an orchestration: a note with a web link,
// a person card ("Who it serves" must stay yours), a picture with a private path,
// the board's own chat card, and a note outside the area.
await db.query("INSERT INTO buzzy_sessions (id, user_id, title) VALUES ($1, $2, $3)", ["sess_a1", "u1", "Bakery launch"]);
await saveBoard("u1", "sess_a1", [
  card("c-area", { kind: "area", title: "The launch", w: 400, h: 300, x: 0, y: 0 }),
  card("c-note", { title: "Menu ideas", body: "Sourdough & rye", url: "https://example.com/menu", x: 10, y: 10 }),
  card("c-person", { kind: "person", title: "Bakery owners", body: "SECRET who-it-serves", x: 200, y: 10 }),
  card("c-pic", { kind: "image", title: "Shop front", url: "/api/buzzy/assets/9", thumb: "/api/buzzy/assets/9?thumb=1", x: 10, y: 200 }),
  card("chat", { title: "The talk", body: "board talk", x: 300, y: 200 }),
  card("c-out", { title: "Outside the area", body: "not in it", x: 900, y: 900 }),
], [{ id: "l1", from: "c-note", to: "c-pic" }, { id: "l2", from: "c-note", to: "c-out" }]);
// An empty area elsewhere on the board, and u1's second board for the ownership tests.
await db.query("INSERT INTO buzzy_sessions (id, user_id, title) VALUES ($1, $2, $3)", ["sess_a2", "u1", "Second board"]);
await saveBoard("u1", "sess_a2", [card("c-empty", { kind: "area", title: "Empty", w: 200, h: 150, x: 0, y: 0 })]);
await db.query("INSERT INTO buzzy_sessions (id, user_id, title) VALUES ($1, $2, $3)", ["sess_b2", "u2", "Not yours"]);
await saveBoard("u2", "sess_b2", [card("d-area", { kind: "area", title: "Theirs", w: 400, h: 300, x: 0, y: 0 }), card("d-note", { title: "Theirs too", x: 10, y: 10 })]);

console.log("\nThe Orchestration Store — open-source listings\n");

// Pinned by presence, not by rank: a later migration (0105_buzzy_scheduled_graph_arm.sql,
// CR-43 / #882) legitimately takes the newest number, so asserting 0104 sorts last would
// fail on every PR that adds one. The invariant this test guards is that the
// store-listings migration exists in the sequence.
await ok("the migration is there", () => {
  const names = readdirSync(dir).filter((n) => n.endsWith(".sql"));
  assert.ok(names.includes("0104_buzzy_store_listings.sql"), "0104_buzzy_store_listings.sql is present");
});

await ok("nothing is listed without the confirmation", async () => {
  for (const body of [
    { board: "sess_a1", area: "c-area" },
    { board: "sess_a1", area: "c-area", confirm: "yes" },
    { board: "sess_a1", area: "c-area", confirm: 1 },
    null, "x",
  ]) {
    const r = await route("u1", "POST", "", body);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "confirm_needed");
  }
  assert.equal((await listings("u1")).length, 0, "a skipped confirm makes nothing");
});

await ok("the table has no column for money anywhere, and terms can only be open", async () => {
  const cols = await db.query(
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'buzzy_store_listings'",
  );
  const names = (cols.rows as Array<{ column_name: string }>).map((r) => r.column_name);
  for (const bad of names) {
    assert.ok(!/price|charge|pay|drop|honey|money|wallet|ledger|split|payout|fee|cost|balance|credit|debit/i.test(bad), `no money column: ${bad}`);
  }
  await assert.rejects(
    db.query("INSERT INTO buzzy_store_listings (id, user_id, board_id, area_id, terms, snapshot) VALUES ('slst_0000000000000000', 'u9', 'talk', 'a', 'drops', '{}')"),
    "terms is CHECKed to 'open'",
  );
});

await ok("a body carrying a price or a term is ignored — open source only", async () => {
  const r = await route("u1", "POST", "", {
    board: "sess_a1", area: "c-area", examples: "yes", confirm: true,
    terms: "drops", price: 99, priceHoneyDrops: 99, split_bp: { author: 7000, platform: 3000 },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.created, true);
  const rows = await listings("u1");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].terms, "open", "the terms are written by the route, never read from the request");
  // listedAt is the route's own clock, never read from the request — and its
  // milliseconds contain "99" on 19 of every 1000 POSTs (99, 199, … 899,
  // 990–999), which used to trip the money scan below as a false leak
  // (#931, verify run 51836657071). Neutralise the clock; the scan still
  // runs on everything the request could feed.
  const json = JSON.stringify({ ...(rows[0].snapshot as Record<string, unknown>), listedAt: "" });
  assert.ok(!json.includes("price") && !json.includes("99") && !json.includes("split_bp"), "nothing for money to land in");
  assert.ok(Number(rows[0].bytes) > 0, "the copy is counted");
});

await ok("the copy is the area's graph, built from the person's own rows", async () => {
  const rows = await listings("u1");
  const snap = rows[0].snapshot as { v: number; title: string; about: string; nodes: Array<Record<string, unknown>>; links: Array<Record<string, unknown>> };
  assert.equal(snap.v, 1);
  assert.equal(snap.title, "The launch");
  assert.equal(snap.about, "Sourdough & rye", "a short description: the first card's own words");
  const ids = snap.nodes.map((c) => String(c.id));
  assert.ok(ids.includes("c-note") && ids.includes("c-person") && ids.includes("c-pic"));
  assert.ok(!ids.includes("c-out"), "a card outside the area is not in it (anchor geometry, mirrored from the board)");
  assert.ok(!ids.includes("chat"), "the board's own talk never rides along");
  const person = snap.nodes.find((c) => c.id === "c-person")!;
  assert.equal(person.title, "Who it serves", "enforced server-side, not just printed");
  assert.equal(person.body, PERSON_WITHHELD);
  const json = JSON.stringify(snap);
  assert.ok(!json.includes("Bakery owners") && !json.includes("SECRET who-it-serves"), "the person's own words never leave");
  assert.ok(!json.includes("/api/buzzy/assets"), "a private path of ours never leaves");
  assert.equal((snap.nodes.find((c) => c.id === "c-note") as { url: string }).url, "https://example.com/menu", "only a web address survives as a link");
  assert.deepEqual(snap.links, [{ from: "c-note", to: "c-pic" }], "lines between listed cards only");
  assert.ok(Number(rows[0].bytes) > 0, "the copy is counted");
});

await ok("the store front shows live listings, newest first, and never says whose they are", async () => {
  const mine = await route("u1", "GET", "");
  assert.equal(mine.status, 200);
  const mineRows = manyListings(mine);
  assert.equal(mineRows.length, 1);
  assert.equal(mineRows[0].mine, true);
  assert.equal(mineRows[0].title, "The launch");
  assert.equal(mineRows[0].cardCount, 3);
  assert.ok(!("user_id" in (mine.body.listings[0] as object)) && !("userId" in (mine.body.listings[0] as object)), "the account is not in the answer");
  const theirs = await route("u2", "GET", "");
  assert.equal(manyListings(theirs)[0].mine, false);
  const byBoard = await route("u1", "GET", "", undefined, "board=sess_a1");
  assert.equal(manyListings(byBoard).length, 1);
  const otherBoard = await route("u1", "GET", "", undefined, "board=sess_a2");
  assert.equal(manyListings(otherBoard).length, 0);
});

await ok("opening a listing returns its copy; an unknown id is a 404", async () => {
  const rows = await listings("u1");
  const id = String(rows[0].id);
  assert.ok(LISTING_ID_RE.test(id));
  const open = await route("u1", "GET", id);
  assert.equal(open.status, 200);
  const opened = oneListing(open) as Answer & { snapshot: { title: string } };
  assert.equal(opened.snapshot.title, "The launch");
  assert.equal(opened.mine, true);
  assert.equal((await route("u2", "GET", id)).status, 200, "anyone signed in can open it — that is the point");
  assert.equal((await route("u1", "GET", "slst_ffffffffffffffff")).status, 404);
});

await ok("listing again updates the same row instead of piling up", async () => {
  const before = await listings("u1");
  const again = await route("u1", "POST", "", { board: "sess_a1", area: "c-area", examples: "no", confirm: true });
  assert.equal(again.status, 200);
  assert.equal(again.body.created, false);
  assert.equal(oneListing(again).id, before[0].id);
  assert.equal(oneListing(again).examples, "no");
  assert.equal((await listings("u1")).length, 1);
});

await ok("turning a listing off empties it, and the store stops reading it", async () => {
  const rows = await listings("u1");
  const id = String(rows[0].id);
  const off = await route("u1", "DELETE", id);
  assert.equal(off.status, 200);
  assert.equal(off.body.revoked, true);
  const after = await listings("u1");
  assert.ok(after[0].revoked_at, "the row is stamped");
  assert.deepEqual(after[0].snapshot, {}, "the copy does not outlive the listing");
  assert.equal(after[0].bytes, 0);
  assert.equal((await route("u1", "GET", "")).body.listings.length, 0, "the store front reads live rows only");
  assert.equal((await route("u2", "GET", id)).status, 410, "opening it says the author turned it off");
  assert.equal((await route("u2", "GET", id)).body.code, "listing_revoked");
  assert.equal((await route("u1", "DELETE", id)).body.revoked, false, "turning it off twice says so");
});

await ok("only the person's own listing can be turned off", async () => {
  const r = await route("u1", "POST", "", { board: "sess_a1", area: "c-area", examples: "yes", confirm: true });
  const id = oneListing(r).id;
  assert.equal((await route("u2", "DELETE", id)).body.revoked, false, "someone else's listing is theirs alone");
  assert.equal((await listings("u1")).filter((x) => !x.revoked_at).length, 1, "and it is still listed");
});

await ok("an area with nothing in it has nothing to list, and an area that isn't there is a 404", async () => {
  const empty = await route("u1", "POST", "", { board: "sess_a2", area: "c-empty", confirm: true });
  assert.equal(empty.status, 409);
  assert.equal(empty.body.code, "nothing_to_list");
  const ghost = await route("u1", "POST", "", { board: "sess_a1", area: "c-gone", confirm: true });
  assert.equal(ghost.status, 404);
  assert.equal(ghost.body.code, "no_such_area");
  const noArea = await route("u1", "POST", "", { board: "sess_a1", confirm: true });
  assert.equal(noArea.status, 400);
  assert.equal(noArea.body.code, "area_needed");
});

await ok("only the person's own conversation can be listed", async () => {
  const r = await route("u1", "POST", "", { board: "sess_b2", area: "d-area", confirm: true });
  assert.equal(r.status, 404);
  assert.equal(r.body.code, "not_your_conversation");
});

await ok("Advocate, Lockdown and the desktop runtime keep their word", async () => {
  const body = { board: "sess_a2", area: "c-empty", confirm: true }; // would be nothing_to_list anyway; the gate comes first
  const adv = await route("u5", "POST", "", body);
  assert.equal(adv.status, 409);
  assert.equal(adv.body.code, "privacy_advocate");
  const lock = await route("u6", "POST", "", body);
  assert.equal(lock.status, 409);
  assert.equal(lock.body.code, "privacy_lockdown");
  const desk = await route("u1", "POST", "", body, "", { BZ_RUNTIME: "local" });
  assert.equal(desk.status, 409);
  assert.equal(desk.body.code, "not_available_here");
  assert.equal((await listings("u5")).length + (await listings("u6")).length, 0, "a refusal makes nothing");
});

await ok(`the store is not free storage: ${MAX_LIVE_LISTINGS} live listings at most`, async () => {
  for (let i = 0; i < MAX_LIVE_LISTINGS; i++) {
    await db.query(
      "INSERT INTO buzzy_store_listings (id, user_id, board_id, area_id, terms, snapshot) VALUES ($1, 'u3', 'talk', $2, 'open', '{}')",
      ["slst_" + String(i).padStart(16, "0"), "a" + i],
    );
  }
  const r = await route("u3", "POST", "", { board: "talk", area: "zz", confirm: true });
  assert.equal(r.status, 429);
  assert.equal(r.body.code, "too_many_listings");
});

await ok("the open-source orchestrations join search_inspiration, as its header always said", async () => {
  const r = await route("u1", "POST", "", { board: "sess_a1", area: "c-area", examples: "yes", confirm: true });
  assert.ok(r.status === 200 || r.status === 201, "the listing is live again");
  const hits = await searchInspiration(sql, "u1", "launch plan");
  assert.ok(hits.some((h) => h.source === "Store listing" && h.title === "The launch"), "a listing someone open-sourced is found");
});

await ok("deleting the account deletes the listings", async () => {
  assert.ok(DELETION_STATEMENTS["buzzy_store_listings"], "the table is in the deletion list");
  await db.query("INSERT INTO buzzy_sessions (id, user_id, title) VALUES ($1, $2, $3)", ["sess_a4", "u4", "Gone"]);
  await saveBoard("u4", "sess_a4", [card("f-area", { kind: "area", title: "Farewells", w: 300, h: 200, x: 0, y: 0 }), card("f-note", { title: "bye", x: 10, y: 10 })]);
  const made = await route("u4", "POST", "", { board: "sess_a4", area: "f-area", confirm: true });
  assert.equal(made.status, 201);
  const receipt = await deleteAccountData(sql, "u4");
  assert.equal(receipt["buzzy_store_listings"], 1);
  assert.equal((await listings("u4")).length, 0);
});

await ok("the area's listing id survives the account's cleaner, and nothing else unknown does", async () => {
  const clean = wb.cleanWhiteboard({
    v: 2,
    cards: [card("c-area", { kind: "area", title: "The launch", w: 400, h: 300, share: "open", examples: "yes", shareAt: "2026-12-23T10:00:00Z", listingId: "slst_0123456789abcdef", price: 99 })],
    links: [], view: { x: 0, y: 0, z: 1 },
  });
  assert.ok(clean.ok);
  const area = (clean as wb.CleanBoard).state.cards[0];
  assert.equal(area.listingId, "slst_0123456789abcdef", "the cache of the server's truth survives");
  assert.equal(area.share, "open");
  assert.ok(!("price" in area), "and a price still does not");
});

await ok("the coming-soon state is replaced, and the board lists through the store with the confirm", () => {
  const wbjs = readFileSync(join(process.cwd(), "public/buzzy/whiteboard.js"), "utf8");
  const opts = readFileSync(join(process.cwd(), "public/buzzy/options-data.js"), "utf8");
  const pilot = readFileSync(join(process.cwd(), "src/lib/buzzy/boardPilot.ts"), "utf8");
  const store = readFileSync(join(process.cwd(), "src/lib/buzzy/storeListings.ts"), "utf8");
  assert.ok(!/wb-soon", "Coming soon"/.test(wbjs) && !/wb-soon", "Soon"/.test(wbjs), "the Coming soon / Soon pills are off");
  assert.ok(wbjs.includes('" · listed"') && wbjs.includes('" · ready to list"'), "the area tag says listed / ready to list");
  assert.ok(wbjs.includes("You are opening this up"), "a fresh confirm window comes before the first listing");
  assert.ok(wbjs.includes("Copies already opened by others cannot be recalled."), "said in the confirm, in those words");
  assert.ok(!/sellPick \|\| "open"/.test(wbjs), "an unpicked choice is not defaulted to open source");
  assert.ok(wbjs.includes('var STORE_API = "/api/buzzy/store-listings"') && wbjs.includes("confirm: true"), "the board lists through the store endpoint, with the confirm");
  assert.ok(!/Coming soon\. Choose Open source it/.test(opts) && opts.includes("Orchestration Store"), "the All options entry describes the live store");
  assert.ok(!pilot.includes("Open Sell this orchestration (coming soon)"), "the spoken line no longer promises coming soon");
  assert.ok(store.includes("confirm_needed") && !store.includes("priceHoneyDrops") && !store.includes("split_bp"), "the listing route gates on the confirm and touches no money");
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);