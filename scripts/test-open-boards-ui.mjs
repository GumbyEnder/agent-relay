// The Open boards screen piece (public/buzzy/open-boards.js) — a source check, no browser.
//   - nothing a person wrote goes in as markup (no innerHTML at all in the file),
//   - every endpoint of the contract (src/lib/buzzy/openBoards.ts) is called,
//   - nothing closes on a click outside; Esc and an X do,
//   - web links carry rel noopener noreferrer nofollow ugc,
//   - browse.js mounts it in the Inspiration tab and destroys it when the tab is left,
//   - against a tiny fake page, with the page it belongs to (inspiration.js), it puts every board in
//     the right one of the three panels: From your team, From your history, From the greater community
//     (owner, 2026-12-23: "rather than opportunities for you, it should say from your team, from your
//     history, from the greater community"). A panel shows two full rows, or one when two can't be
//     filled, and the filter works in all three at once,
//   - a shared board shows its picture and whose it is, and is there once; Look has Build on it top
//     left and the X top right, the work first, and no steps (owner, 2026-12-23).
// usage: node scripts/test-open-boards-ui.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const js = read("public/buzzy/open-boards.js");
const css = read("public/buzzy/open-boards.css");
const page = read("public/buzzy/inspiration.js");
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
  [/api\("GET", BASE \+ "\?before=" \+ enc\(next\)\)/, "GET /open-boards?before= (the community goes on without end)"],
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
ok(/"data-bz-icon", "close"\);\s*x\.setAttribute\("aria-label", "Close"\)/.test(js), "X button has its icon and an accessible name");
ok(/opener\.focus/.test(js), "focus returns to the opener");

