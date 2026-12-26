/**
 * The bar where BeeZilla asks (public/buzzy/ask-bar.js), on a small stand-in page (small-dom.mjs): when it
 * may speak, what each press sends, and where a question goes that is put off. How it looks is
 * scripts/probe-ask-bar.mjs.   usage: node scripts/test-sweep-ask-bar.mjs
 */
import { readFileSync } from "node:fs";
import { check, finish, smallPage } from "./small-dom.mjs";

const source = readFileSync(new URL("../public/buzzy/ask-bar.js", import.meta.url), "utf8");
const MIN = 60_000;
const ask = (id, more = {}) => ({
  id, category: "look", kind: "Look on the Hive", risk: 2, riskWord: "almost harmless", title: "Shall I look for a better way to write invoices?", why: "You wrote four this week.",
  leaves: [], honey: 0, yes: "Yes", no: "No thanks", remembers: true, status: "waiting", by: null, outcome: "", createdAt: "2026-12-24T08:00:00.000Z", decidedAt: null, ...more,
});
const simple = ask("ask_1");
const costly = ask("ask_2", {
  category: "spend_honey", kind: "Pay Honey Drops", risk: 5, riskWord: "some risk", riskSays: "your Honey Drops go to a stranger", honeySays: "Honey Drops are BeeZilla's own credits, not money. You have 95.", title: "Pay 40 Honey Drops for an invoice template?", why: "It fits your work.",
  leaves: [{ label: "What I would say", text: "Yes, 40 is fine." }], honey: 40, yes: "Pay 40", remembers: false,
});
const PAGE = `<header class="bz-chrome-head"><div id="bzChrome"><a class="bz-brand" data-bz-home href="/buzzy/talk" title="Home"><img class="bz-face"></a></div></header>
  <div id="bzAgents"><div class="bzag-item" data-agent="bzilla" title="BeeZilla"><span class="bzag-av"></span></div></div>
  <main id="bzPage"><input id="field" type="text"><button id="other">Something</button></main>`;

/** A page with these questions waiting on a made-up server that answers like approvals.ts. */
async function open(waiting, { url, html = PAGE, refuse, before, came = null } = {}) {
  const S = { waiting: [...waiting], later: new Set(), rule: null, status: 200, came };
  const w = smallPage(html, { url, fetch: ({ method, path, body }) => {
    if (S.status !== 200) return { status: S.status, body: { ok: false, code: "signed_out", error: "Sign in first." } };
    const rest = path.replace("/api/buzzy/approvals", "").slice(1);
    if (rest === "next") return { status: 200, body: { ok: true, ask: S.waiting.find((a) => !S.later.has(a.id)) ?? null, waiting: S.waiting.length, came: S.came } };
    if (rest === "came") { if (S.came && S.came.id <= body.id) S.came = null; return { status: 200, body: { ok: true } }; }
    if (method === "GET") return { status: 200, body: { ok: true, waiting: S.waiting, done: [], rules: [], upTo: 0 } };
    if (refuse) return refuse;
    const a = S.waiting.find((x) => x.id === rest);
    if (!a) return { status: 409, body: { ok: false, code: "answered", error: "This was answered already." } };
    if (body.answer === "later") { S.later.add(a.id); return { status: 200, body: { ok: true, ask: a } }; }
    S.waiting = S.waiting.filter((x) => x !== a);
    const yes = /yes|once|always/.test(body.answer);
    const auto = body.answer === "always" || (body.answer === "yes" && a.remembers);
    return { status: 200, body: { ok: true, ask: { ...a, status: yes ? "done" : "declined", outcome: yes ? "Done: I had a look." : "" }, ...(auto ? { rule: { category: a.category, rule: "auto" } } : {}) } };
  } });
  before?.(w);
  w.run(source, "ask-bar.js");
  await w.pass(0);
  return Object.assign(w, {
    S,
    bar: () => { const b = w.$("#bzAskBar"); return b && !b.hidden && b.classList.contains("on") ? b : null; },
    button: (text) => w.$$("#bzAskBar button, #bzAskBar a").find((b) => b.textContent === text),
    posts: () => w.calls.filter((c) => c.method === "POST").map((c) => `${c.path.split("/").at(-1)} ${c.body.answer ?? c.body.id}`),
    touch: () => { w.win.hear?.({ type: "wheel" }, null); w.key("Shift"); },
    dot: () => (w.doc.documentElement.classList.contains("bz-asks") ? w.doc.documentElement.style.getPropertyValue("--bz-asks") : ""),
  });
}
const says = (node, words) => !!node && node.textContent.includes(words);

