/**
 * The people in a company, and sharing a board with one of them (companyPeople.ts, boardSharing.ts,
 * openBoards.ts), on the real schema.
 *
 * Owner, 2026-12-25: "there is a company in which you can share what you know with a company or a group
 * of people." So: whoever is in a company sees what is shared with that company, what is shared with another
 * company of the same owner's stays unseen, and being in one lets nobody into the owner's account.
 *
 * Run: npx tsx scripts/test-sweep-company-people.ts
 */
delete process.env.DATABASE_URL;
delete process.env.BZ_RUNTIME;
const { getSql, getPglite } = await import("../src/lib/db");
const { boardSharingRoute } = await import("../src/lib/buzzy/boardSharing");
const { companyPeopleRoute, MAX_PEOPLE } = await import("../src/lib/buzzy/companyPeople");
const { openBoardsRoute, readFile, setMode } = await import("../src/lib/buzzy/openBoards");
const { resolveActingAccount } = await import("../src/lib/buzzy/team");
const { deleteAccountData } = await import("../src/lib/buzzy/portability");
const { cleanWhiteboard, getWhiteboard, saveWhiteboard } = await import("../src/lib/buzzy/whiteboards");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more === "" ? "" : " — " + (typeof more === "string" ? more : JSON.stringify(more)))); }
};
const sql = await getSql();
type Json = Record<string, any>;
type Answer = { status: number; body: Json };
const people = (u: string, method: string, rest = "", body: Json = {}) => companyPeopleRoute(sql, u, method, rest, body) as Promise<Answer>;
const share = (u: string, method: string, board: string, body: Json = {}) => boardSharingRoute(sql, u, method, board, body, new URLSearchParams(), {}) as Promise<Answer>;
const boards = (u: string, method: string, rest: string) => openBoardsRoute(sql, u, method, rest, {}, {}) as Promise<Answer>;
const inside = async (u: string) => ((await boards(u, "GET", "business")).body.boards ?? []) as Json[];
const looks = async (u: string, handle: string, board: string) => (await boards(u, "GET", `${handle}/${board}`)).status;
const tokenOf = (link: string) => link.replace("/buzzy/join?company=", "");

for (const [id, name] of [["ana", "Ana Maker"], ["ben", "Ben Baker"], ["cat", "Cat Cook"], ["dan", "Dan Driver"], ["eve", "Eve Stone"]] as const) {
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, ${name}, ${id + "@example.test"}, true)`;
}
const company = (id: string, u: string, name: string) => sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${id}, ${u}, ${name})`;
const BREAD = "co_bread000", CHOIR = "co_choir000", OTHER = "co_other000";
await company(BREAD, "ana", "Harbour Bread");
await company(CHOIR, "ana", "Church choir");
await company(OTHER, "eve", "Eve's own");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");   // one pixel: only a real picture is passed on
const pic = Number((await sql<{ id: number }>`INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body)
  VALUES ('ana', 'sha1', 'cake.png', 'cake.png', 'image/png', ${PNG.length}, ${PNG}) RETURNING id`)[0]!.id);