// 4. External links.
ok(/LINK_REL = "noopener noreferrer nofollow ugc"/.test(js) && /\.rel = LINK_REL/.test(js), "web links carry rel noopener noreferrer nofollow ugc");
ok(/\^https\?:\\\/\\\//.test(js), "only http(s) addresses become links");

// 5. Colours: the three mode colours are not used, and a button's look is buttons.css's alone.
ok(!/#(0f0|00ff00|2ecc71|22c55e|ff0000|e53935|ef4444|ffc107|ffeb3b)\b/i.test(css), "css writes no mode colour (green, yellow, red) of its own");
ok(!/\.obd-(btn|x)[^{},]*\{[^}]*(background|color|height|padding|font|border|clip-path)\s*:/.test(css) && !/#(8ec2ff|0b5cad)\b/i.test(css), "buttons look as buttons.css says, never a blue of their own");
ok(/\.obd-h \{[^}]*font-size: 1\.25rem/.test(css), "headings 20px");
ok(/:root\[data-theme="light"\]/.test(css), "light theme");

// 6. browse.js mounts and destroys it in the Inspiration tab.
ok(/mountedBoards = window\.BeeZillaOpenBoards\.mount\(pane\.querySelector\("\.bz-open-boards"\), page\.panels\)/.test(browse), "browse.js mounts BeeZillaOpenBoards with the page's panels");
ok(/pane\.innerHTML = '<div class="bz-insp-kinds"[\s\S]{0,700}'<\/div><div class="bz-open-boards"><\/div><div class="bz-insp-wall"><\/div>'/.test(browse),
  "the filters come first, then what waits for an answer, then the panels");
ok(/mountedBoards\.destroy\(\)/.test(browse), "browse.js destroys it when the tab is left");

// 7. Run it against a tiny fake page.
function fakeEl(tag) {
  const n = {
    tag, nodeType: 1, children: [], parentNode: null, className: "", textContent: "", attrs: {}, listeners: {}, style: {}, disabled: false, hidden: false,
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
    closest() { return null; },
    scrollIntoView() {},
  };
  // As on a real page: new words take the place of everything inside.
  let words = "";
  Object.defineProperty(n, "textContent", { get: () => words, set: (v) => { words = String(v); n.children.forEach((c) => { c.parentNode = null; }); n.children = []; } });
  return n;
}
// Everything in it that shows: what is hidden, and all it holds, is not there.
const walk = (n, out = []) => { if (n.hidden) return out; out.push(n); n.children.forEach((c) => walk(c, out)); return out; };
const textOf = (n) => walk(n).map((x) => x.textContent).join(" | ");
const wait = () => new Promise((r) => setTimeout(r, 50));
const press = (n) => (n.listeners.click || []).forEach((f) => f({ target: n, preventDefault() {}, stopPropagation() {} }));
const buttonOf = (n, name) => walk(n).find((x) => x.tag === "button" && x.textContent === name);

const body = fakeEl("body");
const calls = [];
const statuses = {};
const json = (data, status = 200) => Promise.resolve({ ok: status < 400, status, text: () => Promise.resolve(JSON.stringify(data)) });
const mineOnly = { ok: true, items: [], files: 0 };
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
    ok: true, mode: "open", sharing: true, myShared: 2, inTeam: true, next: null,
    team: [{ handle: "tia", board: "t", title: "Team hive", owner: "Tia", cards: 2, titles: ["Plan"], kinds: ["document"] }],
    boards: [
      { handle: "bob", board: "x", title: "Bees", owner: "bob", cards: 3, titles: ["a", "b"], kinds: ["photo"], mine: false },
      { handle: "me", board: "y", title: "Mine", owner: "me", cards: 1, titles: [], mine: true },
    ],
  },
  "GET /api/buzzy/open-boards/builds": {
    ok: true,
    builds: [{ id: "k1", board: "nb", title: "Built on: Bees", sourceTitle: "Bees", owner: "bob", canSend: false, why: "Nothing new yet.", kinds: ["photo"], lastSent: { status: "waiting" } }],
  },
  "GET /api/buzzy/assets?order=newest&limit=200": mineOnly,
  "GET /api/buzzy/documents?owner=self": { documents: [] },
  "GET /api/buzzy/video-books": { books: [] },
  "GET /api/buzzy/team/account": { accounts: [] },
};
const win = {
  bzPrivacy: () => "open", addEventListener() {}, removeEventListener() {}, location: { origin: "" }, scrollTo() {},
  getComputedStyle: () => ({ gridTemplateColumns: "200px 200px 200px 200px" }),   // four cards side by side
  fetch: (...a) => ctx.fetch(...a),
};
// The end of a panel coming into sight, when the test says so: scrolled().
const eyes = [];
win.IntersectionObserver = class {
  constructor(seen) { this.seen = seen; this.on = false; eyes.push(this); }
  observe() { this.on = true; }
  unobserve() { this.on = false; }
  disconnect() { this.on = false; }
};
const scrolled = () => { eyes.filter((e) => e.on).forEach((e) => e.seen([{ isIntersecting: true }])); return wait(); };
win.window = win;
const ctx = {
  window: win,
  document: { createElement: fakeEl, createElementNS: (_, tag) => fakeEl(tag), body, documentElement: fakeEl("html"), activeElement: null, addEventListener() {}, removeEventListener() {} },
  fetch: (url, init) => {
    const k = (init.method || "GET") + " " + url;
    calls.push(k);
    return routes[k] ? json(routes[k], statuses[k] ?? 200) : json({ ok: false, error: "nope" }, 404);
  },
  encodeURIComponent, JSON, Promise, Array, String, Number, Date, console,
};
vm.createContext(ctx);
vm.runInContext(page, ctx);
vm.runInContext(js, ctx);
ok(!!win.BeeZillaInspiration && !!win.BeeZillaOpenBoards, "both scripts run");
// The Inspiration tab, as browse.js puts it together.
async function open() {
  const host = fakeEl("div"), top = fakeEl("div"), wall = fakeEl("div");
  host.appendChild(top);
  host.appendChild(wall);
  const insp = win.BeeZillaInspiration.mount(wall, {});
  const inst = win.BeeZillaOpenBoards.mount(top, insp.panels);
  await wait();
  const panel = (id) => walk(wall).find((n) => n.attrs["data-panel"] === id);
  return { host, top, panel, insp, text: (id) => textOf(panel(id)), cards: (id) => walk(panel(id)).filter((n) => n.classList.contains("insp-card")), destroy() { inst.destroy(); insp.destroy(); } };
}
const tab = await open();
const host = tab.host;
const shown = textOf(host);
ok(/Changes sent to you/.test(textOf(tab.top)) && /ann sent changes to Garden/.test(shown) && /See what changes/.test(shown), "what waits for an answer is above the panels");
ok(!/zed/.test(shown), "an already answered change is not listed");
const names = walk(host).filter((n) => n.tag === "h2").map((n) => n.textContent);
ok(names.join(" | ") === "Changes sent to you | From your team | From your history | From the greater community", "the panels are the owner's three, in the owner's order: " + names.join(" | "));
ok(!/Opportunities|Boards people share|Boards you built on/.test(shown), "none of the old section names is left");
ok(/Team hive/.test(tab.text("team")) && !/Bees|Mine/.test(tab.text("team")), "From your team has what your team shares, nobody else's");
ok(/Built on bob's board/.test(tab.text("history")) && /Sent back\. Waiting for an answer\./.test(tab.text("history")) && !/Built on: /.test(shown),
  "From your history has the board you built on, whose it was and what came of it");
ok(!buttonOf(tab.panel("history"), "Send back"), "a copy that can't be sent has no Send back");
ok(/Bees/.test(tab.text("community")) && !/Team hive/.test(tab.text("community")) && !/\| Mine/.test(shown), "From the greater community has other people's boards, not your team's and not yours");
// No walls of text (owner, 2026-12-02): one short line under the community's name says whether yours are shared.
ok(/People share these with everyone\. Yours are shared too\./.test(tab.text("community")) && (shown.match(/People share these/g) || []).length === 1, "it says once that yours are shared too");
ok(!/You're in Open|Switch to Open|Nobody is sharing|BeeZilla looks here|BeeZilla looked through/.test(shown), "no explanation paragraphs above the boards");
ok(
  calls.includes("GET /api/buzzy/open-boards/changes") && calls.includes("GET /api/buzzy/open-boards") &&
    calls.includes("GET /api/buzzy/open-boards/builds") && !calls.some((c) => c.includes("opportunities")),
  "Open mode asks changes, boards and builds, not opportunities",
);
ok(!calls.some((c) => /\/business$/.test(c)), "what my business shares comes with the list, so nothing more is asked for it");

// BZ009: the server refuses an oversized copy. Keep its explanation visible,
// allow a retry, and never announce success or open a nonexistent conversation.
const buildPath = "POST /api/buzzy/open-boards/bob/x/build";
const limitError = "This board has more files than can be copied at once. No copy was made.";
routes[buildPath] = { ok: false, code: "build_file_limit", error: limitError };
statuses[buildPath] = 413;
const opened = [];
win.bzOpenSession = (b) => opened.push(b);
const buildButton = buttonOf(tab.panel("community"), "Build on it");
press(buildButton);
await wait();
ok(textOf(host).includes(limitError), "BZ009: oversized build displays the server's explanation");
ok(buildButton.disabled === false, "BZ009: failed build re-enables the button for retry");
ok(opened.length === 0 && !win.location.href && !/It is now in your own conversations/.test(textOf(host)), "BZ009: failed build does not open or announce a copy");
tab.destroy();
ok(walk(host).length === 3, "destroy removes both screen pieces");

// Lockdown: nothing of anyone else's, only what was already sent to you.
win.bzPrivacy = () => "lockdown";
calls.length = 0;
const locked = fakeEl("div");
const lockedInst = win.BeeZillaOpenBoards.mount(locked);
await wait();
ok(calls.join() === "GET /api/buzzy/open-boards/changes" && /ann sent changes to Garden/.test(textOf(locked)), "Lockdown asks for the changes sent to you and nothing more");
lockedInst.destroy();

// Nothing anywhere: a person in no team is told so (they took other people's boards for a team's), and each
// panel says in a few words that it is empty. Their own shows a few ideas to start from.
routes["GET /api/buzzy/open-boards/changes"] = { ok: true, incoming: [], outgoing: [], waiting: 0 };
routes["GET /api/buzzy/open-boards"] = { ok: true, mode: "advocate", sharing: false, myShared: 0, inTeam: false, team: [], boards: [], next: null };
routes["GET /api/buzzy/open-boards/builds"] = { ok: true, builds: [] };
routes["GET /api/buzzy/open-boards/opportunities"] = { ok: true, mode: "advocate", active: true, opportunities: [], message: "Once you have a board or a conversation, BeeZilla looks here for shared work that could help with it." };
win.bzPrivacy = () => "advocate";
const empty = await open();
ok(textOf(empty.top).replace(/[ |]/g, "") === "", "nothing waits for an answer: nothing above the panels");
ok(/You're not in a company with anyone yet\./.test(empty.text("team")) && !empty.cards("team").length, "From your team says you are not in a company with anyone");
ok(empty.cards("history").length > 0 && empty.cards("history").every((c) => c.attrs["data-kind"] === "idea"), "From your history starts you off with ideas");
ok(/Nothing[^|]* yet\./.test(empty.text("community")) && !/looks here/.test(empty.text("community")) && !/People share these/.test(empty.text("community")), "an empty community says so in a few words");
empty.destroy();

// What people share with the business I am in stands under From your team, by name (decided 2026-12-23).
const noBoards = routes["GET /api/buzzy/open-boards"];
routes["GET /api/buzzy/open-boards"] = { ...noBoards, inTeam: true, team: [{ handle: "h", board: "z", title: "Price list", owner: "Ana Maker", cards: 2, titles: [], kinds: [], mine: false }] };
const biz = await open();
ok(/Ana Maker \| Shared by/.test(biz.text("team")) && /Price list/.test(biz.text("team")) && !/Price list/.test(biz.text("community")), "a board shared with my business shows, with whose it is");
biz.destroy();
routes["GET /api/buzzy/open-boards"] = noBoards;

// Advocate with two shared boards that match, one of them also in the list of all shared boards.
const PIC = "/api/buzzy/open-boards/oh_1/s_1/files/7";
const drone = { handle: "oh_1", board: "s_1", title: "Falcon 1 drone technical design", owner: "Harper", cards: 3, files: 1, titles: ["Falcon 1 drone", "falcon-1-drone.png"], picture: PIC, kinds: ["photo"], mine: false };
const words = { handle: "oh_2", board: "s_2", title: "Club evening", owner: "Bo", cards: 1, files: 0, titles: ["Bring the spare motors", "notes.pdf"], kinds: ["document"], mine: false };
routes["GET /api/buzzy/open-boards/opportunities"] = { ok: true, mode: "advocate", active: true, opportunities: [{ ...drone, words: ["drone"], why: "You both work on drone and design." }] };
const many = Array.from({ length: 9 }, (_, i) => ({ ...words, board: "m_" + i, title: "Board " + i }));
routes["GET /api/buzzy/open-boards"] = { ok: true, mode: "advocate", sharing: false, myShared: 0, inTeam: false, team: [], next: "p2", boards: [drone, words, ...many] };
routes["GET /api/buzzy/open-boards?before=p2"] = { ok: true, mode: "advocate", boards: [words, { ...drone, board: "s_9", title: "Older drone" }], next: null };
routes["GET /api/buzzy/open-boards/oh_1/s_1"] = {
  ok: true,
  board: {
    handle: "oh_1", board: "s_1", title: drone.title, owner: "Harper", links: [],
    cards: [
      { id: "chat", kind: "chat", title: "Chat", body: "" },
      { id: "ask", kind: "ask", title: "Chat", body: "" },
      { id: "how", kind: "trace", title: "How it works", body: "" },
      { id: "a", kind: "skill", title: "Skill: looked at a picture", body: "BeeZilla read the picture." },
      { id: "ok", kind: "approval", title: "Approval", body: "" },
      { id: "b", kind: "note", title: "Falcon 1 drone", body: "Four rotors" },
      { id: "c", kind: "photo", title: "falcon-1-drone.png", type: "image/png", file: 7, fileUrl: PIC },
    ],
  },
};
const adv = await open();
const community = adv.text("community");
const has = (n, c) => n.classList.contains(c);
ok(/People share these with everyone\. Yours stay private\./.test(community) && (textOf(adv.host).match(/Yours stay private/g) || []).length === 1, "says that these are shared with everyone and that yours stay private, once");
const cards = adv.cards("community");
ok(cards.length % 4 === 0 && cards.length >= 8, "more is to come: the community ends on a full row, not on a gap (" + cards.length + " cards, 4 in a row)");
ok(/Falcon 1 drone/.test(textOf(cards[0])) && /You both work on drone and design\./.test(textOf(cards[0])), "the board that matches your work comes first and says why");
ok((community.match(/Falcon 1 drone technical design/g) || []).length === 1, "a board that matches is not listed a second time");
ok(/Shared by \| Harper|Harper[\s\S]*Shared by/.test(textOf(cards[0])), "a card says who shared it");
ok(cards.every((c) => has(c, "bz-cut-box") && has(c.children[0], "insp-face")), "every card opens with what it looks like, in a box with cut corners");
const img = walk(cards[0].children[0]).find((n) => n.tag === "img");
ok(img && img.src === PIC && /^Picture from /.test(img.alt), "a board with a picture shows that picture");
const second = cards[1].children[0];
ok(!walk(second).some((n) => n.tag === "img") && /Bring the spare motors/.test(textOf(second)) && !/notes\.pdf/.test(textOf(second)), "a board without one shows what it says, not its file names");
// The filter works in every panel at once, and a panel that can't fill two rows shows one.
adv.insp.filter("photo");
await wait();
const photos = adv.cards("community");
ok(photos.length > 0 && photos.length <= 4 && photos.every((c) => /drone/i.test(textOf(c))), "Pictures: only boards with a picture, in one row");
ok(!calls.includes("GET /api/buzzy/open-boards?before=p2"), "older boards are not read before you scroll to them");
await scrolled();
ok(calls.includes("GET /api/buzzy/open-boards?before=p2") && /Older drone/.test(adv.text("community")), "scrolling on reads the next page, and shows what fits the filter");
ok(adv.cards("history").length === 1 && /logo/.test(adv.text("history")), "your own panel is filtered too");
adv.insp.filter("audio");
await wait();
ok(!adv.cards("community").length && /No music here yet\./.test(adv.text("community")), "a kind nobody shares is said in a few words");
adv.insp.filter(null);
await wait();
ok(/Club evening/.test(adv.text("community")) && (adv.text("community").match(/Club evening/g) || []).length === 1, "All again, and a board that came on two pages is there once");
press(buttonOf(adv.cards("community")[0], "Look"));
await wait();
const dlg = walk(body).find((n) => n.attrs.role === "dialog");
ok(!!dlg, "Look opens a window");
const buttons = dlg ? walk(dlg).filter((n) => n.tag === "button") : [];
ok(buttons.length === 2 && buttons[0].textContent === "Build on it" && buttons[1].attrs["aria-label"] === "Close", "Build on it comes first (top left), then the X (top right), and there is no other button: " + buttons.map((b) => b.textContent || b.attrs["aria-label"]).join(", "));
const look = dlg ? textOf(dlg) : "";
ok(!/Skill|looked at a picture|Approval/.test(look), "the steps BeeZilla took are not in it");
ok(!/\bChat\b|How it works/.test(look), "nor the empty chat cards every board has");
ok(!/falcon-1-drone\.png/.test(look), "nor file names");
const seq = dlg ? walk(dlg) : [];
ok(seq.findIndex((n) => n.tag === "img" && n.src === PIC) > 0 && seq.findIndex((n) => n.tag === "img") < seq.findIndex((n) => n.textContent === "Falcon 1 drone"), "the picture comes before the words");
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
press(buttonOf(adv.cards("community").find((c) => /Club evening/.test(textOf(c))), "Look"));
await wait();
const flow = walk(body).filter((n) => n.attrs.role === "dialog").map(textOf).join(" ");
ok(/Search the web/.test(flow) && !/\bChat\b/.test(flow), "a board that is all steps shows its steps");
adv.destroy();

console.log(fails ? `${fails} of ${checks} checks failed` : `open-boards-ui: ${checks} checks passed`);
process.exit(fails ? 1 : 0);
