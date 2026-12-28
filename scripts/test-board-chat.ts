/**
 * Chat as the default on the Idea Board, the defaults people bring from Miro, and an animation
 * from frames (owner, 2026-12-07):
 *   "The default interaction with Bzilla is that I must draw these different lines. And it turns
 *    it into a next step in a skill. But I think that the default should be chat … you draw a line
 *    from something and it pops out … so you can ask about this particular thing."
 *   "Rather than starting with N, just have it with C."
 *   "I forgot if it's holding Shift or Alt that's supposed to scroll sideways. Put that in."
 *   "When it comes to animating a picture … it should say before and after. So you have 2, and then
 *    you can add a step midway through … if you just draw it out, the first one should become the
 *    input for the second one as far as the image is concerned."
 *
 *   - A chat reads what is joined to it with a line (and what feeds that, an area's contents,
 *     another chat's exchanges), never the rest of the board, and never the conversation card;
 *     its pictures are named for the server on the lines it takes off the top.
 *   - Its saved details (and an animation's) survive the account's cleaning only on their own
 *     kind of card, only as the keys the board writes, and with no address but a Library file or
 *     https.
 *   - An animation plays Before → steps → After (and back, or round); a drawn frame is made from
 *     the nearest earlier finished frame and the first one.
 *   - The rail: Select, Move the board, then Chat and writing (C); a line let go on empty board
 *     makes a chat, not a step; Shift + scroll moves the board sideways.
 *
 *   npx tsx scripts/test-board-chat.ts
 */
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { cleanWhiteboard } from "../src/lib/buzzy/whiteboards";
import { cleanBoardView } from "../src/lib/buzzy/boardView";
import { takeBoardPictures, takeBoardSeen, takeBoardArtifacts } from "../src/lib/buzzy/pictureChange";

let pass = 0;
let fail = 0;
const ok = (name: string, fn: () => void) => {
  try { fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
};
const truthy = (v: unknown, msg = "expected truthy") => { if (!v) throw new Error(msg); };
const eq = (a: unknown, b: unknown, msg = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

type Card = Record<string, unknown> & { id: string; x: number; y: number };
type Link = { id: string; from: string; to: string };
type Frame = { id: string; u: string; d: string; s: string; w: string; st: string; e: string };
type Step = { a: number; b: number; t: number; ms: number };
type Api = {
  chat: {
    context(id: string, cards: Card[], links: Link[]): { text: string; pictures: number[]; items: string[] };
    parse(c: unknown): { s: string; m: Array<{ q: string; a: string; f: Array<{ u: string; t: string; k: string }> }> };
    text(chat: unknown): string;
    answer(msgs: unknown, q: string): string;
  };
  frames: {
    plan(count: number, opts: Record<string, unknown>): Step[];
    refs(list: Frame[], i: number): { drawing: string; prev: string; first: string };
    parse(c: unknown): { f: Frame[]; sp: string; sm: number; lp: string; rl: number; from: string; out: string };
    text(fr: unknown): string;
    name(i: number, n: number): string;
  };
  instructionsFor(id: string): string;
};

const store = new Map<string, string>();
const sandbox: Record<string, unknown> = {
  console,
  localStorage: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size; },
  },
  setTimeout: () => 0,
  clearTimeout: () => {},
  fetch: () => Promise.reject(new TypeError("offline")),
};
sandbox.window = sandbox;
vm.createContext(sandbox);
const source = readFileSync("public/buzzy/whiteboard.js", "utf8");
vm.runInContext(source, sandbox, { filename: "whiteboard.js" });
const api = sandbox.BeeZillaWhiteboard as Api;
let boards = 0;
const summary = (cards: Card[], links: Link[] = []) => {
  const id = "t" + ++boards;
  store.set("bz.board." + id, JSON.stringify({ v: 2, cards, links, view: { x: 0, y: 0, z: 1 }, sync: { rev: null, dirty: false, base: null } }));
  return api.instructionsFor(id);
};
const L = (from: string, to: string): Link => ({ id: `l-${from}-${to}`, from, to });