const card = (id: string, more: Json = {}) => ({ id, kind: "note", title: id, body: "", url: "", x: 0, y: 0, ...more });
const put = async (u: string, id: string, title: string, cards: Json[]) => {
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${id}, ${u}, ${title}) ON CONFLICT DO NOTHING`;
  const clean = cleanWhiteboard({ v: 2, cards, links: [], view: { x: 0, y: 0, z: 1 } });
  if (!clean.ok) throw new Error(clean.error);
  const r = await saveWhiteboard(sql, u, id, clean, (await getWhiteboard(sql, u, id))?.rev ?? null);
  if (!r.ok) throw new Error("not saved");
};
await put("ana", "s_cake", "Cake plan", [card("cake", { title: "Birthday cake" }), card("photo", { kind: "photo", title: "The cake", url: `/api/buzzy/assets/${pic}`, contentType: "image/png" }), card("who", { kind: "person", title: "Aunt Rose, 82" })]);
await put("ana", "s_songs", "Songs", [card("song", { title: "Carol list" })]);

// ── who is in it ──
let r = await people("ana", "GET", BREAD);
check("at first nobody is in it", r.status === 200 && r.body.company.name === "Harbour Bread" && !r.body.people.length && !r.body.boards.length, r.body);
r = await share("ana", "GET", "s_cake");
check("each of my companies is a way to share, by its name", r.body.companies.map((c: Json) => c.name).join() === "Harbour Bread,Church choir" && r.body.companies.every((c: Json) => !c.on), r.body.companies);
check("with nobody in it, it says to add them first", r.body.companies[0].can === false && /Nobody is in it yet/.test(r.body.companies[0].says), r.body.companies[0]);
check("and can't be shared with", (await share("ana", "PUT", "s_cake", { company: BREAD, on: true, confirm: true })).body.code === "cant_share");
for (const bad of ["", "ben", "a b@c.d", 7]) check(`"${bad}" is no address`, (await people("ana", "POST", BREAD, { email: bad })).body.code === "bad_email");
r = await companyPeopleRoute(sql, "ana", "POST", BREAD, { email: "ben@example.test" }, undefined, { BZ_RUNTIME: "local" }) as Answer;
check("the desktop app has nobody to share with, and says so", r.status === 409 && r.body.code === "not_available_here" && !(await people("ana", "GET", BREAD)).body.people.length, r.body);
check("nor is my own", /your own address/.test((await people("ana", "POST", BREAD, { email: "ANA@example.test" })).body.error));
r = await people("ana", "POST", BREAD, { email: " Ben@Example.test " });
check("Ben is added, with a link to give him", r.status === 201 && r.body.person.email === "ben@example.test" && !r.body.person.joined && /^\/buzzy\/join\?company=ci_[a-f0-9]{40}$/.test(r.body.person.link) && r.body.days === 7, r.body);
const first = tokenOf(r.body.person.link);
r = await people("ana", "POST", BREAD, { email: "ben@example.test" });
const second = tokenOf(r.body.person.link);
check("asked again he gets a new link, and is on the list once", first !== second && (await people("ana", "GET", BREAD)).body.people.length === 1);
check("the old link is dead", (await people("ben", "GET", "invitation/" + first)).status === 404 && (await people("ben", "POST", "join", { token: first })).status === 404);
check("the link says whose company it is", JSON.stringify((await people("ben", "GET", "invitation/" + second)).body.company) === '{"name":"Harbour Bread","owner":"Ana Maker"}');
check("somebody else can't use it", (await people("eve", "POST", "join", { token: second })).body.code === "wrong_account");
check("nor can I, for my own company", (await people("ana", "POST", "join", { token: second })).body.code === "already_owner");

// ── shared before he comes, seen once he does ──
r = await share("ana", "PUT", "s_cake", { company: BREAD, on: true });
check("sharing asks first and says what shows", r.status === 409 && r.body.code === "confirm_needed" && /The people in Harbour Bread \(nobody has joined yet/.test(r.body.ask) && /2 cards and 1 file/.test(r.body.ask), r.body);
check("only a real yes counts", (await share("ana", "PUT", "s_cake", { company: BREAD, on: true, confirm: "yes" })).body.code === "confirm_needed");
r = await share("ana", "PUT", "s_cake", { company: BREAD, on: true, confirm: true });
check("then it is on for that company only", r.status === 200 && r.body.companies[0].on && !!r.body.companies[0].since && !r.body.companies[1].on && !r.body.world.on && !r.body.business.on, r.body);
check("before he has joined Ben sees nothing", !(await inside("ben")).length);
r = await people("ben", "POST", "join", { token: second });
check("Ben joins", r.status === 200 && r.body.company.name === "Harbour Bread" && r.body.company.owner === "Ana Maker", r.body);
check("the link works once", (await people("ben", "POST", "join", { token: second })).status === 404);
const bens = await inside("ben");
check("now he sees the board, by its owner's name and the company's", bens.length === 1 && bens[0]!.owner === "Ana Maker" && bens[0]!.company === "Harbour Bread" && bens[0]!.board === "s_cake", bens);
const h = bens[0]!.handle as string;
const page = await boards("ben", "GET", `${h}/s_cake`);
check("he can open it; Who it serves stays Ana's", page.status === 200 && !/Aunt Rose/.test(JSON.stringify(page.body)), page.body);
check("and see its picture", (await readFile(sql, "ben", `${h}/s_cake/files/${pic}`, {})).status === 200);
check("he can build on a copy", (await boards("ben", "POST", `${h}/s_cake/build`)).status === 201);
const front = (await boards("ben", "GET", "")).body;
check("on Inspiration it is From your team", front.inTeam === true && front.team.length === 1 && front.team[0].company === "Harbour Bread" && !front.boards.length, front);
check("Ben finds the company he is in", JSON.stringify((await people("ben", "GET")).body.companies) === JSON.stringify([{ id: BREAD, name: "Harbour Bread", owner: "Ana Maker" }]));
r = await people("ana", "GET", BREAD);
check("Ana sees who is in, and what is shared with them", r.body.people[0].joined && r.body.people[0].name === "Ben Baker" && r.body.people[0].link === "" && r.body.boards.length === 1 && r.body.boards[0].title === "Cake plan", r.body);

// ── nobody else, and nothing else ──
check("a stranger sees nothing", !(await inside("eve")).length && !((await boards("eve", "GET", "")).body.boards as Json[]).length && (await looks("eve", h, "s_cake")) === 404 && (await readFile(sql, "eve", `${h}/s_cake/files/${pic}`, {})).status === 404);
r = await people("ana", "POST", CHOIR, { email: "cat@example.test" });
await people("cat", "POST", "join", { token: tokenOf(r.body.person.link) });
await share("ana", "PUT", "s_songs", { company: CHOIR, on: true, confirm: true });
check("one company never sees what another is shown", (await inside("cat")).map((b) => b.board).join() === "s_songs" && (await looks("cat", h, "s_cake")) === 404 && (await inside("ben")).every((b) => b.board !== "s_songs"));
check("nor do they show up in each other's lists", (await people("ana", "GET", CHOIR)).body.people.length === 1 && (await people("ben", "GET", CHOIR)).status === 404 && (await people("cat", "GET", BREAD)).status === 404);
let turned = "";
try { await resolveActingAccount(sql as never, "ben", "ben@example.test", "ana"); } catch (e) { turned = (e as { body?: { code?: string } }).body?.code ?? "refused"; }
check("being in a company lets nobody into the account", turned === "account_denied", turned);
check("another person's company can't be used", (await people("eve", "POST", BREAD, { email: "dan@example.test" })).status === 404 && (await share("ana", "PUT", "s_cake", { company: OTHER, on: true, confirm: true })).status === 404);
check("a wrong request is refused", (await share("ana", "PUT", "s_cake", { company: BREAD })).status === 400 && (await people("ana", "PUT", BREAD)).status === 405 && (await people("ana", "GET", "nowhere")).status === 404);

// ── the others share with it too ──
await put("ben", "s_buns", "Ben's secret title", [card("buns", { title: "Rhubarb buns" })]);
await put("ben", "s_diary", "Diary", [card("diary", { title: "Dear diary" })]);
r = await share("ben", "GET", "s_buns");
check("a company I was added to is a way to share too, with its owner in the count", r.body.companies.length === 1 && r.body.companies[0].name === "Harbour Bread" && r.body.companies[0].people === 1 && r.body.companies[0].can, r.body.companies);
await share("ben", "PUT", "s_buns", { company: BREAD, on: true, confirm: true });
const anas = await inside("ana");
check("its owner sees it, by name, and nothing else of Ben's", anas.length === 1 && anas[0]!.board === "s_buns" && anas[0]!.owner === "Ben Baker" && anas[0]!.company === "Harbour Bread" && !/secret|diary/i.test(JSON.stringify(anas)), anas);
check("somebody in another company of hers doesn't", (await inside("cat")).every((b) => b.board !== "s_buns") && (await looks("cat", anas[0]!.handle, "s_buns")) === 404);
r = await people("ana", "POST", BREAD, { email: "dan@example.test" });
await people("dan", "POST", "join", { token: tokenOf(r.body.person.link) });
check("a third one sees what both share", (await inside("dan")).map((b) => `${b.board} ${b.owner}`).sort().join() === "s_buns Ben Baker,s_cake Ana Maker", await inside("dan"));
r = await share("dan", "GET", "talk");
check("whom its owner still waits for is not said to the others", r.body.companies[0].people === 2 && r.body.companies[0].waiting === 0, r.body.companies);
await setMode(sql, "dan", { mode: "open", confirm: true }, {});
await put("dan", "s_road", "Road", [card("road", { title: "Road trip" })]);
const wall = (await boards("ben", "GET", "")).body;
check("being in it together is not told by where somebody's open boards are listed", wall.boards.some((b: Json) => b.board === "s_road") && !wall.team.some((b: Json) => b.board === "s_road"), wall.team);
check("its owner does find them under From your team", (await boards("ana", "GET", "")).body.team.some((b: Json) => b.board === "s_road"));
await setMode(sql, "dan", { mode: "advocate" }, {});
r = await people("ana", "GET", BREAD);
await people("ana", "DELETE", `${BREAD}/${r.body.people.find((p: Json) => p.email === "dan@example.test").id}`);

// ── a name goes when the sharing goes ──
{
  await put("ana", "s_gone", "Gone soon", [card("gone", { title: "A board for the world" })]);
  await share("ana", "PUT", "s_gone", { world: true, confirm: true });
  const there = ((await boards("eve", "GET", "")).body.boards as Json[]).find((b) => b.board === "s_gone")!;
  await boards("eve", "POST", `${there.handle}/s_gone/build`);
  const { deleteConversation } = await import("../src/lib/buzzy/deleteConversation");
  await deleteConversation(sql, "ana", "s_gone");
  const kept = (await boards("eve", "GET", "builds")).body.builds as Json[];
  check("(it is really deleted)", !(await sql`SELECT 1 FROM buzzy_board_sharing WHERE session_id = 's_gone'`).length && !(await sql`SELECT 1 FROM buzzy_sessions WHERE id = 's_gone'`).length);
  check("deleting a board shared with the world doesn't tell whose it was", kept.length === 1 && !/Ana|Maker/.test(JSON.stringify(kept)), kept);
}

// ── off is off ──
r = await people("ana", "GET", BREAD);
await people("ana", "DELETE", `${BREAD}/${r.body.people[0].id}`);
check("taken out of the company he is out at once", !(await inside("ben")).length && (await looks("ben", h, "s_cake")) === 404 && !(await people("ben", "GET")).body.companies.length);
check("his copy stays his", ((await boards("ben", "GET", "builds")).body.builds as Json[]).length === 1);
r = await people("ana", "POST", BREAD, { email: "ben@example.test" });
await people("ben", "POST", "join", { token: tokenOf(r.body.person.link) });
check("back in, he sees it again", (await inside("ben")).length === 1);
await share("ben", "PUT", "s_buns", { company: BREAD, on: true, confirm: true });
check("what he shares with it is there", (await inside("ana")).length === 1);
check("Ben can leave by himself", (await people("ben", "DELETE", BREAD)).status === 200 && !(await inside("ben")).length && (await people("ana", "GET", BREAD)).body.people.length === 0);
check("and takes what he shared along, its public name too", !(await inside("ana")).length && !(await sql<{ handle: string | null }>`SELECT handle FROM buzzy_board_sharing WHERE user_id = 'ben' AND session_id = 's_buns'`)[0]!.handle);
r = await people("ana", "POST", BREAD, { email: "ben@example.test" });
await people("ben", "POST", "join", { token: tokenOf(r.body.person.link) });
r = await share("ana", "PUT", "s_cake", { company: BREAD, on: false });
check("stopping needs no question", r.status === 200 && !r.body.companies[0].on && !(await inside("ben")).length && (await looks("ben", h, "s_cake")) === 404, r.body);
check("and its public name is gone", !(await sql<{ handle: string | null }>`SELECT handle FROM buzzy_board_sharing WHERE user_id = 'ana' AND session_id = 's_cake'`)[0]!.handle);
await share("ana", "PUT", "s_cake", { company: BREAD, on: true, confirm: true });
await share("ana", "PUT", "s_cake", { world: true, confirm: true });
await share("ana", "PUT", "s_cake", { world: false });
check("stopping one way leaves the other", (await inside("ben")).length === 1);

// ── the modes ──
await setMode(sql, "ana", { mode: "open", confirm: true }, {});
await setMode(sql, "ana", { mode: "advocate" }, {});
check("Open and back: her companies keep what they have", (await inside("ben")).length === 1);
await setMode(sql, "ana", { mode: "lockdown" }, {});
check("Lockdown stops it", !(await inside("ben")).length && !(await inside("cat")).length);
r = await share("ana", "PUT", "s_cake", { company: BREAD, on: true, confirm: true });
check("and refuses it, in words", r.body.code === "cant_share" && /Lockdown is on/.test(r.body.error), r.body);
await setMode(sql, "ana", { mode: "advocate" }, {});
check("it doesn't come back by itself", !(await inside("ben")).length && !(await share("ana", "GET", "s_cake")).body.companies[0].on);
// Lockdown on another screen, at the very moment of the yes.
const real = sql.query;
let armed = true;
(sql as { query: unknown }).query = async (text: string, params?: unknown[]) => {
  const out = await real(text, params);
  if (armed && /INSERT INTO buzzy_board_companies/.test(text)) { armed = false; await real("UPDATE buzzy_privacy_mode SET mode = 'lockdown' WHERE user_id = 'ana'"); }
  return out;
};
r = await share("ana", "PUT", "s_cake", { company: BREAD, on: true, confirm: true });
(sql as { query: unknown }).query = real;
check("Lockdown chosen at that very moment wins", !armed && r.body.code === "cant_share" && !(await sql`SELECT 1 FROM buzzy_board_companies WHERE user_id = 'ana'`).length, r.body);
await setMode(sql, "ana", { mode: "advocate" }, {});

// ── limits, and an end ──
r = await people("ana", "POST", CHOIR, { email: "dan@example.test" });
await sql`UPDATE buzzy_company_people SET expires_at = now() - interval '1 minute' WHERE email = 'dan@example.test'`;
check("a link that has run out says so, and is not shown again", (await people("dan", "POST", "join", { token: tokenOf(r.body.person.link) })).body.code === "expired"
  && (await people("ana", "GET", CHOIR)).body.people.find((p: Json) => p.email === "dan@example.test").link === "");
await sql.query(`INSERT INTO buzzy_company_people (id, company_id, owner_user_id, email) SELECT 'cp_' || lpad(to_hex(n), 16, '0'), $1, 'ana', 'p' || n || '@example.test' FROM generate_series(1, $2::int) n`, [CHOIR, MAX_PEOPLE - 2]);
check("a full company says so", (await people("ana", "POST", CHOIR, { email: "late@example.test" })).body.code === "full");
await share("ana", "PUT", "s_cake", { company: BREAD, on: true, confirm: true });
await deleteAccountData(sql, "ben");
check("deleting an account takes it out of other people's companies", !(await sql`SELECT 1 FROM buzzy_company_people WHERE member_user_id = 'ben'`).length);
await deleteAccountData(sql, "ana");
check("and everything of its own companies goes", !(await sql`SELECT 1 FROM buzzy_company_people WHERE owner_user_id = 'ana'`).length && !(await sql`SELECT 1 FROM buzzy_board_companies`).length);

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
