/**
 * Sharing one board (src/lib/buzzy/boardSharing.ts), on the real schema: with my business, with the
 * world, by link, each asked first and each gone at once.
 *
 * Owner, 2026-12-23: "We should allow people to share individual boards instead of having advocate
 * locked down and open on the board… share with my business, share with the world, share via link,
 * those should all be open."
 *
 * Run: npx tsx scripts/test-sweep-board-sharing.ts
 */
delete process.env.DATABASE_URL;
delete process.env.BZ_RUNTIME;
const { getSql, getPglite } = await import("../src/lib/db");
const { boardSharingRoute } = await import("../src/lib/buzzy/boardSharing");
const { openBoardsRoute, readFile, setMode } = await import("../src/lib/buzzy/openBoards");
const { pageShareRoute, readPublicPage } = await import("../src/lib/buzzy/pageShare");
const { cleanWhiteboard, getWhiteboard, saveWhiteboard } = await import("../src/lib/buzzy/whiteboards");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more === "" ? "" : " — " + (typeof more === "string" ? more : JSON.stringify(more)))); }
};

const sql = await getSql();
type Json = Record<string, any>;
const share = (u: string, method: string, board: string, body: Json = {}, env: Record<string, string | undefined> = {}) =>
  boardSharingRoute(sql, u, method, board, body, new URLSearchParams(), env) as Promise<{ status: number; body: Json }>;
const boards = (u: string, method: string, rest: string, body: Json = {}) => openBoardsRoute(sql, u, method, rest, body, {}) as Promise<{ status: number; body: Json }>;
const listed = async (u: string, rest = "") => ((await boards(u, "GET", rest)).body.boards ?? []) as Json[];
const looks = async (u: string, b: Json) => (await boards(u, "GET", `${b.handle}/${b.board}`)).status;

// Ana owns a business with Ben in it; Cat was asked but never came; Dan left; Eve and Finn are strangers.
const people: Array<[string, string]> = [["ana", "Ana Maker"], ["ben", "Ben Baker"], ["cat", "Cat"], ["dan", "Dan"], ["eve", "Eve Stone"], ["finn", "Finn"]];
for (const [id, name] of people) await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, ${name}, ${id + "@example.test"}, true)`;
const member = (id: string, who: string, status: string, owner = "ana") =>
  sql`INSERT INTO buzzy_team_members (id, owner_user_id, member_user_id, email, status) VALUES (${id}, ${owner}, ${who}, ${who + "@example.test"}, ${status})`;
await member("tm_ben", "ben", "active");
await member("tm_cat", "cat", "invited");
await member("tm_dan", "dan", "revoked");

let sha = 0;
const picture = async (u: string) => Number((await sql<{ id: number }>`
  INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body)
  VALUES (${u}, ${"sha" + ++sha}, 'cake.png', 'cake.png', 'image/png', 4, ${Buffer.from([1, 2, 3, 4])}) RETURNING id`)[0]!.id);
const conversation = (id: string, u: string, title: string) => sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${id}, ${u}, ${title})`;
const card = (id: string, more: Json = {}) => ({ id, kind: "note", title: id, body: "", url: "", x: 0, y: 0, ...more });
const put = async (u: string, id: string, cards: Json[]) => {
  const clean = cleanWhiteboard({ v: 2, cards, links: [], view: { x: 0, y: 0, z: 1 } });
  if (!clean.ok) throw new Error("not a board: " + clean.error);
  const r = await saveWhiteboard(sql, u, id, clean, (await getWhiteboard(sql, u, id))?.rev ?? null);
  if (!r.ok) throw new Error("board not saved: " + JSON.stringify(r).slice(0, 200));
};
const pic = await picture("ana");
const other = await picture("ana");
await conversation("s_cake", "ana", "My secret plan");
await conversation("s_shed", "ana", "Shed");
await conversation("s_empty", "ana", "Nothing yet");
await put("ana", "s_cake", [card("cake", { title: "Birthday cake", body: "Three layers" }), card("photo", { kind: "photo", title: "The cake", url: `/api/buzzy/assets/${pic}`, contentType: "image/png" }), card("who", { kind: "person", title: "Aunt Rose, 82" })]);
await put("ana", "s_shed", [card("roof", { title: "Shed roof", url: `/api/buzzy/assets/${other}`, contentType: "image/png" })]);