const photo: Card = { id: "p", kind: "image", title: "Sunset over the bay", url: "/api/buzzy/assets/12", contentType: "image/png", x: 0, y: 0 };
const note: Card = { id: "n", kind: "note", title: "Palette", body: "Warm oranges, a low horizon.", x: 0, y: 200 };
const other: Card = { id: "o", kind: "note", title: "Shopping", body: "Milk and eggs.", x: 0, y: 900 };
const convo: Card = { id: "chat", kind: "chat", title: "Conversation", x: 900, y: 0 };
const ask = (id: string, chat?: unknown): Card => ({ id, kind: "ask", title: "Chat", x: 400, y: 0, chat: chat === undefined ? undefined : JSON.stringify(chat) });

console.log("What a chat on the board reads");

ok("a chat reads what is joined to it, and nothing else on the board", () => {
  const r = api.chat.context("q", [photo, note, other, ask("q")], [L("p", "q")]);
  eq(r.items, ["p"]);
  truthy(r.text.includes("Sunset over the bay"), "names the picture");
  truthy(!r.text.includes("Milk and eggs") && !r.text.includes("Palette"), "leaves the rest of the board out");
  truthy(/what “this”, “it” and “these” mean here/.test(r.text), "says what 'this' is");
});

ok("the How it works box's own line brings nothing; a line the person draws from it does", () => {
  const box = { id: "howitworks", kind: "trace", title: "How it works", x: 0, y: 0, trace: "" };
  eq(api.chat.context("q", [box, ask("q")], [{ ...L("howitworks", "q"), label: "This is the output" } as Link]).items, []);
  eq(api.chat.context("q", [box, ask("q")], [L("howitworks", "q")]).items, ["howitworks"]);
});

ok("lines chain into it (a note → a picture → the chat brings both), each once", () => {
  const r = api.chat.context("q", [photo, note, ask("q")], [L("n", "p"), L("p", "q"), L("n", "q")]);
  eq(r.items.slice().sort(), ["n", "p"]);
  truthy(r.text.includes("Warm oranges"), "the note's words come along");
});

ok("an area joined to it brings what is inside the area", () => {
  const area: Card = { id: "a", kind: "area", title: "Moodboard", x: -40, y: -40, w: 500, h: 400 };
  const r = api.chat.context("q", [area, photo, note, other, ask("q")], [L("a", "q")]);
  eq(r.items.slice().sort(), ["n", "p"]);
});

