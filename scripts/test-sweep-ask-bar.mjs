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
  leaves: [{ label: "What I would say", text: "Yes, 40 is fine." }], honey: 40, yes: "Pay 40", remembers: false, alwaysSays: "Always yes lets BeeZilla pay up to 100 Honey Drops in 30 days without asking, this one included.",
});
const PAGE = `<header class="bz-chrome-head"><div id="bzChrome"><a class="bz-brand" data-bz-home href="/buzzy/talk" title="Home"><img class="bz-face"></a></div></header>
  <div id="bzAgents"><div class="bzag-item" data-agent="bzilla" title="BeeZilla"><span class="bzag-av"></span></div></div>
  <main id="bzPage"><input id="field" type="text"><button id="other">Something</button></main>`;

/** A page with these questions waiting on a made-up server that answers like approvals.ts. */
async function open(waiting, { url, html = PAGE, refuse, before } = {}) {
  const S = { waiting: [...waiting], later: new Set(), rule: null, status: 200 };
  const w = smallPage(html, { url, fetch: ({ method, path, body }) => {
    if (S.status !== 200) return { status: S.status, body: { ok: false, code: "signed_out", error: "Sign in first." } };
    const rest = path.replace("/api/buzzy/approvals", "").slice(1);
    if (rest === "next") return { status: 200, body: { ok: true, ask: S.waiting.find((a) => !S.later.has(a.id)) ?? null, waiting: S.waiting.length } };
    if (method === "GET") return { status: 200, body: { ok: true, waiting: S.waiting, done: [], rules: [], upTo: 0 } };
    if (refuse) return refuse;
    const a = S.waiting.find((x) => x.id === rest);
    if (!a) return { status: 409, body: { ok: false, code: "answered", error: "This was answered already." } };
    if (body.answer === "later") { S.later.add(a.id); return { status: 200, body: { ok: true, ask: a } }; }
    S.waiting = S.waiting.filter((x) => x !== a);
    const yes = /yes|once|always/.test(body.answer);
    const auto = body.answer === "always" || (body.answer === "yes" && a.remembers);
    return { status: 200, body: { ok: true, ask: { ...a, status: yes ? "done" : "declined", outcome: yes ? "Done: I had a look." : "" }, ...(auto ? { rule: { category: a.category, rule: "auto", limit: a.alwaysSays ? { most: 100, says: "pay up to 100 Honey Drops in 30 days" } : null } } : {}) } };
  } });
  before?.(w);
  w.run(source, "ask-bar.js");
  await w.pass(0);
  return Object.assign(w, {
    S,
    bar: () => { const b = w.$("#bzAskBar"); return b && !b.hidden && b.classList.contains("on") ? b : null; },
    button: (text) => w.$$("#bzAskBar button, #bzAskBar a").find((b) => b.textContent === text),
    posts: () => w.calls.filter((c) => c.method === "POST").map((c) => `${c.path.split("/").at(-1)} ${c.body.answer}`),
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
  check("how far Always yes would go stands beside it, with its number", says(bar, "Always yes lets BeeZilla pay up to 100 Honey Drops in 30 days without asking"));
  check("with every answer", ["Pay 40", "No thanks", "Always yes to this kind", "Talk about it", "Later"].every((t) => w.button(t)) && !w.button("Just this once"));
  check("Talk about it goes to Talk with the question", w.button("Talk about it").getAttribute("href") === "/buzzy/talk?ask=ask_2");
  check("the keyboard goes to the question", w.doc.activeElement.classList.contains("bzq-title"));
  w.press(w.button("Always yes to this kind"));
  await w.pass(0);
  check("Always yes sends always", w.posts().join() === "ask_2 always");
  check("and what came of it says how far it goes", says(w.bar(), "From now on BeeZilla may pay up to 100 Honey Drops in 30 days without asking."));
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
  const dd = () => long.$("#bzAskBar dd").querySelector("p").textContent;
  check("a long method shows its first lines, whole", /^## Steps\n1\. Do this/.test(dd()) && dd().endsWith("care.") && dd().length < 500 && method.startsWith(dd()), dd());
  long.press(long.button("Read all of it"));
  check("and all of it, to the last word, on one press", dd() === method && long.button("Show less"));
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
// ── "Talk about it" ──────────────────────────────────────────────────────
{
  let told = null;
  const w = await open([costly], { url: "https://bz.test/buzzy/talk?ask=ask_2", before: (p) => { p.win.bzOpenBoard = () => {}; p.win.BeeZillaTalk = { about: (...a) => { told = a; } }; } });
  await w.pass(500);
  check("Talk opened with ?ask= starts with the question, the exact words and the price", told && [costly.title, "Yes, 40 is fine.", "40 Honey Drops", "5 of 10"].every((t) => told[0].includes(t)) && told[1].includes(costly.title), told);
  check("and the address is Talk's own again", w.win.location.search === "");
}
finish();
