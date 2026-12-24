/**
 * Privacy and approvals (public/buzzy/privacy.html, privacy-page.js) on a small stand-in page
 * (small-dom.mjs): what each part shows, what each press sends, and that a refusal is undone and said.
 * How it looks is scripts/probe-ask-bar.mjs.   usage: node scripts/test-sweep-privacy-page.mjs
 */
import { readFileSync } from "node:fs";
import { check, finish, smallPage } from "./small-dom.mjs";
import { madeUp } from "./ask-bar-made-up.mjs";

const read = (p) => readFileSync(new URL("../public/buzzy/" + p, import.meta.url), "utf8");
const html = read("privacy.html").replace(/^[\s\S]*<body[^>]*>|<\/body>[\s\S]*$/g, "");
const [bar, script] = [read("ask-bar.js"), read("privacy-page.js")];

async function open(change = {}, url = "https://app.example/buzzy/privacy") {
  const server = madeUp(change);
  const w = smallPage(html, { url, fetch: async (call) => server.answer(call) });
  w.run(script, "privacy-page.js");
  w.run(bar, "ask-bar.js");     // the shell may bring it later than the page
  await w.pass(0);
  return Object.assign(w, {
    server,
    puts: () => w.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path.replace("/api/buzzy/", "")}${c.body ? " " + JSON.stringify(c.body) : ""}`),
    on: (row) => w.$$(`#${row} [aria-checked="true"]`).map((b) => b.textContent).join(),
    text: (s) => w.$(s).textContent,
    button: (words, within = "#pvPage") => w.$$(`${within} button`).find((b) => b.textContent === words),
    rule: (label) => w.$$("#paRules > li").find((li) => li.querySelector("h3").textContent === label),
  });
}
const shown = (n) => !!n && n.getClientRects().length > 0;