ok("every made thing it can reach is named for the server, not only pictures (CR-75, room 16665 #1)", () => {
  // The exact defect: the 3D maker's chat was line-joined only to its skill card,
  // and the clip two cards away was invisible — "the video" resolved to nothing
  // and the answer asked for an upload the board already had.
  const clip: Card = { id: "v", kind: "video", title: "NYC helicopter clip", url: "/api/buzzy/assets/8562", contentType: "video/mp4", x: 0, y: 0 };
  const model: Card = { id: "m", kind: "model", title: "bee.glb", url: "/api/buzzy/assets/90", contentType: "model/gltf-binary", x: 0, y: 300 };
  const r = api.chat.context("q", [clip, note, model, ask("q")], [L("v", "n"), L("n", "q"), L("m", "q")]);
  truthy(/\[\[board-artifacts: 90:model:bee\.glb; 8562:video:NYC helicopter clip\]\]/.test(r.text), "the artifacts line, traversal order");
  eq(r.text.match(/\[\[board-artifacts/g)?.length ?? 0, 1, "exactly one artifacts line");
  // A picture joined in is still a picture (the pictures line) and appears as an
  // artifact too — the kinds are told apart by name.
  const r2 = api.chat.context("q", [photo, clip, ask("q")], [L("p", "q"), L("v", "q")]);
  truthy(/\[\[board-pictures: 12\]\]/.test(r2.text), "the pictures line stays");
  truthy(/12:image:Sunset over the bay; 8562:video:NYC helicopter clip/.test(r2.text), "and the artifact line names both kinds");
  // A card with no Library address (a web link) is not an artifact.
  const web: Card = { id: "w", kind: "api", title: "A web card", url: "https://beezilla.net/example", x: 0, y: 600 };
  const r3 = api.chat.context("q", [web, ask("q")], [L("w", "q")]);
  truthy(!/\[\[board-artifacts/.test(r3.text), "no artifacts line without Library files");
});

ok("another chat joined to it brings its exchanges (branching, Slashspace's way)", () => {
  const first = ask("c1", { v: 1, m: [{ q: "What colours are in it?", a: "Mostly orange and deep blue.", f: [] }] });
  const r = api.chat.context("q", [photo, first, ask("q")], [L("p", "c1"), L("c1", "q")]);
  eq(r.items.slice().sort(), ["c1", "p"]);
  truthy(r.text.includes("Mostly orange and deep blue."), "the first chat's answer is read");
});

ok("the conversation card is never read into a chat", () => {
  const r = api.chat.context("q", [convo, photo, ask("q")], [L("chat", "q"), L("p", "q")]);
  eq(r.items, ["p"]);
});

ok("nothing joined: it answers on its own", () => {
  const r = api.chat.context("q", [photo, ask("q")], []);
  eq(r.items, []);
  truthy(/nothing is joined to yet/.test(r.text));
  eq(r.pictures, []);
});

ok("its pictures are named on the top lines the server takes off (drawn from, looked at), at most four", () => {
  const pics: Card[] = [1, 2, 3, 4, 5].map((i) => ({ id: "p" + i, kind: "image", title: `Shot; ${i} [x]`, url: `/api/buzzy/assets/${100 + i}`, x: i * 10, y: 0 }));
  const r = api.chat.context("q", [...pics, ask("q")], pics.map((p) => L(p.id, "q")));
  eq(r.pictures, [101, 102, 103, 104]);
  const taken = takeBoardPictures(r.text);
  eq(taken.ids, [101, 102, 103, 104], "the server reads the picture line");
  const seen = takeBoardSeen(taken.text);
  eq(seen.seen.map((s) => s.id), [101, 102, 103, 104], "and the looked-at line");
  truthy(seen.seen.every((s) => !/[;[\]]/.test(s.label)), "labels carry no separators");
  const arts = takeBoardArtifacts(seen.text);
  eq(arts.artifacts.map((a) => a.id), [101, 102, 103, 104, 105], "the artifact line carries what the picture cap left out (cap 24, all kinds)");
  truthy(!/\[\[board-/.test(arts.text), "nothing of the markers is left for the model");
});

ok("a picture from another website is read as a link, never sent as a Library picture", () => {
  const web: Card = { id: "w", kind: "image", title: "From the web", url: "https://example.com/a.png", x: 0, y: 0 };
  const r = api.chat.context("q", [web, ask("q")], [L("w", "q")]);
  eq(r.pictures, []);
  truthy(r.text.includes("https://example.com/a.png"));
});

console.log("\nA chat's and an animation's saved details");

ok("a chat keeps its conversation id and its last eight exchanges, and drops unsafe addresses", () => {
  const raw = {
    s: "sess_abc123DEF456", m: Array.from({ length: 11 }, (_, i) => ({
      q: "Q" + i, a: "A" + i,
      f: [{ u: "/api/buzzy/assets/7", t: "pic", k: "image" }, { u: "javascript:alert(1)", t: "bad" }, { u: "data:image/png;base64,AAAA", t: "bad" }],
    })),
  };
  const c = api.chat.parse({ chat: JSON.stringify(raw) });
  eq(c.s, "sess_abc123DEF456");
  eq(c.m.length, 8);
  eq(c.m[0]!.q, "Q3");
  eq(c.m[7]!.f.map((f) => f.u), ["/api/buzzy/assets/7"]);
  eq(api.chat.parse({ chat: JSON.stringify({ s: "not a session" }) }).s, "");
  eq(api.chat.parse({ chat: "{not json" }).m, []);
});

ok("a chat's text stays within what the account keeps, oldest exchanges first to go", () => {
  const big = { s: "", m: Array.from({ length: 8 }, (_, i) => ({ q: "q".repeat(1200), a: String(i).repeat(4000), f: [] })) };
  const t = api.chat.text(big);
  truthy(t.length <= 20000, `${t.length} characters (a board of many chats must still save: 1 MB in all)`);
  const back = JSON.parse(t) as { m: Array<{ a: string }> };
  truthy(back.m[back.m.length - 1]!.a.startsWith("7"), "the newest exchange is kept");
});

ok("a pending question settles only from an assistant row after its own user row (#793 review)", () => {
  const row = (role: "user" | "assistant", content: string) => ({ role, content });
  const log = [row("user", "What is a sunset?"), row("assistant", "Mostly orange.")];
  eq(api.chat.answer(log, "What is a sunset?"), "Mostly orange.", "its own answer settles it");
  // The defect: a pending turn whose answer never landed took the LAST assistant
  // row — the previous turn's reply — and showed it as the new question's answer.
  eq(api.chat.answer(log, "What about the bay?"), "", "the previous turn's reply is not the new question's answer");
  eq(api.chat.answer([row("user", "What about the bay?")], "What about the bay?"), "", "a question with no answer row at all");
  eq(api.chat.answer([], "Anything?"), "", "an empty log");
  eq(api.chat.answer(null, "Anything?"), "", "no rows to read");
  // And the card settles through that rule: a chat with no session yet says the
  // answer didn't arrive (never a silent empty turn), and the log settle asks
  // for the row after the matching question.
  truthy(/if \(!ch0\.s\) \{[\s\S]{0,420}noteMissing\(c\)/.test(source), "no session: the pending turn is noted, not left silent");
  truthy(/var ans = settledAnswer\(msgs, l\.q\)/.test(source), "the log settle goes through the matching-row rule");
});

ok("an animation starts as Before and After, with sensible ways to play", () => {
  const fr = api.frames.parse({});
  eq(fr.f.length, 2);
  eq([fr.sp, fr.sm, fr.lp, fr.rl], ["normal", 1, "bounce", 1]);
  eq([api.frames.name(0, 4), api.frames.name(1, 4), api.frames.name(2, 4), api.frames.name(3, 4)], ["Before", "Step 1", "Step 2", "After"]);
});

ok("an animation's frames keep Library pictures and https only, at most twelve", () => {
  const fr = api.frames.parse({ frames: JSON.stringify({
    sp: "warp", lp: "loop", sm: 0, rl: 0,
    f: Array.from({ length: 15 }, (_, i) => ({ id: "f" + i, u: i === 0 ? "javascript:x" : i === 1 ? "https://example.com/a.png" : "/api/buzzy/assets/" + i, d: "data:image/png;base64,AA" })),
  }) });
  eq(fr.f.length, 12);
  eq(fr.f[0]!.u, "");
  eq(fr.f[1]!.u, "https://example.com/a.png");
  eq(fr.f[2]!.u, "/api/buzzy/assets/2");
  truthy(fr.f.every((f) => f.d === ""), "no data: drawing survives");
  eq([fr.sp, fr.sm, fr.lp, fr.rl], ["normal", 0, "loop", 0]);
});

ok("an animation's details stay within what the account keeps, its pictures always kept (review, 2026-12-07)", () => {
  const long = "https://example.com/" + "x".repeat(2000);
  const fr = api.frames.parse({ frames: JSON.stringify({ f: Array.from({ length: 12 }, (_, i) => ({ id: "f" + i, u: long + i, d: long + "d" + i, w: "w".repeat(300), e: "e".repeat(200), st: "failed" })) }) });
  const t = api.frames.text(fr);
  truthy(t.length <= 60000, `${t.length} characters`);
  const back = api.frames.parse({ frames: t });
  eq(back.f.length, 12);
  truthy(back.f.every((f, i) => f.u === long + i && f.d === long + "d" + i), "every picture address kept");
  const r = cleanWhiteboard({ v: 2, cards: [{ id: "c", kind: "frames", title: "Animation", x: 0, y: 0, frames: t }], links: [] });
  truthy(r.ok && JSON.parse(String(r.state.cards[0]!.frames)).f.length === 12, "the account keeps all twelve frames");
});

ok("the account keeps a chat's and an animation's details only on their own kind of card", () => {
  const chat = JSON.stringify({ v: 1, s: "sess_abc123DEF456", m: [{ q: "Hi", a: "Hello", f: [{ u: "javascript:1", t: "x" }, { u: "/api/buzzy/assets/9", t: "p", k: "image" }], extra: "x" }], evil: 1 });
  const frames = JSON.stringify({ v: 1, sp: "fast", f: [{ id: "f1", u: "/api/buzzy/assets/3", d: "http://insecure.example/x.png", s: "made", st: "running", w: "lands" }], hack: true });
  const r = cleanWhiteboard({
    v: 2,
    cards: [
      { id: "c1", kind: "ask", title: "Chat", x: 0, y: 0, chat },
      { id: "c2", kind: "frames", title: "Animation", x: 0, y: 0, frames },
      { id: "c3", kind: "note", title: "Note", x: 0, y: 0, chat, frames },
      { id: "c4", kind: "ask", title: "Chat", x: 0, y: 0, chat: "[1,2]" },
    ],
    links: [],
  });
  truthy(r.ok, "cleaned");
  if (!r.ok) return;
  const [c1, c2, c3, c4] = r.state.cards;
  const kept = JSON.parse(String(c1!.chat));
  eq(kept, { v: 1, s: "sess_abc123DEF456", m: [{ q: "Hi", a: "Hello", f: [{ u: "/api/buzzy/assets/9", t: "p", k: "image" }] }] });
  const f = JSON.parse(String(c2!.frames));
  eq(f.sp, "fast");
  eq(f.f[0], { id: "f1", u: "/api/buzzy/assets/3", s: "made", w: "lands" }, "an insecure address and a stale 'running' are not kept");
  eq(f.hack, undefined);
  truthy(!("chat" in c3!) && !("frames" in c3!), "a note carries neither");
  truthy(!("chat" in c4!), "not an object: dropped");
});

ok("the board's view names a chat and an animation for BeeZilla", () => {
  const v = cleanBoardView({ v: 1, open: true, zoom: 1, total: 2, selected: [], items: [
    { id: "a", kind: "Chat", title: "Chat", x: 0, y: 0, w: 300, h: 200, d: 0 },
    { id: "b", kind: "Animation", title: "Animation", x: 400, y: 0, w: 500, h: 260, d: 10 },
  ], offItems: [], offCount: 0, offKinds: {} });
  eq(v && v.items.map((i) => i.kind), ["Chat", "Animation"]);
});

ok("the main conversation hears of a chat and an animation in passing", () => {
  const s = summary([photo, ask("q", { v: 1, m: [{ q: "How old is this photo?", a: "It looks recent.", f: [] }] }),
    { id: "fr", kind: "frames", title: "Animation", x: 0, y: 500, frames: JSON.stringify({ f: [{ id: "a", u: "/api/buzzy/assets/1" }, { id: "b" }] }) }], [L("p", "q")]);
  truthy(s.includes("Also on the board:"), s);
  truthy(/- Chat: They asked: How old is this photo\?/.test(s), "the chat's exchange");
  truthy(/- Animation: 2 frames \(Before has a picture; After is empty\)/.test(s), "the frames");
});

console.log("\nHow an animation plays, and what a drawn frame is made from");

ok("back and forth: Before, the steps, After, then back down (each move in between frames that fade)", () => {
  const plan = api.frames.plan(3, { sp: "normal", sm: 1, lp: "bounce" });
  const holds = plan.filter((s) => s.t === 0).map((s) => s.a);
  eq(holds, [0, 1, 2, 1]);
  const moves = plan.filter((s) => s.t > 0);
  truthy(moves.every((s) => s.t > 0 && s.t < 1), "in-between frames sit strictly between two keyframes");
  truthy(moves.length >= 4 * 2, "every move has in-between frames");
  const total = plan.reduce((n, s) => n + s.ms, 0);
  truthy(total > 3000 && total < 6000, `a loop of ${total} ms`);
});

ok("round and round: After goes on to Before; flip-book: no fades", () => {
  const plan = api.frames.plan(2, { lp: "loop", sm: 0, sp: "fast" });
  eq(plan, [{ a: 0, b: 0, t: 0, ms: 200 }, { a: 1, b: 1, t: 0, ms: 200 }]);
  const smooth = api.frames.plan(2, { lp: "loop", sm: 1, sp: "slow" });
  eq(smooth.filter((s) => s.t > 0).map((s) => `${s.a}>${s.b}`).filter((v, i, all) => all.indexOf(v) === i), ["0>1", "1>0"]);
});

ok("a drawn frame is made from the frame before it and the first one", () => {
  const F = (u: string, d = ""): Frame => ({ id: "x", u, d, s: "", w: "", st: "", e: "" });
  const list = [F("/api/buzzy/assets/1"), F("/api/buzzy/assets/2"), F("", "/api/buzzy/assets/30"), F("", "/api/buzzy/assets/40")];
  eq(api.frames.refs(list, 2), { drawing: "/api/buzzy/assets/30", prev: "/api/buzzy/assets/2", first: "/api/buzzy/assets/1" });
  eq(api.frames.refs(list, 1), { drawing: "", prev: "/api/buzzy/assets/1", first: "" }, "the first is not sent twice");
  eq(api.frames.refs(list, 0), { drawing: "", prev: "", first: "" }, "the first frame is made from its drawing alone");
  const gap = [F("", "/api/buzzy/assets/9"), F("", "/api/buzzy/assets/10")];
  eq(api.frames.refs(gap, 1).prev, "", "a drawing that is not a picture yet is no reference");
});

console.log("\nThe page code");

ok("the rail: Select, Move the board, then Chat and writing on C, starting with Chat", () => {
  const ids = [...source.matchAll(/^\s*\{ id: "(\w+)", label: "[^"]*", name: "[^"]*", icon: "\w+", key: "(\w)"/gm)].map((m) => `${m[1]}:${m[2]}`);
  eq(ids, ["select:V", "hand:H", "chat:C", "agent:A", "draw:D", "video:F", "upload:U", "image:I"]);
  truthy(/key: "C", tools: \[\s*\["ask", "Chat",/.test(source), "Chat is the group's first tool");
  truthy(/\["note", "Note", "A sticky note/.test(source) && /\["heading", "Heading"/.test(source), "Note, Text and Heading are still there");
  truthy(/var map = \{[^}]*c: "ask"[^}]*n: "note"/.test(source), "C takes up the chat, N still the note");
});

ok("a line let go on empty board makes a chat joined to where it came from, not a step", () => {
  const body = source.slice(source.indexOf("function startConnect("), source.indexOf("// ── An animation from frames (kind \"frames\")"));
  truthy(body.length > 500, "found startConnect");
  truthy(/popAsk\(c, \{ x: Math\.round\(p\.x \+ 6\), y: Math\.round\(p\.y - 40\) \}\)/.test(body), "popAsk on let-go");
  truthy(!/addCard\(\{ kind: "skill", title: "New step"/.test(body), "no new step any more");
  truthy(/"skill", "a step"\], \["note", "a note"\]/.test(source), "a step or a note is one press away");
});

ok("Shift + scroll moves the board sideways, and the keys list says so", () => {
  truthy(/if \(e\.shiftKey && !dx && dy\) \{ dx = dy; dy = 0; \}/.test(source));
  truthy(source.includes('["Shift + scroll", "Move the board sideways"]'));
});

ok("the Miro defaults are wired: copy/paste events, Alt+drag, front/back, group, Enter, Undo buttons", () => {
  truthy(source.includes('document.addEventListener("paste", onPaste);') && source.includes('document.addEventListener("copy", onCopy);'), "copy and paste");
  truthy(/var copying = e\.altKey &&/.test(source), "Alt/Option + drag");
  truthy(/e\.key === "PageUp" \|\| e\.key === "\]"/.test(source) && /e\.key === "PageDown" \|\| e\.key === "\["/.test(source), "front and back");
  truthy(/if \(mod && \(e\.key === "g" \|\| e\.key === "G"\)\)/.test(source), "group");
  truthy(/e\.key === "Enter" && !mod && !e\.altKey && a === canvas/.test(source), "Enter edits");
  truthy(source.includes('zbtn("undo", "Undo (Ctrl/⌘+Z)"') && source.includes('zbtn("redo", "Redo (Shift+Ctrl/⌘+Z)"'), "Undo and Redo buttons");
});

ok("the right button only moves the board: no menu, held or clicked; a card's menu is behind its own dots (owner, 2026-12-25)", () => {
  // Heard before the cards hear it, so it moves the board from anywhere on it, and no card is chosen by it.
  truthy(/canvas\.addEventListener\("pointerdown", function \(e\) \{\s*if \(!isRight\(e\) \|\| writingIn\(e\.target\)\) return;\s*e\.stopImmediatePropagation\(\);[\s\S]{0,80}rightPan\(e\);\s*\}, true\);/.test(source), "the right press goes to rightPan");
  truthy(/addEventListener\("mousedown", function \(e\) \{ if \(isRight\(e\) && !writingIn\(e\.target\)\) e\.preventDefault\(\); \}, true\)/.test(source), "and to nothing else");
  // The browser's "a menu, please" comes on the press on a Mac and after letting go on Windows: neither opens one.
  truthy(source.includes('document.addEventListener("contextmenu", noRightMenu, true);') && source.includes('document.removeEventListener("contextmenu", noRightMenu, true);'));
  const pan = source.slice(source.indexOf("function rightPan(e)"), source.indexOf('canvas.addEventListener("contextmenu"'));
  truthy(pan.length > 200 && !/openMenu/.test(pan), "letting go of the right button opens nothing");
  const heard = source.slice(source.indexOf('canvas.addEventListener("contextmenu"'), source.indexOf("function cardButton("));
  truthy(/if \(e\.button === 2\) return;[\s\S]*openMenu\(/.test(heard), "what is left is a finger held down and a screen reader");
  // The menu is about the cards it was opened for, keeps to its own keys, and doesn't outlive a board drawn anew or folded away.
  truthy(/menuOf\.cards\.map\([\s\S]{0,160}closeMenu\(true\);\s*if \(mine\.length\) selectOnly\(mine\);/.test(source), "its cards");
  truthy(/if \(!menu\.contains\(document\.activeElement\)\) return;/.test(source), "its keys");
  truthy(/function rebuild\(\) \{\s*closeMenu\(\);/.test(source) && /destroy: function \(\) \{[\s\S]{0,2600}closeMenu\(\);/.test(source), "its end");
  // Every kind of card goes through fillCard, so every kind has the button.
  truthy(/function fillCard\(n, c\) \{[\s\S]{0,400}cardButton\(n, c\);/.test(source), "every card has its dots");
  eq((source.match(/openMenu\(/g) || []).length, 4, "openMenu: itself, any three dots (opensMenu), a held finger or a screen reader, the menu key:");
});

ok("the animation's GIF is made in the browser with the vendored encoder, whose licence ships with it", () => {
  truthy(source.includes('import("/buzzy/vendor/gifenc/gifenc.esm.js")'));
  const lic = readFileSync("public/buzzy/vendor/gifenc/LICENSE.md", "utf8");
  truthy(/MIT License/.test(lic) && /Matt DesLauriers/.test(lic));
  const lib = readFileSync("public/buzzy/vendor/gifenc/gifenc.esm.js", "utf8");
  truthy(/export\{[^}]*GIFEncoder[^}]*\}/.test(lib) && /applyPalette/.test(lib) && /quantize/.test(lib));
});

console.log(`\nboard chat: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