// ── at the start: nothing, and nothing without a yes ──
let r = await share("ana", "GET", "s_cake");
check("at first nothing is shared", r.status === 200 && !r.body.world.on && !r.body.business.on && !r.body.link.on, r.body);
check("one person is in the business: only who is active", r.body.team === 1, r.body.team);
check("the private card is not counted", r.body.cards === 2, r.body.cards);
r = await share("ana", "PUT", "s_cake", { world: true });
check("the world asks first", r.status === 409 && r.body.code === "confirm_needed", r.body);
check("the question says what shows", /Everyone signed in to BeeZilla will see this board: 2 cards and 1 file/.test(r.body.ask) && /Your name is not shown/.test(r.body.ask), r.body.ask);
r = await share("ana", "PUT", "s_cake", { business: true, confirm: "yes" });
check("only a real yes counts", r.body.code === "confirm_needed", r.body);
check("asking changed nothing", !(await listed("eve")).length && !(await listed("ben", "business")).length);
for (const [who, id, what] of [["eve", "s_cake", "somebody else's board"], ["ana", "s_none", "a board that isn't there"]] as const) {
  const a = await share(who, "GET", id); const b = await share(who, "PUT", id, { world: true, confirm: true });
  check(what + " is simply not there", a.status === 404 && b.status === 404 && JSON.stringify(a.body) === JSON.stringify(b.body), [a, b]);
}
check("an empty board can't be shared, and says why", (await share("ana", "PUT", "s_empty", { world: true, confirm: true })).body.code === "cant_share");
check("the board before a conversation can't be shared yet, and says why", /Say something to BeeZilla first/.test((await share("ana", "PUT", "talk", { world: true, confirm: true })).body.error));
check("a wrong request is refused", (await share("ana", "PUT", "s_cake", { world: "yes", confirm: true })).status === 400 && (await share("ana", "PUT", "s_cake", { link: true })).status === 400);
check("no other method", (await share("ana", "DELETE", "s_cake")).status === 405);

// ── my business ──
r = await share("ana", "PUT", "s_cake", { business: true, confirm: true });
check("shared with the business", r.status === 200 && r.body.business.on && !!r.body.business.since && !r.body.world.on, r.body);
const bens = await listed("ben", "business");
check("Ben sees it, under Ana's whole name", bens.length === 1 && bens[0]!.owner === "Ana Maker" && bens[0]!.board === "s_cake", bens);
check("it is named by its cards, never by the conversation", !JSON.stringify(bens).includes("secret"), bens);
check("Ben can open it", (await looks("ben", bens[0]!)) === 200);
const read = await boards("ben", "GET", `${bens[0]!.handle}/s_cake`);
check("Who it serves never shows", !JSON.stringify(read.body).includes("Aunt Rose"), read.body);
for (const u of ["cat", "dan", "eve"]) {
  check(`${u} (not in the business) sees nothing`, !(await listed(u, "business")).length && !(await listed(u)).length && (await looks(u, bens[0]!)) === 404);
}
const file = (u: string, h: string, b: string, id: number) => readFile(sql, u, `${h}/${b}/files/${id}`, {});
check("Ben can see its picture", (await file("ben", bens[0]!.handle, "s_cake", pic)).status === 200);
check("Eve can't", (await file("eve", bens[0]!.handle, "s_cake", pic)).status === 404);
check("nobody gets a file that is not on that board", (await file("ben", bens[0]!.handle, "s_cake", other)).status === 404);
await sql`UPDATE buzzy_team_members SET status = 'revoked' WHERE id = 'tm_ben'`;
check("out of the business means out, at once", !(await listed("ben", "business")).length && (await looks("ben", bens[0]!)) === 404 && (await file("ben", bens[0]!.handle, "s_cake", pic)).status === 404);
await sql`UPDATE buzzy_team_members SET status = 'active' WHERE id = 'tm_ben'`;
check("the other board of hers is still private", (await boards("ben", "GET", `${bens[0]!.handle}/s_shed`)).status === 404);
check("nobody in Eve's business: it says so", /Nobody is in your business/.test((await (async () => { await conversation("s_eve", "eve", "E"); await put("eve", "s_eve", [card("e")]); return share("eve", "PUT", "s_eve", { business: true, confirm: true }); })()).body.error));