// ── the main setting ─────────────────────────────────────────────────────
{
  const w = await open();
  check("three choices, Advocate in the middle and recommended", w.$$("#paModes > button").map((b) => b.textContent).join("|") === "Lockdown|AdvocateRecommended|Open");
  check("the server's own sentences stand under them", ["lockdown", "advocate", "open"].every((m) => w.text(`[data-says="${m}"]`) === w.server.state.words[m]));
  check("the one that is on is marked", w.on("paModes") === "AdvocateRecommended");
  const heard = [];
  w.win.addEventListener("bz:privacy", (e) => heard.push(e.detail.mode));
  w.press(w.$('#paModes [data-mode="lockdown"]'));
  check("a press shows at once", w.on("paModes") === "Lockdown");
  await w.pass(0);
  check("and is saved at once, and says so", w.puts().join() === 'PUT privacy {"mode":"lockdown"}' && w.text("#paModeNote").includes("Saved"), w.puts());
  check("the Talk bar hears it", heard.join() === "lockdown" && w.win.localStorage.getItem("bz.privacy") === "lockdown");
  check("and the share says that Lockdown stops it", w.text("#paShareSays").includes("Lockdown"));

  w.press(w.$('#paModes [data-mode="open"]'));
  await w.pass(0);
  check("Open asks first: nothing is sent", w.puts().length === 1 && shown(w.$("#paOpenAsk")) && w.on("paModes") === "Lockdown");
  check("with the server's question", w.text("#paOpenText") === w.server.state.confirm);
  w.key("Escape");
  check("Esc is no", !shown(w.$("#paOpenAsk")) && w.puts().length === 1);
  w.press(w.$('#paModes [data-mode="open"]'));
  w.press(w.$("#paOpenYes"));
  await w.pass(0);
  check("yes sends the yes with it", w.puts().at(-1) === 'PUT privacy {"mode":"open","confirm":true}' && w.on("paModes") === "Open", w.puts());

  w.server.refuse = { status: 500, body: {} };
  w.press(w.$('#paModes [data-mode="advocate"]'));
  await w.pass(0);
  check("leaving Open that didn't save is shown as still Open, and says the boards are still shared", w.on("paModes") === "Open" && w.text("#paModeNote").includes("still shared"));
  w.server.refuse = null;
  w.win.dispatchEvent(new w.win.CustomEvent("bz:privacy", { detail: { mode: "advocate" } }));
  check("a change in the Talk bar shows here", w.on("paModes") === "AdvocateRecommended");
}
{
  const w = await open({ local: true });
  w.press(w.$('#paModes [data-mode="open"]'));
  await w.pass(0);
  check("on a computer Open can't be chosen, and it says why", w.puts().length === 0 && !shown(w.$("#paOpenAsk")) && w.text("#paOpenTip").includes("no one to share with"));
  check("nor can keys be made there, and it says where", !shown(w.$("#paMake")) && w.text("#paKeysNote").includes("app.example"));
}
{
  const w = await open();
  const [first, second] = w.$$("#paModes > button");
  second.focus();
  w.key("ArrowLeft");
  check("the arrow keys move between the choices and choose nothing", w.doc.activeElement === first && w.puts().length === 0);
}
// ── the share ────────────────────────────────────────────────────────────
{
  const w = await open({ share: 0, chosen: false });
  check("six choices in the owner's order", w.$$("#paShares > button").map((b) => b.getAttribute("data-share")).join() === "0,3,7,10,15,20");
  check("nothing is marked before they chose, and there is no warning and no meter", w.on("paShares") === "" && !shown(w.$("#paWarn")) && !shown(w.$("#paUse")));
  w.press(w.$('[data-share="0"]'));
  await w.pass(0);
  check("0 can be chosen, and shows its warning", w.puts().join() === 'PUT advocate {"share":0}' && shown(w.$("#paWarn")) && w.text("#paWarn").includes("no better than any other AI agent"));
  w.press(w.$('[data-share="7"]'));
  await w.pass(0);
  check("7 says its name and what it means, without a warning", w.text("#paChosen").startsWith("Significant.") && !shown(w.$("#paWarn")) && w.text("#paShareNote").includes("7%"));
  check("no meter before anything was used", shown(w.$("#paUse")) && !shown(w.$("#paMeter")));
  w.press(w.$("#paPause"));
  await w.pass(0);
  check("it can be paused, and started again", w.puts().at(-1) === 'PUT advocate {"paused":true}' && w.text("#paPause") === "Start again");
  w.set(w.$("#paDay"), "14");
  await w.pass(0);
  check("the day the AI plan starts over is saved", w.puts().at(-1) === 'PUT advocate {"renewsOn":14}' && w.text("#paDayNote") === "Saved");
  w.set(w.$("#paDay"), "");
  await w.pass(0);
  check("and can be taken back", w.puts().at(-1) === 'PUT advocate {"renewsOn":null}');
  check("what matters more to them is offered in words, and no answer is the start", w.$$("#paCares > option").map((o) => o.textContent).join("|") === "No preference|Free or cheap first|Fastest or best first" && w.$("#paCares").value === "");
  w.set(w.$("#paCares"), "price");
  await w.pass(0);
  check("choosing one saves it", w.puts().at(-1) === 'PUT advocate {"cares":"price"}' && w.text("#paCaresNote") === "Saved" && w.$("#paCares").value === "price");
  check("on BeeZilla's own AI nobody is asked what they pay for theirs", !shown(w.$("#paSizeRow")));
  w.press(w.$('[data-share="20"]'));
  await w.pass(0);
  check("Generous says what is put aside for others, in counted words, and has a fourth thing it is for", w.text("#paUseSays").includes("150 more are put aside for new people") && w.$$("#paPillars > div").length === 4);
  w.press(w.$('[data-share="7"]'));
  await w.pass(0);
  check("the others don't", !w.text("#paUseSays").includes("new people") && w.$$("#paPillars > div").length === 3);
  w.server.refuse = { status: 400, body: { ok: false, error: "Choose one of 0, 3, 7, 10, 15, 20." } };
  w.press(w.$('[data-share="20"]'));
  check("a choice shows at once", w.on("paShares").startsWith("20%"));
  await w.pass(0);
  check("and goes back when the server says no, with its reason", w.on("paShares").startsWith("7%") && w.text("#paShareNote").startsWith("Choose one of") && w.$("#paShareNote").classList.contains("bad"));
}
{
  const w = await open({ share: 7, chosen: true, calls: 30 });
  check("what was used has a meter", shown(w.$("#paMeter")) && w.text("#paUseSays").includes("30 of"));
  check("three pillars", w.$$("#paPillars > div").length === 3);
}
{
  const w = await open({ share: 20, chosen: true, own: true });
  check("with an AI key of their own nothing says it goes to others", !w.text("#paUseSays").includes("new people") && w.text("#paChosen").includes("all of it is for you") && w.$$("#paPillars > div").length === 3);
  check("then they may say about how much they pay for it, and needn't", shown(w.$("#paSizeRow")) && w.$("#paSize").value === "" && w.$$("#paSize > option").length === 5);
  w.set(w.$("#paSize"), "small");
  await w.pass(0);
  check("a small plan is left alone, and it says so, without a number of calls", w.puts().join() === 'PUT advocate {"planSize":"small"}' && w.text("#paSizeNote") === "Saved" && w.text("#paShareSays").includes("leaves all of it to you") && w.text("#paUseSays") === "", w.puts());
  w.set(w.$("#paSize"), "");
  await w.pass(0);
  check("and it can be taken back", w.puts().at(-1) === 'PUT advocate {"planSize":null}');
}
// ── the questions ────────────────────────────────────────────────────────
{
  const w = await open({ asks: 2 });
  const cards = () => w.$$("#paAsks > .bzq-card");
  check("every question is a card with its exact words", cards().length === 2 && w.text("#paAsks").includes("What others will see") && !shown(w.$("#paNoAsks")));
  check("and no bar over it", !w.$("#bzAskBar"));
  const kept = cards()[1];
  w.press(cards()[0].querySelector(".yes"));
  await w.pass(0);
  check("answering takes the card away and says what came of it", cards().length === 1 && w.text("#paAsksNote").includes("Done"));
  check("the others stay where they were, and the keyboard goes on to the next", cards()[0] === kept && kept.contains(w.doc.activeElement));
  check("it is in the last answers", w.text("#paDone").includes("You said yes."));
  w.press(kept.querySelector(".no"));
  await w.pass(0);
  check("none left: one plain sentence", cards().length === 0 && shown(w.$("#paNoAsks")));
}
// ── what needs no asking ─────────────────────────────────────────────────
{
  const w = await open({ personal: true });
  check("every kind has a line", w.$$("#paRules > li").length === 10);
  check("a kind says its risk, a range too", w.rule("Pay Honey Drops").querySelector(".bzq-risk").getAttribute("aria-label") === "Risk 4 to 7 of 10");
  const web = w.rule("Search the web");
  w.press(web.querySelector('[data-rule="auto"]'));
  await w.pass(0);
  check("Always yes is saved, and says so beside it", w.puts().join() === 'PUT approvals/rules {"category":"look_web","rule":"auto"}' && web.querySelector(".pa-note").textContent === "Saved", w.puts());
  const personal = w.rule("Anything about your private life");
  w.press(personal.querySelector('[data-rule="auto"]'));
  await w.pass(0);
  check("private things can't be Always yes, and it says so", w.puts().length === 1 && personal.textContent.includes("can't be set to Always yes"));
  const slider = w.$("#paUpTo");
  slider.value = "4";
  slider.focus();
  slider.dispatchEvent(new w.win.Event("input"));
  check("the slider says what it covers while it moves, before anything is saved",
    w.text("#paUpToL") === "Fine up to risk 4" && w.text("#paUpToSays").includes("Check your set-up for safety") && w.text("#paUpToSays").includes("Set something up for you") && !w.text("#paUpToSays").includes("Swap") && w.puts().length === 1, w.text("#paUpToSays"));
  check("and that it never covers paying, a board, a file or private life", !w.text("#paUpToSays").includes("Pay Honey Drops") && w.text("#paUpToSays").includes("never covers paying Honey Drops, sharing a board, handing over a file or anything about your private life"), w.text("#paUpToSays"));
  slider.dispatchEvent(new w.win.Event("change"));
  await w.pass(0);
  check("letting go saves it", w.puts().at(-1) === 'PUT approvals/rules {"upTo":4}' && w.text("#paUpToNote") === "Saved");
  check("and a kind it covers says so, though its own answer is Ask me", w.rule("Check your set-up for safety").textContent.includes("Goes ahead without asking now"));
  w.press(w.rule("Check your set-up for safety").querySelector('[data-rule="never"]'));
  await w.pass(0);
  check("Never is stronger than the slider", !w.text("#paUpToSays").includes("Check your set-up for safety") && !w.rule("Check your set-up for safety").textContent.includes("Goes ahead"));
  check("paying says nothing of going ahead", !w.rule("Pay Honey Drops").textContent.includes("Goes ahead"));
  w.server.refuse = { status: 409, body: { ok: false, error: "Not now." } };
  slider.value = "9";
  slider.dispatchEvent(new w.win.Event("change"));
  await w.pass(0);
  check("a refused number goes back", slider.value === "4" && w.text("#paUpToL") === "Fine up to risk 4" && w.text("#paUpToNote") === "Not now.");
}
// ── how far a standing yes goes ──────────────────────────────────────────
{
  const w = await open();
  const pay = w.rule("Pay Honey Drops"), most = pay.querySelector(".pa-most"), field = most.querySelector("input");
  check("on Ask me it only says what Always yes would mean", !shown(most) && pay.textContent.includes("Always yes would mean at most 100 Honey Drops in 30 days."), pay.textContent);
  w.press(pay.querySelector('[data-rule="auto"]'));
  await w.pass(0);
  check("on Always yes the number is there to see and change, with what was used", shown(most) && field.value === "100" && most.textContent.includes("Honey Drops in 30 days") && most.textContent.includes("40 so far") && !pay.textContent.includes("would mean"), most.textContent);
  check("the box has a name, and digits on a phone", most.querySelector("label").getAttribute("for") === field.id && field.getAttribute("inputmode") === "numeric" && !!field.id);
  w.set(field, "250");
  await w.pass(0);
  check("another number is saved at once, and says so", w.puts().at(-1) === 'PUT approvals/rules {"category":"spend_honey","most":250}' && pay.querySelector(".pa-note").textContent === "Saved" && field.value === "250", w.puts());
  const sent = w.puts().length;
  for (const wrong of ["", "0", "501", "a lot", "2.5"]) w.set(field, wrong);
  await w.pass(0);
  check("one that can't be isn't sent, and it says what can", w.puts().length === sent && pay.querySelector(".pa-note").textContent === "Choose a whole number from 1 to 500." && pay.querySelector(".pa-note").classList.contains("bad") && field.getAttribute("aria-invalid") === "true");
  w.set(field, "60");
  await w.pass(0);
  check("a right one takes that away", w.puts().at(-1) === 'PUT approvals/rules {"category":"spend_honey","most":60}' && !field.hasAttribute("aria-invalid"));
  w.server.refuse = { status: 500, body: {} };
  w.set(field, "70");
  await w.pass(0);
  check("a refused one goes back", field.value === "60" && pay.querySelector(".pa-note").classList.contains("bad"));
  w.server.refuse = null;
  check("offers and swaps have one too, in their own words", w.rule("Offer what you're good at").textContent.includes("Always yes would mean at most 10 offers in 30 days.") && w.rule("Swap something").textContent.includes("at most 5 swaps in 30 days."));
  check("a kind without one has no box", !w.rule("Search the web").querySelector(".pa-most"));
  w.set(w.$("#paUpTo"), "5");
  await w.pass(0);
  check("covered by the slider, offers show their number as well", shown(w.rule("Offer what you're good at").querySelector(".pa-most")));
  check("what the counter lets out at most is said once", w.text("#paHoneySays").includes("at most 100 Honey Drops") && w.text("#paHoneySays").includes("500 in 30 days"));
}
{
  const w = await open({ honey: false });
  check("switched off, one plain sentence stands there instead of paying", !w.rule("Pay Honey Drops") && w.text("#paHoneySays").startsWith("Honey Drops are switched off") && !w.text("#paUpToSays").includes("Honey"));
  w.set(w.$("#paUpTo"), "4");
  await w.pass(0);
  check("nor does the slider speak of paying then", !w.text("#paUpToSays").includes("Honey") && w.text("#paUpToSays").includes("never covers sharing a board"), w.text("#paUpToSays"));
}
// ── the safety check ─────────────────────────────────────────────────────
{
  const w = await open();
  check("never checked: no day, no list, and a button", !shown(w.$("#paSafeSays")) && w.$$("#paSafe > li").length === 0 && w.text("#paCheck") === "Check now");
  check("it says how often BeeZilla brings it up", w.text("#paRhythm").includes("once a month"));
  w.press(w.$("#paCheck"));
  check("while it checks, the button says so and can't be pressed twice", w.text("#paCheck") === "Checking…" && w.$("#paCheck").disabled);
  await w.pass(0);
  const lines = () => w.$$("#paSafe > li[data-level]");
  check("then it says what came of it, and when", w.puts().join() === "POST advocate/safety" && shown(w.$("#paSafeSays")) && w.text("#paSafeSays").includes("1 thing to fix") && w.text("#paSafeSays").includes("Last checked") && w.text("#paCheck") === "Check now", w.puts());
  check("the worst first, each with its word and one link", lines().map((l) => l.getAttribute("data-level")).join() === "fix,look" && lines()[0].textContent.startsWith("Fix this") && lines().every((l) => l.querySelectorAll("a").length === 1));
  check("each can go to the Idea Board", JSON.parse(lines()[0].getAttribute("data-bz-card")).kind === "note");
  w.press(w.button("Show what is fine (2)", "#paSafe"));
  check("what is fine is behind one press, and the keyboard goes there", lines().length === 4 && w.doc.activeElement === lines()[2] && !w.button("Show what is fine (2)"));
  const before = w.win.location.href;
  w.press(lines()[1].querySelector("a"));
  check("a link to a part of this page goes there without opening it again", w.doc.scrolledTo === w.$("#rules") && w.doc.activeElement === w.$("#paRulesH") && w.win.location.href === before);
  w.press(w.rule("Check your set-up for safety").querySelector('[data-rule="never"]'));
  await w.pass(0);
  check("Never is said here too", w.text("#paRhythm").includes("you said Never"));
  w.server.refuse = { status: 500, body: {} };
  w.press(w.$("#paCheck"));
  await w.pass(0);
  check("a check that failed says so and keeps what was there", w.$("#paSafeNote").classList.contains("bad") && !w.$("#paCheck").disabled && lines().length === 2 + 2);
}
{
  const w = await open({ checked: true }, "https://app.example/buzzy/privacy#safety");
  check("the last one is there when the page opens, and #safety goes to it", w.text("#paSafeSays").includes("Last checked") && w.doc.scrolledTo === w.$("#safety"));
}
// ── what it did ──────────────────────────────────────────────────────────
{
  const w = await open({ lately: 8 });
  check("a long list shows five and a button for the rest", w.$$("#paDid > li").length === 6);
  w.press(w.button("Show all 8", "#paDid"));
  check("which shows them all and goes on from there", w.$$("#paDid > li").length === 8 && w.doc.activeElement === w.$$("#paDid > li")[5]);
  check("each can go to the Idea Board", JSON.parse(w.$("#paDid > li").getAttribute("data-bz-card")).kind === "note");
}
// ── keys ─────────────────────────────────────────────────────────────────
{
  const w = await open();
  w.press(w.$("#paMakeBtn"));
  check("a key needs a name first", w.puts().length === 0 && w.text("#paKeysNote").includes("name"));
  w.set(w.$("#paName"), "My laptop <b>");
  w.press(w.$("#paMakeBtn"));
  await w.pass(0);
  const key = w.text("#paKey");
  check("the key is shown, with the line that puts it in", key.startsWith("hk1.") && w.text("#paLine") === `HIVE_URL=https://app.example HIVE_KEY=${key} node hive.mjs person key`);
  check("it is in the list by its name and last four", w.text("#paKeys").includes("My laptop <b>") && w.text("#paKeys").includes(key.slice(-4)) && !w.text("#paKeys").includes(key));
  w.press(w.$("#paNewDone"));
  check("closed, it is gone from the page", !w.text("#pvPage").includes(key));
  w.press(w.button("Remove"));
  check("removing asks once more", w.puts().length === 1 && !!w.button("Yes, remove it"));
  w.press(w.button("Keep it"));
  w.press(w.button("Remove"));
  w.press(w.button("Yes, remove it"));
  await w.pass(0);
  check("then it is gone", w.puts().at(-1).startsWith("DELETE hive/keys/hk_") && w.$$("#paKeys > li").length === 0);
}
{
  const on = await open(), off = await open({ honey: false });
  check("a key can use Honey Drops, and the page says so only while that is so", on.text("#agents").includes("It can use your Honey Drops, so give it only to an agent you trust.") && !off.text("#agents").includes("Honey") && off.text("#agents").includes("Give it only to an agent you trust."), off.text("#agents"));
}
{
  const w = await open();
  w.set(w.$("#paName"), "Claude Code");
  w.$("#paMake").dispatchEvent(new w.win.Event("submit"));
  await w.pass(0);
  const line = () => w.$("#paKeys > li"), field = () => line().querySelector(".pa-most input");
  check("each key shows how much it can use", field().value === "100" && line().textContent.includes("Honey Drops in 30 days") && line().textContent.includes("0 so far"), line().textContent);
  w.set(field(), "0");
  await w.pass(0);
  check("and it can be set, down to nothing", /^PUT hive\/keys\/hk_\d+ \{"most":0\}$/.test(w.puts().at(-1)) && line().querySelector(".pa-note").textContent === "Saved", w.puts());
  w.set(field(), "9000");
  await w.pass(0);
  check("not above what there is", line().querySelector(".pa-note").textContent === "Choose a whole number from 0 to 500." && w.puts().length === 2);
  const off = await open({ honey: false });
  off.set(off.$("#paName"), "Codex");
  off.$("#paMake").dispatchEvent(new off.win.Event("submit"));
  await off.pass(0);
  check("switched off, a key has no such number", !!off.$("#paKeys > li") && !off.$("#paKeys .pa-most"));
}
// ── the page itself ──────────────────────────────────────────────────────
{
  const w = await open({}, "https://app.example/buzzy/privacy#rules");
  check("an address with a #part goes to that part once it is filled in", w.doc.scrolledTo === w.$("#rules"));
  const before = w.calls.length;
  w.$("#pvPage").remove();
  w.win.dispatchEvent(new w.win.CustomEvent("bz:asks"));
  await w.pass(0);
  check("left behind, it stops listening", w.calls.filter((c) => c.path.endsWith("/approvals")).length === 1, w.calls.slice(before));
}
{
  const w = await open({ signedOut: true });
  check("signed out: only the way in", shown(w.$("#paOut")) && !shown(w.$("#paIn")));
}
{
  const w = await open({ notBuilt: true });
  check("a part that can't be read says so, and the others work", w.text("#paAsksNote") === "Not built yet." && w.on("paModes") === "AdvocateRecommended");
}
finish();
