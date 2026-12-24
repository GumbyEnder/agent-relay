// The Open boards screen piece (public/buzzy/open-boards.js) — a source check, no browser.
//   - nothing a person wrote goes in as markup (no innerHTML at all in the file),
//   - every endpoint of the contract (src/lib/buzzy/openBoards.ts) is called,
//   - nothing closes on a click outside; Esc and an X do,
//   - web links carry rel noopener noreferrer nofollow ugc,
//   - browse.js mounts it in the Inspiration tab and destroys it when the tab is left,
//   - it runs against a tiny fake page and draws the sections in order,
//   - a shared board shows its picture, says whose it is and that this is no team, and is listed once;
//     Look has Build on it top left and the X top right, the work first, and no steps
//     (owner, 2026-12-23).
// usage: node scripts/test-open-boards-ui.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const js = read("public/buzzy/open-boards.js");
const css = read("public/buzzy/open-boards.css");
const browse = read("public/buzzy/browse.js");

let fails = 0;
let checks = 0;
const ok = (cond, msg) => {
  checks++;
  if (!cond) {
    fails++;
    console.log("FAIL " + msg);
  }
};

// 1. No markup from text.
ok(
  !/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.srcdoc|eval\(|new Function/.test(js),
  "open-boards.js must not use innerHTML/outerHTML/insertAdjacentHTML/document.write/eval",
);

// 2. Endpoints.
ok(/var BASE = "\/api\/buzzy\/open-boards"/.test(js), "BASE is /api/buzzy/open-boards");
const endpoints = [
  [/api\("GET", BASE\)/, "GET /open-boards"],
  [/api\("GET", BASE \+ "\/" \+ enc\(b\.handle\) \+ "\/" \+ enc\(b\.board\)\)/, "GET /open-boards/<handle>/<board>"],
  [/api\("POST", BASE \+ "\/" \+ enc\(handle\) \+ "\/" \+ enc\(boardId\) \+ "\/build", \{\}\)/, "POST .../build"],
  [/api\("GET", BASE \+ "\/builds"\)/, "GET /builds"],
  [/api\("POST", BASE \+ "\/builds\/" \+ enc\(b\.id\) \+ "\/send", body\)/, "POST /builds/<id>/send"],
  [/api\("GET", BASE \+ "\/changes"\)/, "GET /changes"],
  [/api\("GET", BASE \+ "\/changes\/" \+ enc\(change\.id\)\)/, "GET /changes/<id>"],
  [/BASE \+ "\/changes\/" \+ enc\(change\.id\) \+ "\/" \+ verb/, "POST /changes/<id>/accept|decline"],
  [/decide\(c, "accept"/, "accept verb"],
  [/decide\(c, "decline"/, "decline verb"],
  [/api\("GET", BASE \+ "\/opportunities"\)/, "GET /opportunities"],
];
for (const [re, what] of endpoints) ok(re.test(js), "endpoint not called: " + what);
ok(/bzOpenSession/.test(js) && /\/buzzy\/talk/.test(js), "opens a built board with bzOpenSession, else /buzzy/talk");
ok(/bz:privacy/.test(js), "re-renders on bz:privacy");
ok(!/setInterval|setTimeout/.test(js), "no timers");

// 3. No outside-click close.
ok(!/(document|window)\.addEventListener\(\s*["'](click|mousedown|pointerdown|mouseup|touchstart)["']/.test(js), "no document/window press listener");
ok(!/\b(backdrop|scrim|overlay|veil|shade)\b\s*\.addEventListener\(\s*["']click["']/.test(js), "no backdrop click handler");
const wrapLine = js.split("\n").find((l) => /wrap\.addEventListener\("mousedown"/.test(l)) || "";
ok(/preventDefault/.test(wrapLine) && !/close\(/.test(wrapLine), "a press on the dimmed page only keeps focus (never closes)");
ok(/e\.key === "Escape"/.test(js) && /top\.close\(\)/.test(js), "Esc closes the top dialog");
ok(/aria-modal/.test(js) && /"role", "dialog"/.test(js), "dialog has role and aria-modal");
ok(/"aria-label", "Close"/.test(js), "X button has an accessible name");
ok(/opener\.focus/.test(js), "focus returns to the opener");

// 4. External links.
ok(/LINK_REL = "noopener noreferrer nofollow ugc"/.test(js) && /\.rel = LINK_REL/.test(js), "web links carry rel noopener noreferrer nofollow ugc");
ok(/\^https\?:\\\/\\\//.test(js), "only http(s) addresses become links");

// 5. Colours: the three mode colours are not used.
ok(!/#(0f0|00ff00|2ecc71|22c55e|ff0000|e53935|ef4444|ffc107|ffeb3b)\b/i.test(css), "css writes no mode colour (green, yellow, red) of its own");
ok(/--obd-accent: var\(--bz-accent\)/.test(css) && !/#(8ec2ff|0b5cad)\b/i.test(css), "buttons take the page's accent, never a blue of their own");
ok(/min-height: 44px/.test(css) && /1\.25rem/.test(css), "buttons 44px, headings 20px");
ok(/:root\[data-theme="light"\]/.test(css), "light theme");

// 6. browse.js mounts and destroys it in the Inspiration tab.
ok(/mountedBoards = window\.BeeZillaOpenBoards\.mount\(/.test(browse), "browse.js mounts BeeZillaOpenBoards");
ok(/'<div class="bz-open-boards"><\/div><div class="bz-insp-kinds"/.test(browse) && /<div class="bz-insp-wall"><\/div>/.test(browse),
  "the container sits above the wall and its kind buttons (which stay right above the wall they filter)");
ok(/mountedBoards\.destroy\(\)/.test(browse), "browse.js destroys it when the tab is left");

// 7. Run it against a tiny fake page.
function fakeEl(tag) {
  const n = {
    tag, children: [], parentNode: null, className: "", textContent: "", attrs: {}, listeners: {}, style: {}, disabled: false,
    classList: {
      add(...c) { c.forEach((x) => { if (!n.classList.contains(x)) n.className = (n.className + " " + x).trim(); }); },
      remove(...c) { n.className = n.className.split(/\s+/).filter((x) => !c.includes(x)).join(" "); },
      contains(c) { return n.className.split(/\s+/).includes(c); },
      toggle(c, on) { if (on === undefined) on = !n.classList.contains(c); n.classList[on ? "add" : "remove"](c); return on; },
    },
    insertBefore(c, ref) { c.parentNode = n; const i = n.children.indexOf(ref); n.children.splice(i < 0 ? n.children.length : i, 0, c); return c; },
    querySelector(sel) { return walk(n).slice(1).find((x) => x.tag === sel) || null; },
    appendChild(c) { c.parentNode = n; n.children.push(c); return c; },
    removeChild(c) { n.children = n.children.filter((x) => x !== c); c.parentNode = null; return c; },
    replaceChild(c, old) { n.children[n.children.indexOf(old)] = c; c.parentNode = n; old.parentNode = null; return old; },
    setAttribute(k, v) { n.attrs[k] = String(v); },
    getAttribute(k) { return n.attrs[k]; },
    addEventListener(t, f) { (n.listeners[t] = n.listeners[t] || []).push(f); },
    contains(o) { return o === n || n.children.some((c) => c.contains && c.contains(o)); },
    querySelectorAll() { return []; },
    focus() {},
    get firstChild() { return n.children[0] || null; },
  };
  return n;
}
const walk = (n, out = []) => { out.push(n); n.children.forEach((c) => walk(c, out)); return out; };
const textOf = (n) => walk(n).map((x) => x.textContent).join(" | ");

const body = fakeEl("body");
const calls = [];
const statuses = {};
const json = (data, status = 200) => Promise.resolve({ ok: status < 400, status, text: () => Promise.resolve(JSON.stringify(data)) });
const routes = {
  "GET /api/buzzy/open-boards/changes": {
    ok: true,
    incoming: [
      { id: "c1", from: "ann", board: "b", boardTitle: "Garden", summary: "2 new cards", note: "hello", status: "waiting" },
      { id: "c2", from: "zed", boardTitle: "Old", summary: "gone", status: "accepted" },
    ],
    outgoing: [],
    waiting: 1,
  },
  "GET /api/buzzy/open-boards": {
    ok: true, mode: "open", sharing: true, myShared: 2,
    boards: [
      { handle: "bob", board: "x", title: "Bees", owner: "bob", cards: 3, titles: ["a", "b"], mine: false },
      { handle: "me", board: "y", title: "Mine", owner: "me", cards: 1, titles: [], mine: true },
    ],
  },
  "GET /api/buzzy/open-boards/builds": {
    ok: true,
    builds: [{ id: "k1", board: "nb", title: "Bees copy", sourceTitle: "Bees", owner: "bob", canSend: false, why: "Nothing new yet.", lastSent: { status: "waiting" } }],
  },
};
const win = { bzPrivacy: () => "open", addEventListener() {}, removeEventListener() {}, location: {}, scrollTo() {} };
win.window = win;
const ctx = {
  window: win,
  document: { createElement: fakeEl, body, activeElement: null, addEventListener() {}, removeEventListener() {} },
  fetch: (url, init) => {
    const k = (init.method || "GET") + " " + url;
    calls.push(k);
    return routes[k] ? json(routes[k], statuses[k] ?? 200) : json({ ok: false, error: "nope" }, 404);
  },
  encodeURIComponent, JSON, Promise, Array, String, Number, Date, console,
};
vm.createContext(ctx);
vm.runInContext(js, ctx);
const host = fakeEl("div");
const inst = win.BeeZillaOpenBoards.mount(host);
await new Promise((r) => setTimeout(r, 50));
const shown = textOf(host);
ok(/Changes sent to you/.test(shown) && /ann sent changes to Garden/.test(shown) && /See what changes/.test(shown), "section 1 shows the waiting change");
ok(!/zed/.test(shown), "an already answered change is not listed");
ok(!/Opportunities for you/.test(shown), "no opportunities section in Open");
ok(
  /Boards you built on/.test(shown) && /From bob's Bees/.test(shown) && /Waiting for them/.test(shown) && /Nothing new yet\./.test(shown),
  "section 3 shows the built board and why it cannot send",
);
ok(/Bees/.test(shown) && !/Mine/.test(shown), "section 4 lists others' boards, not mine");
// No walls of text (owner, 2026-12-02): what a section is for, and whether yours are shared, is the
// heading's tooltip; the only short lines left are a card's own (why it can't send yet).
const h4 = walk(host).find((n) => n.tag === "h2" && n.textContent === "Boards people share");
ok(!!h4 && /Yours are shared too \(2 boards\)/.test(h4.title || ""), "whether yours are shared is the heading's tooltip");
ok(!/You're in Open|Switch to Open|Nobody is sharing|BeeZilla looks here|BeeZilla looked through/.test(shown), "no explanation paragraphs above the boards");
ok(
  shown.indexOf("Changes sent to you") < shown.indexOf("Boards you built on") &&
    shown.indexOf("Boards you built on") < shown.indexOf("Boards people share"),
  "sections are in order",
);
ok(
  calls.includes("GET /api/buzzy/open-boards/changes") && calls.includes("GET /api/buzzy/open-boards") &&
    calls.includes("GET /api/buzzy/open-boards/builds") && !calls.some((c) => c.includes("opportunities")),
  "Open mode asks changes, boards, builds and my business, not opportunities",
);
ok(!/From your business/.test(shown) && calls.includes("GET /api/buzzy/open-boards/business"), "no business heading when nobody shares there");

// BZ009: the server refuses an oversized copy. Keep its explanation visible,
// allow a retry, and never announce success or open a nonexistent conversation.
const buildPath = "POST /api/buzzy/open-boards/bob/x/build";
const limitError = "This board has more files than can be copied at once. No copy was made.";
routes[buildPath] = { ok: false, code: "build_file_limit", error: limitError };
statuses[buildPath] = 413;
const opened = [];
win.bzOpenSession = (b) => opened.push(b);
const buildButton = walk(host).find((n) => n.tag === "button" && n.textContent === "Build on it");
buildButton.listeners.click[0]();
await new Promise((r) => setTimeout(r, 50));
ok(textOf(host).includes(limitError), "BZ009: oversized build displays the server's explanation");
ok(buildButton.disabled === false, "BZ009: failed build re-enables the button for retry");
ok(opened.length === 0 && !win.location.href && !/It is now in your own conversations/.test(textOf(host)), "BZ009: failed build does not open or announce a copy");
inst.destroy();
ok(host.children.length === 0, "destroy removes the screen piece");

// An empty section is not shown at all: nobody else shares, nothing matches, nothing sent.
routes["GET /api/buzzy/open-boards/changes"] = { ok: true, incoming: [], outgoing: [], waiting: 0 };
routes["GET /api/buzzy/open-boards"] = { ok: true, mode: "advocate", sharing: false, myShared: 0, boards: [] };
routes["GET /api/buzzy/open-boards/builds"] = { ok: true, builds: [] };
routes["GET /api/buzzy/open-boards/opportunities"] = { ok: true, mode: "advocate", active: true, opportunities: [], message: "Once you have a board or a conversation, BeeZilla looks here for shared work that could help with it." };
win.bzPrivacy = () => "advocate";
const host2 = fakeEl("div");
const inst2 = win.BeeZillaOpenBoards.mount(host2);
await new Promise((r) => setTimeout(r, 50));
ok(!walk(host2).some((n) => n.tag === "h2" || n.tag === "p") && textOf(host2).replace(/[ |]/g, "") === "", "nothing to show: no headings and no sentences above the wall");
inst2.destroy();

// What people in my business share with it comes under a heading of its own, by name (decided 2026-12-23).
routes["GET /api/buzzy/open-boards/business"] = { ok: true, boards: [{ handle: "h", board: "z", title: "Price list", owner: "Ana Maker", cards: 2, titles: [], mine: false }] };
const hostB = fakeEl("div");
const instB = win.BeeZillaOpenBoards.mount(hostB);
await new Promise((r) => setTimeout(r, 50));
ok(/From your business/.test(textOf(hostB)) && /Shared by Ana Maker/.test(textOf(hostB)) && /Price list/.test(textOf(hostB)), "a board shared with my business shows, with whose it is");
instB.destroy();
delete routes["GET /api/buzzy/open-boards/business"];

// Advocate with two shared boards that match, one of them also in the list of all shared boards.
const PIC = "/api/buzzy/open-boards/oh_1/s_1/files/7";
const drone = { handle: "oh_1", board: "s_1", title: "Kyber 1 drone technical design", owner: "Hilarious", cards: 3, files: 1, titles: ["Kyber 1 drone", "kyber-1-drone.png"], picture: PIC, mine: false };
const words = { handle: "oh_2", board: "s_2", title: "Club evening", owner: "Bo", cards: 1, files: 0, titles: ["Bring the spare motors", "notes.pdf"], mine: false };
routes["GET /api/buzzy/open-boards/opportunities"] = { ok: true, mode: "advocate", active: true, opportunities: [{ ...drone, words: ["drone"], why: "You both work on drone and design." }] };
const many = Array.from({ length: 9 }, (_, i) => ({ ...words, board: "m_" + i, title: "Board " + i }));
routes["GET /api/buzzy/open-boards"] = { ok: true, mode: "advocate", sharing: false, myShared: 0, boards: [drone, words, ...many] };
routes["GET /api/buzzy/open-boards/oh_1/s_1"] = {
  ok: true,
  board: {
    handle: "oh_1", board: "s_1", title: drone.title, owner: "Hilarious", links: [],
    cards: [
      { id: "chat", kind: "chat", title: "Chat", body: "" },
      { id: "ask", kind: "ask", title: "Chat", body: "" },
      { id: "how", kind: "trace", title: "How it works", body: "" },
      { id: "a", kind: "skill", title: "Skill: looked at a picture", body: "BeeZilla read the picture." },
      { id: "ok", kind: "approval", title: "Approval", body: "" },
      { id: "b", kind: "note", title: "Kyber 1 drone", body: "Four rotors" },
      { id: "c", kind: "photo", title: "kyber-1-drone.png", type: "image/png", file: 7, fileUrl: PIC },
    ],
  },
};
const host3 = fakeEl("div");
const inst3 = win.BeeZillaOpenBoards.mount(host3);
await new Promise((r) => setTimeout(r, 50));
const adv = textOf(host3);
const has = (n, c) => n.classList.contains(c);
ok(/Opportunities for you/.test(adv) && /Other people share these with everyone\. This is not a team, and yours stay private\./.test(adv), "says whose boards these are, that this is no team, and that yours stay private");
ok((adv.match(/This is not a team/g) || []).length === 1, "and says it once");
ok(/Shared by Hilarious/.test(adv) && !/\| by Hilarious/.test(adv), "a card says who shared it");
ok((adv.match(/Kyber 1 drone technical design/g) || []).length === 1, "a board already offered is not listed a second time");
ok(/More boards people share/.test(adv) && /Show all 10/.test(adv) && !/Board 8/.test(adv), "the other shared boards come after, the first eight of them");
const cards3 = walk(host3).filter((n) => has(n, "obd-card--pic"));
const covers = cards3.map((c) => c.children[0]);
ok(cards3.length === 9 && cards3.every((c) => has(c, "bz-cut-box")) && covers.every((c) => has(c, "obd-pic") && has(c, "bz-cut")), "every shared board opens with its picture, and both have cut corners");
const img = walk(covers[0]).find((n) => n.tag === "img");
ok(img && img.src === PIC && /^Picture from /.test(img.alt), "a board with a picture shows that picture");
ok(!walk(covers[1]).some((n) => n.tag === "img") && /Bring the spare motors/.test(textOf(covers[1])) && !/notes\.pdf/.test(textOf(covers[1])), "a board without one shows what it says, not its file names");
const press = (n) => (n.listeners.click || []).forEach((f) => f({ preventDefault() {}, stopPropagation() {} }));
press(walk(cards3[0]).find((n) => n.tag === "button" && n.textContent === "Look"));
await new Promise((r) => setTimeout(r, 50));
const dlg = walk(body).find((n) => n.attrs.role === "dialog");
ok(!!dlg, "Look opens a window");
const buttons = dlg ? walk(dlg).filter((n) => n.tag === "button") : [];
ok(buttons.length === 2 && buttons[0].textContent === "Build on it" && buttons[1].attrs["aria-label"] === "Close", "Build on it comes first (top left), then the X (top right), and there is no other button: " + buttons.map((b) => b.textContent || b.attrs["aria-label"]).join(", "));
const look = dlg ? textOf(dlg) : "";
ok(!/Skill|looked at a picture|Approval/.test(look), "the steps BeeZilla took are not in it");
ok(!/\bChat\b|How it works/.test(look), "nor the empty chat cards every board has");
ok(!/kyber-1-drone\.png/.test(look), "nor file names");
const seq = dlg ? walk(dlg) : [];
ok(seq.findIndex((n) => n.tag === "img" && n.src === PIC) > 0 && seq.findIndex((n) => n.tag === "img") < seq.findIndex((n) => n.textContent === "Kyber 1 drone"), "the picture comes before the words");
const gone = seq.find((n) => n.tag === "img");
if (gone) (gone.listeners.error || []).forEach((f) => f());
ok(!walk(dlg).some((n) => n.tag === "img") && /This picture can't be shown any more\./.test(textOf(dlg)), "a picture its owner stopped sharing leaves words, not a broken picture");
press(buttons[1]);
// A board that is all steps (an orchestration) shows them: they are the work there. Its chat card stays out.
routes["GET /api/buzzy/open-boards/oh_2/s_2"] = {
  ok: true,
  board: {
    handle: "oh_2", board: "s_2", title: words.title, owner: "Bo", links: [],
    cards: [{ id: "chat", kind: "chat", title: "Chat", body: "" }, { id: "s", kind: "start", title: "Start", body: "" }, { id: "t", kind: "tool", title: "Search the web", body: "For new motors" }],
  },
};
press(walk(cards3[1]).find((n) => n.tag === "button" && n.textContent === "Look"));
await new Promise((r) => setTimeout(r, 50));
const flow = walk(body).filter((n) => n.attrs.role === "dialog").map(textOf).join(" ");
ok(/Search the web/.test(flow) && !/\bChat\b/.test(flow), "a board that is all steps shows its steps");
inst3.destroy();

console.log(fails ? `${fails} of ${checks} checks failed` : `open-boards-ui: ${checks} checks passed`);
process.exit(fails ? 1 : 0);