// ── the world ──
r = await share("ana", "PUT", "s_cake", { world: true, confirm: true });
check("shared with the world", r.body.world?.on && r.body.business.on, r.body);
await share("ana", "PUT", "s_shed", { world: true, confirm: true });
const seen = await listed("eve");
check("Eve sees both", seen.length === 2, seen);
check("without a name", seen.every((b) => b.owner === "A BeeZilla member") && !/Ana|ana@|Maker/.test(JSON.stringify(seen)), seen);
check("the two can't be tied together: each has a handle of its own", new Set(seen.map((b) => b.handle)).size === 2, seen);
check("a handle opens its own board only", (await boards("eve", "GET", `${seen[0]!.handle}/${seen[1]!.board}`)).status === 404);
const cake = seen.find((b) => b.board === "s_cake")!;
const page = await boards("eve", "GET", `${cake.handle}/s_cake`);
check("opening it says no name either", page.status === 200 && !/Ana|Maker|secret|Aunt Rose|"ana"/.test(JSON.stringify(page.body)), page.body);
check("Eve can see its picture", (await file("eve", cake.handle, "s_cake", pic)).status === 200);
check("Ben is told once, under her name", (await listed("ben")).every((b) => b.board !== "s_cake") && (await listed("ben", "business")).length === 1);
check("Ana sees it as hers", (await listed("ana")).some((b) => b.board === "s_cake" && b.mine));

// ── build on it, and send changes back ──
const built = await boards("eve", "POST", `${cake.handle}/s_cake/build`);
check("Eve can build on it", built.status === 201 && built.body.build.files === 1, built.body);
check("the copy doesn't say whose it was", !/Ana|Maker/.test(JSON.stringify(built.body)), built.body);
const mine = (await sql<{ state: any }>`SELECT state FROM buzzy_whiteboards WHERE user_id = 'eve' AND session_id = ${built.body.build.board}`)[0]!.state;
const cards = (typeof mine === "string" ? JSON.parse(mine) : mine).cards as Json[];
check("nor does it hold the private card", !JSON.stringify(cards).includes("Aunt Rose"));
await put("eve", built.body.build.board, [...cards, card("icing", { title: "Lemon icing" })]);
const sent = await boards("eve", "POST", `builds/${built.body.build.id}/send`);
check("Eve can send her changes back", sent.status === 201, sent.body);
check("Ana gets them", (await boards("ana", "GET", "changes")).body.waiting === 1);
check("Eve's list of what she sent names nobody", !/Ana|Maker/.test(JSON.stringify((await boards("eve", "GET", "changes")).body)));

// Somebody in her business meets a board of hers that she shared with the world and not with them.
{
  const shed = (await listed("ben")).find((b) => b.board === "s_shed")!;
  const copy = await boards("ben", "POST", `${shed.handle}/s_shed/build`);
  const kept = (await boards("ben", "GET", "builds")).body.builds as Json[];
  check("being on her team doesn't tell whose board it is either", copy.status === 201 && kept.length === 1 && !/Ana|Maker/.test(JSON.stringify([shed, copy.body, kept])), kept);
}

// ── off is off, at once and without a question ──
r = await share("ana", "PUT", "s_cake", { world: false });
check("off needs no yes", r.status === 200 && !r.body.world.on && r.body.business.on, r.body);
check("gone for Eve: list, board and picture", (await listed("eve")).every((b) => b.board !== "s_cake") && (await looks("eve", cake)) === 404 && (await file("eve", cake.handle, "s_cake", pic)).status === 404);
check("still there for Ben", (await looks("ben", cake)) === 200);
const builds = (await boards("eve", "GET", "builds")).body.builds as Json[];
check("Eve keeps her copy, can't send, and still isn't told whose it was", builds.length === 1 && builds[0]!.canSend === false && !/Ana|Maker/.test(JSON.stringify(builds)), builds);
check("sending says so", (await boards("eve", "POST", `builds/${built.body.build.id}/send`)).body.code === "not_shared_any_more");
await share("ana", "PUT", "s_cake", { business: false });
check("gone for Ben too", !(await listed("ben", "business")).length && (await looks("ben", cake)) === 404);
await share("ana", "PUT", "s_cake", { world: true, confirm: true });
const again = (await listed("eve")).find((b) => b.board === "s_cake")!;
check("shared again it has a new handle, and the old one stays dead", again.handle !== cake.handle && (await looks("eve", cake)) === 404 && (await looks("eve", again)) === 200);

