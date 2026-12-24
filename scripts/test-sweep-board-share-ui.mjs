// The Share button on the Idea Board (public/buzzy/board-share.js), without a browser: a small
// stand-in for the page runs the real script against made-up answers.
//   - three ways, each with how it stands now and one sentence (owner, 2026-12-23: "share with my
//     business, share with the world, share via link, those should all be open");
//   - sharing asks first, with the server's own words; stopping does not;
//   - the privacy mode is off the board and one main setting (voice-stage.js, talk.html);
//   - nothing closes on a press outside; the X and Esc do.
// usage: node scripts/test-sweep-board-share-ui.mjs   (the real screen: scripts/probe-board-share.mjs)
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL("../public/buzzy/" + p, import.meta.url), "utf8");
const js = read("board-share.js");
let failed = 0;
const check = (name, ok, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.log("FAIL " + name + (more ? " — " + more : "")); }
};

function el(tag) {
  const n = {
    tag, children: [], parentNode: null, className: "", text: "", attrs: {}, on: {}, disabled: false, hidden: false,
    get textContent() { return n.text + n.children.map((c) => c.textContent).join(""); },
    set textContent(v) { n.children = []; n.text = String(v); },
    set innerHTML(v) { n.markup = v; },
    get firstChild() { return n.children[0] || null; },
    appendChild(c) { c.parentNode = n; n.children.push(c); return c; },
    removeChild(c) { n.children = n.children.filter((x) => x !== c); c.parentNode = null; return c; },
    setAttribute(k, v) { n.attrs[k] = String(v); },
    addEventListener(t, f) { (n.on[t] ||= []).push(f); },
    contains(o) { return o === n || n.children.some((c) => c.contains(o)); },
    querySelectorAll(q) { return all(n).slice(1).filter((x) => x.tag === "button" || (x.tag === "a" && q.includes("a[href]"))).filter((x) => !(q.includes(":not([disabled])") && x.disabled)); },
    focus() { doc.activeElement = n; },
  };
  return n;
}
const all = (n, out = []) => { out.push(n); n.children.forEach((c) => all(c, out)); return out; };
const body = el("body");
const keys = [];
const doc = {
  body, activeElement: null, createElement: el, contains: (n) => body.contains(n),
  addEventListener: (t, f) => { if (t === "keydown") keys.push(f); }, removeEventListener: (t, f) => { const i = keys.indexOf(f); if (i >= 0) keys.splice(i, 1); },
};
const sent = [];
let answer;
const win = { addEventListener() {}, removeEventListener() {}, BeeZillaPageShare: { open: (k) => sent.push("page-share " + k) } };
vm.runInNewContext(js, {
  window: win, document: doc, console, Promise, JSON, String, Number, Array, Date, isNaN, encodeURIComponent,
  fetch: async (url, init) => {
    sent.push(`${init.method} ${url}${init.body ? " " + init.body : ""}`);
    const [status, data] = answer(init.method, init.body && JSON.parse(init.body));
    return { ok: status < 400, status, json: async () => data };
  },
});
const wait = () => new Promise((r) => setTimeout(r, 5));
const press = async (label) => {
  const b = all(body).find((n) => n.tag === "button" && (n.attrs["aria-label"] === label || n.textContent === label) && !n.disabled);
  if (!b) throw new Error("no button " + label + " in: " + body.textContent);
  b.on.click[0]();
  await wait();
};
const has = (label) => all(body).some((n) => n.tag === "button" && (n.attrs["aria-label"] === label || n.textContent === label));
const esc = async () => { keys.slice().forEach((f) => f({ key: "Escape", preventDefault() {}, stopPropagation() {} })); await wait(); };
const row = (id) => all(body).find((n) => n.attrs["data-way"] === id)?.textContent ?? "";

const off = (says, can = true, ask = "") => ({ on: false, since: "", can, says, ask });
const state = { ok: true, mode: "advocate", cards: 2, team: 4, world: off("Everyone can look.", true, "Everyone will see 2 cards."), business: off("Your people can look.", true, "4 people will see it."), link: off("Anyone with the link.") };
answer = (method, b) => {
  if (method === "GET") return [200, state];
  for (const w of ["world", "business"]) if (b[w] !== undefined) state[w] = { ...state[w], on: b[w], since: b[w] ? "2026-12-23T10:00:00Z" : "" };
  return [200, state];
};

