// node --test scripts/test-sweep-key-shapes.mjs
// A key pasted into a chat is held before anything is sent: 50 shapes of keys, 50 things that only
// look like one, and the places a person can write to BeeZilla: Talk's box, the chat inside a project
// or the music studio, the chat on the board, and Code Monkey's two answer boxes. Every key is made up here, in pieces, so that no scanner takes one for real.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
class Node {
  constructor(tag) { Object.assign(this, { tag, kids: [], on: {}, attrs: {}, style: {}, value: "", hidden: false, text: "" }); }
  appendChild(k) { this.kids.push(k); k.parentNode = this; return k; }
  addEventListener(name, fn) { this.on[name] = fn; }
  setAttribute(k, v) { this.attrs[k] = v; }
  querySelectorAll() { return []; }
  focus() {}
  set textContent(t) { this.kids = []; this.text = String(t); }
  get textContent() { return this.text + this.kids.map((k) => k.textContent).join(""); }
}
const document = { head: new Node("head"), createElement: (t) => new Node(t), createTextNode: (t) => { const n = new Node("#text"); n.text = t; return n; }, getElementById: () => null };
const page = (extra = {}) => {
  const ctx = vm.createContext({ window: {}, URL, document, ...extra });
  vm.runInContext(read("public/buzzy/key-check.js"), ctx);
  return ctx;
};
const K = page().window.BeeZillaKeyCheck;

const m = (n, from = 0) => "Zq7Rk2Vx9Lm4Tb8Wn3Hd6Yc1Pf5Gs0Jt".repeat(6).slice(from, from + n), low = (n) => m(n).toLowerCase(), hex = (n) => "9f3c1a7e5b2d8046".repeat(8).slice(0, n);
const uuid = "123e4567-e89b-42d3-a456-426614174000";
/** These say what they are: held anywhere in a message. */
const NAMED = {
  openai: "sk-" + m(48), "openai project": "sk-proj-" + m(80) + "_" + m(20), "openai service": "sk-svcacct-" + m(60), "openai admin": "sk-admin-" + m(60),
  anthropic: "sk-ant-api03-" + m(90) + "-" + m(6) + "AA", openrouter: "sk-or-v1-" + hex(64), gemini: "AIza" + m(35), "gemini, new": "AQ.Ab8" + m(48), groq: "gsk_" + m(52), xai: "xai-" + m(80),
  perplexity: "pplx-" + m(48), "hugging face": "hf_" + m(34), replicate: "r8_" + m(37), nvidia: "nvapi-" + m(64), together: "tgp_v1_" + m(43), fireworks: "fw_" + m(24), deepseek: "sk-" + hex(32),
  cerebras: "csk-" + low(48), elevenlabs: "sk_" + hex(48), voyage: "pa-" + m(43), tavily: "tvly-dev-" + m(32), langsmith: "lsv2_pt_" + hex(32) + "_" + hex(10), fal: uuid + ":" + hex(32),
  github: "ghp_" + m(36), "github, fine": "github_pat_" + m(22) + "_" + m(59), gitlab: "glpat-" + m(20), stripe: "sk_" + "live_" + m(24), "stripe, limited": "rk_" + "live_" + m(24),
  "slack bot": "xoxb-" + "1234567890-1234567890123-" + m(24), "slack app": "xapp-" + "1-A012ABCDEFG-1234567890123-" + hex(64), aws: "AKIA" + "QWERTYUIOPAS1234", npm: "npm_" + m(36),
  sendgrid: "SG." + m(22) + "." + m(43), twilio: "SK" + hex(32), mailgun: "key-" + hex(32), shopify: "shpat_" + hex(32), digitalocean: "dop_v1_" + hex(64), discord: "MTA" + m(23) + "." + m(6) + "." + m(38),
  telegram: "123456789:AA" + m(33), notion: "ntn_" + m(46), airtable: "pat" + m(14) + "." + hex(64), linear: "lin_api_" + m(40), supabase: "sbp_" + hex(40), "google sign-in": "GOCSPX-" + m(28),
  "signed token": "eyJ" + "hbGciOiJIUzI1NiJ9.eyJ" + "zdWIiOiIxMjM0NTY3ODkwIn0." + m(43), "private key": "-----BEGIN PRIVATE " + "KEY-----\n" + m(64) + "\n-----END PRIVATE KEY-----", database: "postgres://admin:" + m(16) + "@db.example.com:5432/app",
};
/** These say nothing: held when they are the whole message, or when it speaks of a key. */
const NAMELESS = { mistral: m(32), cohere: m(40), azure: hex(32), "azure, new": m(84), "aws, the secret half": m(18) + "/" + m(12, 18) + "+" + m(8, 2), vercel: m(24) };
const INNOCENT = [
  "What's the weather like?", "sk-8 is a road near here", "Where do I put my API key?", "the key is to start early", "my key is on the table by the door", uuid, "Order 1Z999AA10123456784",
  "tracking number 9400 1000 0000 0000 0000 00", "IBAN DE00 0000 0000 0000 0000 00", `https://docs.google.com/document/d/1${m(43)}/edit`, "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://example.com/reset?page=abc",
  "spring-sale-poster-final-version-2026-12-24.png", "IMG_20261224_101112345_HDR.jpg", `Explain what this hash is: ${hex(64)}`, `commit ${hex(40)} broke the build`, "A1B2C3 is the postcode", "data:image/png;base64,iVBORw0KGgo=",
  `bc1q${low(38)} is a wallet address`, "The secret to good bread is time", "Which auth token library should I use?", "my access key ring broke, plan a new one", "xoxo-love-you-all", "0x" + hex(40), "4111 1111 1111 1111", "+1 306 555 0123",
  "npm install @types/node@22.10.2", "ghp stands for what?", `https://app.example.com/talk?job=job_${low(24)}`, "Supercalifragilisticexpialidocious", "screenshot_2026-12-24_at_10.11.12_final_v2", "9780306406157", "gpt-4o-mini-2024-07-18",
  "a_very_long_variable_name_in_my_code_2", "CamelCaseFunctionNameWithNumbers12345678", "key: C# minor, 120 bpm", "The API key page at https://platform.example.com/account/api-keys/project-settings-2026-12",
  "https://example.com:8080/a@b", "Meet at 10:30, room SG.12", "pat the dog. 1234567890", "npm_config_cache is set wrong", "Rename it to key-visual-winter-campaign-2026-v3-final", "The key is AbCd", "ftp://files.example.com/pub/list.txt",
  "Write me 24 lines about 1234567890123456789012", "-----BEGIN CERTIFICATE-----", "My license plate is AKIA 123", "eyJ is how such tokens start, why?", "docs/plans/2026/12/24/winter-campaign/notes-1234", "MonTueWedThuFriSatSun20261224",
];