// ── a link ──
const link = async (u: string, board: string) => pageShareRoute(sql, u, "POST", "", new URLSearchParams(), { board, confirm: true }, {}) as Promise<{ status: number; body: Json }>;
let l = await link("ana", "s_cake");
const token = String(l.body.share.url).replace("/buzzy/p/", "");
r = await share("ana", "GET", "s_cake");
check("in Advocate one page can be shared by link", l.status === 201 && r.body.link.on && r.body.link.url === l.body.share.url && (await readPublicPage(sql, token)).status === 200, r.body.link);
check("the page doesn't hold the private card", !(await readPublicPage(sql, token)).html.includes("Aunt Rose"));

// ── Open, and leaving it ──
await setMode(sql, "ana", { mode: "open", confirm: true }, {});
r = await share("ana", "GET", "s_shed");
check("in Open the world is on for every board, and says why", r.body.world.on && r.body.world.all && /all your boards/.test(r.body.world.says), r.body.world);
check("each board is listed once", (await listed("eve")).filter((b) => b.board === "s_shed").length === 1);
await setMode(sql, "ana", { mode: "advocate" }, {});
check("leaving Open stops the world, single boards too: that is what it said", !(await listed("eve")).length && !(await share("ana", "GET", "s_shed")).body.world.on);
check("and the link stops too", (await readPublicPage(sql, token)).status === 410 && !(await share("ana", "GET", "s_cake")).body.link.on);
l = await link("ana", "s_cake");
check("until it is shared again: the same address", l.body.ok && l.body.share.url === "/buzzy/p/" + token && (await readPublicPage(sql, token)).status === 200, l.body);
await setMode(sql, "ana", { mode: "advocate" }, {});
check("choosing the mode you are in changes nothing", (await readPublicPage(sql, token)).status === 200);

// ── Lockdown ──
await share("ana", "PUT", "s_cake", { world: true, business: true, confirm: true });
const before = (await listed("ben", "business"))[0]!;
await setMode(sql, "ana", { mode: "lockdown" }, {});
check("Lockdown stops everything at once", !(await listed("eve")).length && !(await listed("ben", "business")).length && (await looks("ben", before)) === 404 && (await readPublicPage(sql, token)).status === 410);
r = await share("ana", "GET", "s_cake");
check("and the window says so", !r.body.world.on && !r.body.world.can && !r.body.link.can && /Lockdown is on/.test(r.body.world.says), r.body);
r = await share("ana", "PUT", "s_cake", { world: true, confirm: true });
check("the world is refused, with why", r.status === 409 && r.body.code === "cant_share" && /Lockdown is on/.test(r.body.error), r.body);
check("off always works", (await share("ana", "PUT", "s_cake", { world: false })).status === 200);
await setMode(sql, "ana", { mode: "advocate" }, {});
check("nothing comes back by itself", !(await listed("eve")).length && !(await share("ana", "GET", "s_cake")).body.world.on && (await readPublicPage(sql, token)).status === 410);
await setMode(sql, "finn", { mode: "lockdown" }, {});
await share("ana", "PUT", "s_cake", { world: true, confirm: true });
check("somebody in Lockdown is shown nothing", (await boards("finn", "GET", "")).status === 403 && (await boards("finn", "GET", "business")).status === 403);

// ── the end of a conversation, and the desktop app ──
await sql`DELETE FROM buzzy_sessions WHERE id = 's_cake' AND user_id = 'ana'`;
check("a deleted conversation is shared with nobody", !(await listed("eve")).some((b) => b.board === "s_cake"));
r = await share("ana", "PUT", "s_shed", { world: true, confirm: true }, { BZ_RUNTIME: "local" });
check("the desktop app has no one to share with, and says so", r.status === 409 && /desktop app/.test(r.body.error), r.body);

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