const holder = el("span");
body.appendChild(holder);
const btn = win.BeeZillaBoardShare.button(() => "sess_1");
holder.appendChild(btn);
check("the board gets a button that says Share", btn.textContent === "Share" && /wb-btn/.test(btn.className));
btn.on.click[0]();
await wait();
check("it opens for the board it stands on", sent[0] === "GET /api/buzzy/board-sharing/sess_1", sent[0]);
check("three ways, all off, one sentence each", ["business", "world", "link"].every((w) => /Off/.test(row(w))) && /Your people can look/.test(row("business")), body.textContent);
check("in the owner's words", /With my business/.test(body.textContent) && /With the world/.test(body.textContent) && /By link/.test(body.textContent));
check("it says the main setting and links to it", /Your main setting is Advocate/.test(body.textContent) && all(body).some((n) => n.tag === "a" && n.href === "/buzzy/privacy"));

sent.length = 0;
await press("Share: with the world");
check("sharing asks first and sends nothing", sent.length === 0 && /Everyone will see 2 cards/.test(body.textContent), sent.join());
await esc();
check("Esc is Not now: back to the list, still off", win.BeeZillaBoardShare.isOpen() && /Off/.test(row("world")) && sent.length === 0);
await press("Share: with my business");
await press("Yes, share it");
check("yes sends exactly that, with the yes", sent.join() === 'PUT /api/buzzy/board-sharing/sess_1 {"business":true,"confirm":true}', sent.join());
check("then it says since when, and how many people", /On since/.test(row("business")) && /4 people/.test(row("business")), row("business"));
sent.length = 0;
await press("Stop sharing: with my business");
check("stopping needs no question", sent.join() === 'PUT /api/buzzy/board-sharing/sess_1 {"business":false}' && /Off/.test(row("business")), sent.join());

// A no from the server is said, and the window shows what is true.
const good = answer;
answer = (method, b) => (method === "PUT" ? [409, { ok: false, code: "cant_share", error: "Lockdown is on." }] : good(method, b));
await press("Share: with the world");
await press("Yes, share it");
check("a refusal is said in the server's words", /Not shared\. Lockdown is on\./.test(body.textContent) && /Off/.test(row("world")), body.textContent);
state.world = { ...off("Lockdown is on.", false) };
answer = good;
win.BeeZillaBoardShare.close();
win.BeeZillaBoardShare.open("sess_1");
await wait();
check("what can't be shared has no button, only why", !has("Share: with the world") && /Lockdown is on/.test(row("world")));
state.world = { on: true, all: true, since: "", can: false, says: "Open is on.", ask: "" };
win.BeeZillaBoardShare.close(); win.BeeZillaBoardShare.open("sess_1"); await wait();
check("in Open the world is on for all boards, with no button here", /On for all your boards/.test(row("world")) && !has("Stop sharing: with the world"));

const back = all(body).find((n) => /bsh-back/.test(n.className));
back.on.mousedown[0]({ target: back, preventDefault() {} });
check("a press outside leaves it open", win.BeeZillaBoardShare.isOpen());
check("no click on the dimmed page is listened to", !back.on.click);
await esc();
check("Esc closes it, and takes its key listener along", !win.BeeZillaBoardShare.isOpen() && keys.length === 0 && !body.children.includes(back));
win.BeeZillaBoardShare.open("sess_1"); await wait();
sent.length = 0;
await press("Make a link: by link");
check("By link is the window that was already there", sent.join() === "page-share copy" && !win.BeeZillaBoardShare.isOpen(), sent.join());
answer = () => [500, null];
win.BeeZillaBoardShare.open("sess_1"); await wait();
check("when it can't be reached it says so, with Try again", /could not be reached/.test(body.textContent) && has("Try again"));
await press("Close");

// The page around it.
const talk = read("talk.html"), stage = read("voice-stage.js"), one = read("oneboard.css"), css = read("board-share.css");
check("Talk loads it before the board's own script", talk.indexOf("/buzzy/board-share.js") > 0 && talk.indexOf("/buzzy/board-share.js") < talk.indexOf("/buzzy/voice-stage.js") && talk.includes("/buzzy/board-share.css"));
check("the privacy control is not moved onto the board any more", !/insertBefore\(extras, tools/.test(stage) && /#obBoard \.wb-dock \.talk-extras \{ display: none; \}/.test(one));
check("it is still in the Talk bar, with a way to Privacy and approvals", /class="talk-extras">[\s\S]*id="privacyBtn"[\s\S]*class="pp-more" href="\/buzzy\/privacy"/.test(talk));
check("the paper clip goes back into the bar when the board folds", /extras\.insertBefore\(clip, extras\.firstChild\)/.test(stage));
check("text is 16px or more, buttons 44px", !/font-size: 0?\.\d/.test(css) && /\.bsh-btn \{[^}]*min-height: 44px/.test(css) && /\.bsh-x \{[^}]*width: 44px; height: 44px/.test(css));
check("nothing from the server goes in as markup", (js.match(/innerHTML = /g) || []).length === 2 && /s\.innerHTML = svg/.test(js) && /b\.innerHTML = SHARE/.test(js));

console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