test("a key is noticed: alone, after a word about keys, and in any sentence when it says what it is", () => {
  assert.ok(Object.keys(NAMED).length + Object.keys(NAMELESS).length >= 50);
  const missed = [];
  for (const [name, key] of Object.entries({ ...NAMED, ...NAMELESS })) {
    if (!K.looksLikeKey(key)) missed.push(`${name}, alone`);
    if (!K.looksLikeKey(`my API key is ${key}`)) missed.push(`${name}, after "my API key is"`);
    if (name in NAMED && !K.looksLikeKey(`Use this one please: ${key} and carry on`)) missed.push(`${name}, in a sentence`);
  }
  assert.deepEqual(missed, []);
});
test("what only looks like one is sent like any other message", () => {
  assert.ok(INNOCENT.length >= 50);
  assert.deepEqual(INNOCENT.filter((t) => K.looksLikeKey(t)), []);
});

const HELD = "use sk-" + m(48);
test("the chat in a project and in the music studio holds it, and sends it only on its own button", () => {
  const sent = [], ctx = page({
    localStorage: { getItem: () => null, setItem() {} }, performance: { now: () => 0 }, TextDecoder, Intl,
    fetch: (_url, o) => { sent.push(JSON.parse(o.body).message); return new Promise(() => {}); },
  });
  vm.runInContext(read("public/buzzy/chat.js"), ctx);
  const host = new Node("host");
  ctx.window.BeeZillaChat.mount(host, {});
  const [, , , row, asks] = host.kids[0].kids, [input, button] = row.kids;
  input.value = HELD; button.on.click();
  assert.deepEqual([sent.length, input.value, asks.hidden, asks.attrs.role], [0, HELD, false, "status"]);
  assert.match(asks.textContent, /wasn't sent.*its own box/); assert.ok(!asks.textContent.includes("sk-"), "it isn't repeated");
  input.on.keydown({ key: "Enter", preventDefault() {} }); assert.equal(sent.length, 0, "Enter again is not a yes");
  input.value = "never mind"; input.on.input(); assert.equal(asks.hidden, true);
  input.value = HELD; button.on.click();
  asks.kids.at(-1).on.click(); assert.deepEqual([sent, input.value, asks.hidden], [[HELD], "", true]);
});
test("the chat on the board holds it the same way", () => {
  const src = read("public/buzzy/whiteboard.js"), from = src.indexOf('      var keyHold = el("div", "wb-ask-alt");'), to = src.indexOf("      // Enter asks, Shift+Enter is a new line");
  assert.ok(from > 0 && to > from);
  assert.equal(src.split("askSend(c, box.value)").length, 1, "no way round it is left in the form");
  assert.match(src.slice(to), /^[\s\S]{0,4000}form\.appendChild\(keyHold\);/, "and it stands in the form");
  assert.equal(src.split("askIt();").length, 3, "Enter and the Ask button both go through it");
  const sent = [], ctx = page({ sent, el: (t, cls) => Object.assign(new Node(t), { cls }), box: { value: HELD }, c: { id: "c1" }, askBusy: {}, askSend: (_c, t) => sent.push(t) });
  vm.runInContext(src.slice(from, to) + "\nthis.ask = askIt; this.row = keyHold;", ctx);
  ctx.ask(); ctx.ask(); assert.deepEqual([sent.length, ctx.row.hidden], [0, false]);
  ctx.row.kids.at(-1).on.click(); assert.deepEqual([sent, ctx.row.hidden], [[HELD], true]);
  ctx.box.value = "Hello"; ctx.ask(); assert.deepEqual([sent[1], ctx.row.hidden], ["Hello", true]);
});

test("Talk's box holds it: nothing is sent, the words stay, and each answer does what it says", () => {
  const talk = read("public/buzzy/talk.html"), from = talk.indexOf("    var keyAnyway = null;"), to = talk.indexOf("    function toggleMic() {");
  assert.ok(from > 0 && to > from);
  const el = (id) => ({ id, hidden: true, textContent: "", value: "", focused: 0, focus() { this.focused++; } }), els = {}, sent = [], opened = [];
  for (const id of ["chatInput", "keyHold", "keyHoldText"]) els[id] = el(id);
  const ctx = vm.createContext({
    window: { BeeZillaKeyCheck: K, bzOpenKeyDialog: () => opened.push(1) }, document: { getElementById: (id) => els[id] ?? null }, Promise,
    voice: { turnSeq: 0, mic: true, sending: true }, quietWindow() {}, paintVoice() {}, rearmListening() { ctx.rearmed = true; },
    sendChatMessage: () => { sent.push(els.chatInput.value); }, sendFromBox: () => ctx.sendNow(),
  });
  vm.runInContext(talk.slice(from, to), ctx);
  const box = els.chatInput, row = els.keyHold;
  box.value = "Hello"; ctx.sendNow(); assert.deepEqual([sent.length, row.hidden], [1, true]);
  box.value = HELD; ctx.voice.sending = true; ctx.sendNow();
  assert.deepEqual([sent.length, row.hidden, box.value, ctx.rearmed, ctx.voice.sending], [1, false, HELD, true, false]);
  assert.match(els.keyHoldText.textContent, /wasn't sent.*its own box/); assert.ok(!els.keyHoldText.textContent.includes("sk-"), "it isn't repeated");
  ctx.sendNow(); assert.equal(sent.length, 1, "Enter again is not a yes");
  ctx.keyHoldAnswer("open"); assert.deepEqual([opened.length, sent.length, row.hidden, box.value], [1, 1, true, HELD]);
  ctx.sendNow(); ctx.keyHoldAnswer("back"); assert.deepEqual([box.focused, row.hidden, sent.length], [1, true, 1]);
  ctx.sendNow(); ctx.keyHoldAnswer("send"); assert.deepEqual([sent.length, sent[1], row.hidden], [2, HELD, true]);
  ctx.sendNow(); assert.deepEqual([sent.length, row.hidden], [2, false], "that yes was for one send");
});
test("an answer to Code Monkey, and what should change, are held too", () => {
  const src = read("public/buzzy/code-monkey.js"), from = src.indexOf("  function heldKey(t) {"), to = src.indexOf("  function onClick(e) {");
  assert.ok(from > 0 && to > from);
  assert.match(src.slice(to, to + 200), /if \(!t \|\| heldKey\(t\)\) return;/, "it comes before every button's own work");
  const ctx = page();
  vm.runInContext(src.slice(from, to) + "\nthis.heldKey = heldKey;", ctx);
  for (const kind of ["data-cm-answer", "data-cm-sendback"]) {
    const box = { value: HELD }, clicks = [];
    let row = null;
    const parentNode = { querySelector: (q) => (q === "textarea" ? box : row), appendChild: (n) => { row = n; } };
    const b = { parentNode, hasAttribute: (a) => a === kind, click: () => clicks.push(ctx.heldKey(b)) };
    assert.deepEqual([ctx.heldKey(b), ctx.heldKey(b), row.hidden], [true, true, false], kind);
    row.kids.at(-1).on.click(); assert.deepEqual([clicks, row.hidden], [[false], true], "these very words, once");
    assert.equal(ctx.heldKey(b), true);
    box.value = "Blue, please"; assert.deepEqual([ctx.heldKey(b), row.hidden], [false, true]);
  }
  assert.equal(ctx.heldKey({ hasAttribute: () => false }), false);
});
test("what goes along unasked, a note or a paper, goes without the key and is otherwise the same", () => {
  const held = [];
  for (const [name, key] of Object.entries({ ...NAMED })) {
    const out = K.hide(`Note "Shop": use ${key} and ring Sam`);
    if (!/^Note "Shop": use .*\[a key, left out\].* and ring Sam$/.test(out) || K.looksLikeKey(out)) held.push(`${name}: ${out}`);
  }
  assert.deepEqual(held, []);
  const odd = "Zq7Xk2".repeat(6);
  assert.equal(K.hide(`My API key\n\n${odd}\n${odd}`), `My API key\n\n[a key, left out]\n${odd}`, "a long odd word goes only where the words say key");
  assert.equal(K.hide("-----BEGIN RSA PRIVATE KEY-----\nMIIabc\nxyz\n-----END RSA PRIVATE KEY-----\nThanks"), "[a key, left out]\nThanks", "all of it, not its first line");
  for (const t of INNOCENT) assert.equal(K.hide(t), t);
  const view = { v: 1, open: true, items: [{ id: "c1", file: 12, words: HELD }, null], none: undefined };
  assert.equal(JSON.stringify(K.hide(view)), '{"v":1,"open":true,"items":[{"id":"c1","file":12,"words":"use [a key, left out]"},null]}');
  assert.equal(view.items[0].words, HELD, "what is on the board stays as it is");
});
test("Talk, the board's chats, its builder and a paper all use it", () => {
  const talk = read("public/buzzy/talk.html"), board = read("public/buzzy/whiteboard.js");
  const at = talk.indexOf('["boardInstructions", "boardView"].forEach'), built = talk.indexOf("const sendBody = {");
  assert.ok(built > 0 && at > built && at < talk.indexOf("const postOnce = function"), "after the message is put together, before it can go");
  const line = talk.slice(talk.lastIndexOf("\n", at), talk.indexOf("\n", at));
  const ctx = vm.createContext({ window: { BeeZillaKeyCheck: K }, sendBody: { message: "hi", boardInstructions: "Note: " + HELD, boardView: { items: [{ words: HELD }] } } });
  vm.runInContext(line, ctx);
  assert.doesNotMatch(JSON.stringify(ctx.sendBody), /sk-/); assert.equal(ctx.sendBody.message, "hi");
  assert.match(talk, /kept = window\.BeeZillaKeyCheck \? window\.BeeZillaKeyCheck\.hide\(words\) : words;[\s\S]{0,900}text: kept,/);
  assert.match(board, /return marks \+ \(K \? K\.hide\(rest\) : rest\);/);
  assert.match(board, /map: window\.BeeZillaKeyCheck \? window\.BeeZillaKeyCheck\.hide\(words\.text\)/);
  assert.equal(board.split("map: words.text").length, 1);
});
test("every page with a chat loads the check itself, before the chat; and no company's terms stand in it", () => {
  for (const [file, chat] of [["talk.html", "whiteboard.js"], ["project.html", "chat.js"], ["studio.html", "chat.js"]]) {
    const html = read("public/buzzy/" + file), at = html.indexOf('<script src="/buzzy/key-check.js"></script>');
    assert.ok(at > 0 && at < html.indexOf(`<script src="/buzzy/${chat}"></script>`), file);
  }
  assert.doesNotMatch(read("public/buzzy/key-check.js"), /Google's terms|improve its products|billing/, "aiTerms.ts says that, once");
});
