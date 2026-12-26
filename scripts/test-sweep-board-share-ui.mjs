// The Share button on the Idea Board (public/buzzy/board-share.js), without a browser: a small
// stand-in for the page runs the real script against made-up answers.
//   - by QR code or link, a line for each company, with everyone: each with how it stands now and one
//     sentence, and not only in Open (owner, 2026-12-25: "there is a QR code on each board where you can
//     share the individual board. And there is a company in which you can share what you know");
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
const win = { addEventListener() {}, removeEventListener() {}, BeeZillaPageShare: { open: (k) => sent.push("page-share " + k) },
  BZCompanies: { openPeople: (from, id) => sent.push("people " + id), openAdd: () => sent.push("add company") } };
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
const state = { ok: true, mode: "advocate", cards: 2, team: 4, world: off("Everyone can look.", true, "Everyone will see 2 cards."), business: off("Your team can look.", true, "4 people will see it."), link: off("Anyone with the link."),
  companies: [{ ...off("They can look.", true, "The people in Harbour Bread will see it."), id: "co_bread", name: "Harbour Bread", people: 3, waiting: 1 }, { ...off("Nobody is in it yet.", false), id: "co_choir", name: "Church choir", people: 0, waiting: 0 }] };
answer = (method, b) => {
  if (method === "GET") return [200, state];
  if (b.company) state.companies = state.companies.map((c) => (c.id === b.company ? { ...c, on: b.on, since: b.on ? "2026-12-25T10:00:00Z" : "" } : c));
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
const BREAD = "company:co_bread", CHOIR = "company:co_choir";
const names = () => all(body).filter((n) => /bsh-name/.test(n.className)).map((n) => n.textContent).join();
check("the QR code first, then each company by its name, the team, the world", names() === "By QR code or link,With Harbour Bread,With Church choir,With my team,With the world", names());
check("all off, one sentence each", ["link", BREAD, CHOIR, "business", "world"].every((w) => /Off/.test(row(w))) && /They can look/.test(row(BREAD)), body.textContent);
check("a company says how many are in it, and who hasn't come yet", /3 people, 1 not joined yet/.test(row(BREAD)) && !/\d (person|people)/.test(row(CHOIR)), row(BREAD));
check("it says the main setting and links to it", /Your main setting is Advocate/.test(body.textContent) && all(body).some((n) => n.tag === "a" && n.href === "/buzzy/privacy"));

sent.length = 0;
await press("Share: with the world");
check("sharing asks first and sends nothing", sent.length === 0 && /Everyone will see 2 cards/.test(body.textContent), sent.join());
await esc();
check("Esc is Not now: back to the list, still off", win.BeeZillaBoardShare.isOpen() && /Off/.test(row("world")) && sent.length === 0);
await press("Share: with Harbour Bread");
check("a company is asked about by its name", /Share with Harbour Bread\?/.test(body.textContent) && /The people in Harbour Bread will see it/.test(body.textContent) && sent.length === 0, body.textContent);
await press("Yes, share it");
check("yes shares it with that company, and with no other", sent.join() === 'PUT /api/buzzy/board-sharing/sess_1 {"company":"co_bread","on":true,"confirm":true}' && /On since/.test(row(BREAD)) && /Off/.test(row(CHOIR)), sent.join());
sent.length = 0;
await press("Stop sharing: with Harbour Bread");
check("and stopping it needs no question", sent.join() === 'PUT /api/buzzy/board-sharing/sess_1 {"company":"co_bread","on":false}' && /Off/.test(row(BREAD)), sent.join());
sent.length = 0;
await press("Share: with my team");
await press("Yes, share it");
check("yes sends exactly that, with the yes", sent.join() === 'PUT /api/buzzy/board-sharing/sess_1 {"business":true,"confirm":true}', sent.join());
check("then it says since when, and how many people", /On since/.test(row("business")) && /4 people/.test(row("business")), row("business"));
sent.length = 0;
await press("Stop sharing: with my team");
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
await press("QR code: by QR code or link");
check("QR code opens the window that was already there, on the code", sent.join() === "page-share qr" && !win.BeeZillaBoardShare.isOpen(), sent.join());
win.BeeZillaBoardShare.open("sess_1"); await wait();
sent.length = 0;
await press("Add people: with Church choir");
check("a company with nobody in it leads to adding them", sent.join() === "people co_choir" && !win.BeeZillaBoardShare.isOpen(), sent.join());
state.companies = []; state.team = 0;
win.BeeZillaBoardShare.open("sess_1"); await wait();
sent.length = 0;
check("without a company or a team: three ways, and one of them makes the first company", names() === "By QR code or link,With a company or group,With the world" && has("Add company: with a company or group"), names());
await press("Add company: with a company or group");
check("Add company opens the company's own window", sent.join() === "add company" && !win.BeeZillaBoardShare.isOpen(), sent.join());
state.mode = "lockdown";
win.BeeZillaBoardShare.open("sess_1"); await wait();
check("in Lockdown nobody is sent off to add people", !has("Add company: with a company or group"));
win.BeeZillaBoardShare.close();
state.mode = "advocate";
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
check("text is 16px or more, buttons 44px", !/font-size: 0?\.\d/.test(css) && /\.bsh-box \{[^}]*--btn-h: 2\.75rem; --btn-words: 1rem;/.test(css));
check("nothing from the server goes in as markup", (js.match(/innerHTML = /g) || []).length === 1 && /s\.innerHTML = svg/.test(js));

console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
