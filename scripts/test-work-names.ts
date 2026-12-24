/**
 * What a person finished shows under a name they can hook onto, and the filters reach all of it (owner, 23 December
 * 2026: "All of these have like music, 2026, 12, 22, blah, blah, blah. Instead, they should have actual names", and on
 * video books: "I feel like the end product should be there").
 *
 * The real files list (GET /api/buzzy/assets, chat.nitro.ts) with a real sign-in, on an in-memory database:
 *   - a song made before names were given is named from what was asked for, one made since by its own name, and a
 *     person's own upload keeps its file name;
 *   - ?kind= gives only that kind, counted, page by page, and an unknown kind is as good as none;
 *   - nobody else's work is ever in it.
 * And a book says what it looks like: its first picture, a cast sheet when there is none yet, nothing when it is
 * sound only.
 *   npx tsx scripts/test-work-names.ts
 */
import assert from "node:assert/strict";
import { H3 } from "h3";
import { emptySpend } from "../src/lib/buzzy/videoBook";
import { bookSummary } from "../src/lib/buzzy/videoBookJob";

let n = 0;
const ok = (name: string, got: unknown, want: unknown) => { assert.deepEqual(got, want, name); n++; };

const { handleAuthRequest } = await import("../src/lib/auth/server");
const { latestDevMailFor } = await import("../src/lib/mailer");
const { getSql } = await import("../src/lib/db");
const handler = (await import("../src/lib/buzzy/chat.nitro")).default;
const ORIGIN = "http://127.0.0.1:8090";
const app = new H3();
app.all("/**", handler);

const email = `work-names-${Date.now()}@example.com`;
const send = await handleAuthRequest(new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
  method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, accept: "application/json" },
  body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
}));
assert.ok(send.ok, `magic link send: ${send.status}`);
const verify = await handleAuthRequest(new Request(latestDevMailFor(email)!.actionUrl!, { headers: { accept: "text/html" } }));
const cookie = verify.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => /session_token=./.test(c) || /session_data=./.test(c)).join("; ");
const list = async (query: string) => {
  const r = await app.fetch(new Request(`${ORIGIN}/api/buzzy/assets?order=newest&${query}`, { headers: { host: "127.0.0.1:8090", cookie } }));
  assert.equal(r.status, 200, query);
  return await r.json() as { files: number; items: { filename: string; title: string | null; content_type: string }[] };
};

const sql = await getSql();
const me = String((await sql<{ id: string }>`SELECT id FROM "user" WHERE email = ${email}`)[0]!.id);
let at = 0;
const put = async (user: string, filename: string, type: string, about?: { description: string; tags: string }) => {
  at++;
  const id = Number((await sql<{ id: number }>`INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body, created_at)
    VALUES (${user}, ${`sha-${user}-${at}`}, ${filename}, ${`f${at}/${filename}`}, ${type}, 1, ${Buffer.from("x")}, now() - make_interval(mins => ${100 - at})) RETURNING id`)[0]!.id);
  if (about) await sql`INSERT INTO buzzy_asset_tags (asset_id, user_id, description, tags) VALUES (${id}, ${user}, ${about.description}, ${about.tags})`;
};
await put(me, "holiday.png", "image/png");
await put(me, "music-2026-12-22-05-10-22.mp3", "audio/mpeg", { description: "An upbeat acoustic folk song with banjo and cheerful vocals for a bakery.", tags: "music" });
await put(me, "Lo-fi - piano - instrumental.mp3", "audio/mpeg");
await put(me, "Dad - live at the hall.mp3", "audio/mpeg");
await put(me, "chair.glb", "application/octet-stream");
await put(me, "price list.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
await put("someone-else", "theirs.mp3", "audio/mpeg");

const songs = await list("kind=audio");
ok("only the person's own songs, newest first, under a name", songs.items.map((i) => [i.filename, i.title]), [
  ["Dad - live at the hall.mp3", null],
  ["Lo-fi - piano - instrumental.mp3", "Lo-fi / piano / instrumental"],
  ["music-2026-12-22-05-10-22.mp3", "Acoustic / banjo / vocals"],
]);
ok("and counted", songs.files, 3);
ok("a page at a time", (await list("kind=audio&limit=1&offset=2")).items.map((i) => i.filename), ["music-2026-12-22-05-10-22.mp3"]);
ok("pictures", (await list("kind=photo")).items.map((i) => i.filename), ["holiday.png"]);
ok("a model is known by its ending when its type says nothing", (await list("kind=3d")).items.map((i) => i.filename), ["chair.glb"]);
ok("and is not a document", (await list("kind=document")).items.map((i) => i.filename), ["price list.docx"]);
ok("no kind, or one there is not, is everything", [(await list("")).files, (await list("kind=anything")).files], [6, 6]);

// A book's cover.
const row = (data: object) => ({
  id: "vb_1", user_id: me, session_id: "s_1", status: "working", held_for: null, stage: "write", updated_at: new Date().toISOString(),
  data: { brief: { title: "Ruth", format: "drawn", minutes: 3, source: { kind: "original" } }, scenes: [], cast: [], questions: [], log: [], spend: emptySpend(), ...data },
}) as unknown as Parameters<typeof bookSummary>[1];
const cover = async (data: object) => (await bookSummary(sql, row(data))).cover;
const scene = (...pictures: (string | null)[]) => ({ n: 1, id: "s1", title: "Dawn", summary: "", emotion: "", cast: [], beats: [], state: "planned",
  shots: pictures.map((url, i) => ({ id: `p${i}`, beats: [], picture: url ? { url } : null })) });
ok("the first picture there is", await cover({ scenes: [scene(null), scene(null, "/api/buzzy/assets/7", "/api/buzzy/assets/8")], cast: [{ name: "Ruth", sheet: { url: "/api/buzzy/assets/1" } }] }), "/api/buzzy/assets/7");
ok("before that, the first sheet of its people", await cover({ scenes: [scene(null)], cast: [{ name: "Ruth", sheet: null }, { name: "Naomi", sheet: { url: "/api/buzzy/assets/2" } }] }), "/api/buzzy/assets/2");
ok("a book to listen to has none", await cover({}), null);

console.log(`work names: ${n} checks passed`);
process.exit(0);