// ── nothing to ask ───────────────────────────────────────────────────────
{
  const w = await open([]);
  check("no question: no bar and no dot", !w.$("#bzAskBar") && w.dot() === "");
  await w.pass(89_000);
  check("it looks once when a page opens", w.calls.length === 1, w.calls);
  await w.pass(2_000);
  check("and again after 90 seconds", w.calls.length === 2, w.calls);
  w.doc.hidden = true; w.doc.hear({ type: "visibilitychange" }, null);
  await w.pass(10 * MIN);
  check("not while the page is out of sight", w.calls.length === 2, w.calls.length);
}
// ── a simple one ─────────────────────────────────────────────────────────
{
  const w = await open([simple, { ...simple, id: "ask_9", title: "Another?" }]);
  check("a simple question shows with Yes and No in the bar", says(w.bar(), "BeeZilla would like to ask you:") && says(w.bar(), simple.title) && w.button("Yes") && w.button("No thanks") && !w.button("OK"));
  check("the bar is the first thing in the header", w.$("header").firstElementChild === w.$("#bzAskBar"));
  check("it is said politely to a screen reader", w.$("#bzAskSay").getAttribute("aria-live") === "polite" && says(w.$("#bzAskSay"), simple.title));
  check("a Yes that settles the next ones too says so in the bar itself, with a way to say yes just this once", says(w.bar(), "Yes also covers the next ones like this. You can change that in Privacy and approvals.") && w.button("Just this once"));
  w.press(w.button("Yes"));
  await w.pass(0);
  check("Yes sends yes, once", w.posts().join() === "ask_1 yes", w.posts());
  check("it says what came of it, and that the kind goes ahead from now on", says(w.bar(), "Done: I had a look.") && says(w.bar(), "without asking") && w.button("Change this").getAttribute("href") === "/buzzy/privacy#rules");
  w.doc.activeElement.blur();
  await w.pass(14_000);
  check("then it folds away, and the next one doesn't jump in", !w.bar() && w.dot() === '"1"', w.dot());
  await w.pass(MIN - 15_000);
  check("nor within a minute", !w.bar());
  await w.pass(35_000);
  check("it comes the next time the bar looks", says(w.bar(), "Another?"));
}
// ── one that needs a look ────────────────────────────────────────────────
{
  const w = await open([costly]);
  check("one that costs something has OK instead of Yes", w.button("OK") && !w.button("Pay 40"));
  w.press(w.button("OK"));
  const bar = w.bar();
  check("OK unfolds it: why, the exact words, the price, the risk", ["It fits your work.", "What others will see", "Yes, 40 is fine.", "40 Honey Drops", "some risk"].every((t) => says(bar, t)));
  check("what the risk is and what Honey Drops are, in words", says(bar, "Your Honey Drops go to a stranger.") && says(bar, "own credits, not money. You have 95."));
  check("a Yes for this one alone doesn't claim more", !says(bar, "also covers"));
  check("with every answer", ["Pay 40", "No thanks", "Always yes to this kind", "Talk about it", "Later"].every((t) => w.button(t)) && !w.button("Just this once"));
  check("Talk about it goes to Talk with the question", w.button("Talk about it").getAttribute("href") === "/buzzy/talk?ask=ask_2");
  check("the keyboard goes to the question", w.doc.activeElement.classList.contains("bzq-title"));
  w.press(w.button("Always yes to this kind"));
  await w.pass(0);
  check("Always yes sends always", w.posts().join() === "ask_2 always");
}
{
  const w = await open([simple]);
  w.press(w.button("Why?"));
  check("unfolded it says that Yes covers the next ones too", says(w.bar(), "Yes also covers the next ones like this."));
  check("a harmless one can be a yes for just this once", w.button("Just this once") && !w.button("Always yes to this kind"));
  const p = await open([ask("ask_3", { category: "personal", risk: 10, remembers: false })]);
  p.press(p.button("OK"));
  check("something private never offers Always yes", !p.button("Always yes to this kind") && !p.button("Just this once"));
}
{
  const w = await open([simple]);
  w.press(w.button("Just this once"));
  await w.pass(0);
  check("Just this once sends once, from the bar", w.posts().join() === "ask_1 once", w.posts());
  const method = "## Steps\n" + Array.from({ length: 40 }, (_, i) => `${i + 1}. Do this one thing with care.`).join("\n") + "\nThe very last words.";
  const long = await open([ask("ask_4", { category: "offer", risk: 5, remembers: false, leaves: [{ label: "What someone gets", text: method }] })]);
  long.press(long.button("OK"));
  const dd = () => long.$("#bzAskBar dd").querySelector("p").textContent, shown = method.replace("## ", "");
  check("a long method shows its first lines, whole, with its heading in bold and no signs before it", /^Steps\n1\. Do this/.test(dd()) && dd().endsWith("care.") && dd().length < 500 && shown.startsWith(dd()) && long.$("#bzAskBar dd").querySelector("p b").textContent === "Steps", dd());
  long.press(long.button("Read all of it"));
  check("and all of it, to the last word, on one press", dd() === shown && long.button("Show less"));
}
// ── put off: it goes into BeeZilla ───────────────────────────────────────
for (const [how, put] of [["its X", (w) => w.press(w.$("#bzAskBar .bzq-x"))], ["Later", (w) => { w.press(w.button("OK")); w.press(w.button("Later")); }], ["Esc", (w) => { w.press(w.button("OK")); w.key("Escape"); }]]) {
  const w = await open([costly]);
  put(w);
  await w.pass(1_000);
  check(`${how}: the bar goes, and a dot with 1 sits on BeeZilla's face`, !w.bar() && w.dot() === '"1"');
  check(`${how}: only Later tells the server`, w.posts().join() === (how === "Later" ? "ask_2 later" : ""), w.posts());
  check(`${how}: both faces say so`, says({ textContent: w.$("[data-bz-home]").getAttribute("title") }, "question") && says({ textContent: w.$('[data-agent="bzilla"]').getAttribute("title") }, "question"));
  await w.pass(3 * 60 * MIN);
  check(`${how}: it doesn't come back by itself the same day`, !w.bar());
  const kept = w.press(w.$("[data-bz-home] img"));
  await w.pass(0);
  check(`${how}: pressing the face opens it at once, unfolded`, kept && says(w.bar(), "What others will see"));
}
{
  const w = await open([]);
  check("with nothing waiting the face does what it always did", w.press(w.$("[data-bz-home]")) === false && w.win.BeeZillaAsk.fromFace() === false);
}
// ── it never interrupts ──────────────────────────────────────────────────
{
  const w = await open([simple], { before: (p) => { p.$("#field").value = "Dear Sam"; p.$("#field").focus(); } });
  check("not while they are writing; the dot says it meanwhile", !w.bar() && w.dot() === '"1"');
  w.$("#field").value = ""; w.$("#field").blur();
  await w.pass(4_000);
  check("it comes when they are done", !!w.bar());
}
for (const [what, before, after] of [
  ["while they talk", (p) => { p.win.BeeZillaVoice = { state: () => ({ mic: true }) }; }, (p) => { p.win.BeeZillaVoice = null; }],
  ["in full screen", (p) => p.doc.documentElement.classList.add("bz-focus"), (p) => p.doc.documentElement.classList.remove("bz-focus")],
  ["over an open box", (p) => { const d = p.doc.createElement("div"); d.setAttribute("role", "dialog"); d.id = "box"; p.doc.body.appendChild(d); }, (p) => p.$("#box").remove()],
]) {
  const w = await open([simple], { before });
  await w.pass(20_000);
  const held = !w.bar();
  after(w);
  await w.pass(4_000);
  check(`not ${what}`, held && !!w.bar());
}
for (const page of ["landing", "login", "join", "shared", "getting-started", "device"]) {
  const w = await open([simple], { url: "https://bz.test/buzzy/" + page });
  check(`not on ${page}, and nothing is fetched there`, !w.bar() && w.calls.length === 0);
}
{
  const w = await open([simple], { url: "https://bz.test/buzzy/privacy", html: PAGE + '<main id="pvPage"><section id="asks"></section></main>' });
  check("not on Privacy and approvals, which lists them itself", !w.bar());
  const h = await open([simple], { url: "https://bz.test/buzzy/hive", html: PAGE + '<main id="hive"><section id="hvAsks"></section></main>' });
  check("nor on the Hive page, which lists them too", !h.bar());
}
// ── when things go wrong ─────────────────────────────────────────────────
{
  const w = await open([costly], { refuse: { status: 409, body: { ok: false, code: "lockdown", error: "Lockdown is on, so this can't be done. Choose another mode first." } } });
  w.press(w.button("OK"));
  w.press(w.button("Pay 40"));
  check("the buttons wait while an answer is on its way", w.button("Pay 40").disabled && w.button("No thanks").disabled);
  await w.pass(0);
  check("a refusal is said in the bar, and it can be answered again", says(w.bar(), "Lockdown is on") && !w.button("Pay 40").disabled);
}
{
  const w = await open([simple]);
  w.S.waiting = [];
  w.press(w.button("Yes"));
  await w.pass(0);
  check("answered in another window: it says so and goes", says(w.bar(), "answered already") && !w.button("Yes"));
  w.doc.activeElement.blur();
  await w.pass(20_000);
  check("and leaves no dot behind", !w.bar() && w.dot() === "");
}
{
  const w = await open([]);
  w.S.status = 401;
  await w.pass(91_000);
  const n = w.calls.length;
  await w.pass(30 * MIN);
  check("signed out: it stops asking the server", w.calls.length === n, w.calls.length);
}
// ── "It's here": what came of something they said yes to ─────────────────
const here = { id: 41, says: "It's here: “An open day in 5 steps”.", good: true, link: { label: "Read how it goes", href: "/buzzy/hive#skill-sk_1" } };
const HIVE = PAGE + '<main id="hive"><section id="hvAsks"></section></main>';
{
  const w = await open([], { came: here });
  check("something that came is said in the bar, with the way to it, and asks nothing", says(w.bar(), "News from BeeZilla:") && says(w.bar(), here.says) && w.button("Read how it goes")?.getAttribute("href") === here.link.href
    && !w.button("Yes") && !w.button("OK"));
  check("a screen reader hears it, and the bar isn't called a question", says(w.$("#bzAskSay"), here.says) && w.$("#bzAskBar").getAttribute("aria-label") === "News from BeeZilla");
  check("the keyboard stays where it was", !w.$("#bzAskBar").contains(w.doc.activeElement));
  await w.pass(3 * 60 * MIN);
  check("nobody was there: hours later it still stands there", says(w.bar(), here.says) && w.posts().join() === "", w.posts());
  w.touch();
  await w.pass(8_000);
  check("somebody is back: it doesn't go before they can have read it", says(w.bar(), here.says));
  await w.pass(20_000);
  check("then it folds, and it is said once: the server knows", !w.bar() && w.posts().join() === "came 41", w.posts());
  w.S.came = here;   // an answer from before that is still on its way
  await w.pass(10 * MIN);
  check("an old answer doesn't bring it back", !w.bar());
  w.S.came = { id: 52, says: "The trade about “Door text” is off.", good: false, link: null };
  await w.pass(2 * MIN);
  check("the next one is said too, without a link when there is nothing to open", says(w.bar(), "Door text") && w.$$("#bzAskBar a").length === 0);
  w.press(w.$("#bzAskBar .bzq-x"));
  await w.pass(1_000);
  check("its X closes it for good", !w.bar() && w.posts().at(-1) === "came 52" && w.dot() === "", w.posts());
}
{
  const w = await open([simple], { came: here });
  check("a question goes first", says(w.bar(), simple.title) && !says(w.bar(), here.says));
  w.press(w.button("Yes"));
  await w.pass(0);
  w.doc.activeElement.blur();
  await w.pass(40_000);
  check("and the news doesn't come right behind it", !w.bar());
  await w.pass(2 * MIN);
  check("but the next time the bar looks", says(w.bar(), here.says));
}
{
  const w = await open([costly], { came: here });
  w.press(w.$("#bzAskBar .bzq-x"));
  await w.pass(20 * MIN);
  check("after a “not now” there is no news either for half an hour", !w.bar());
  await w.pass(12 * MIN);
  check("then there is, and the dot still says what waits", says(w.bar(), here.says) && w.dot() === '"1"', w.dot());
  const kept = w.press(w.$("[data-bz-home] img"));
  await w.pass(0);
  check("pressing the face brings the question, and the news counts as said", kept && says(w.bar(), "What others will see") && w.posts().join() === "came 41", w.posts());
}
{
  const w = await open([], { came: here, before: (p) => { p.$("#field").value = "Dear Sam"; p.$("#field").focus(); } });
  check("news doesn't interrupt somebody who writes", !w.bar());
  w.$("#field").value = ""; w.$("#field").blur();
  await w.pass(4_000);
  check("it comes when they are done", says(w.bar(), here.says));
  w.key("Escape");
  await w.pass(500);
  check("Esc, pressed for something else on the page, leaves it there", says(w.bar(), here.says));
  w.S.came = null;   // read in another window, which keeps its own quiet: that is heard here
  w.win.hear({ type: "storage", key: "bz.asks" }, null);
  await w.pass(1_000);
  check("seen in another window: it goes here too", !w.bar() && w.posts().join() === "", w.posts());
}
{
  const w = await open([], { came: here });
  w.press(w.button("Read how it goes"));
  await w.pass(500);
  check("pressing it says it was seen", !w.bar() && w.posts().join() === "came 41", w.posts());
  const h = await open([], { url: "https://bz.test/buzzy/hive", html: HIVE, came: here });
  check("the Hive page has it already", !h.bar());
}
// ── "Talk about it" ──────────────────────────────────────────────────────
{
  let told = null;
  const w = await open([costly], { url: "https://bz.test/buzzy/talk?ask=ask_2", before: (p) => { p.win.bzOpenBoard = () => {}; p.win.BeeZillaTalk = { about: (...a) => { told = a; } }; } });
  await w.pass(500);
  check("Talk opened with ?ask= starts with the question, the exact words and the price", told && [costly.title, "Yes, 40 is fine.", "40 Honey Drops", "5 of 10"].every((t) => told[0].includes(t)) && told[1].includes(costly.title), told);
  check("and the address is Talk's own again", w.win.location.search === "");
}
finish();
