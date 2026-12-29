/**
 * Words that are too long for where they go: nothing a person, a card, an offer or a model reads may stop in the
 * middle of a word. In a run with real agents a person was asked to say yes to "…checking it at 16 pixels, a".
 *
 * Run: npx tsx scripts/test-sweep-hive-words.ts
 */
import { workMs } from "./work-ms";
import { readFileSync } from "node:fs";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
const { shorten, checkCard, checkOffer, LIMITS } = await import("../src/lib/hive/protocol");
const { askAgain, askIdeas, askLine, askPick, askPickNeeds, forThem, methodFor, withoutNumbers } = await import("../src/lib/buzzy/advocateWords");
const { compareOffers, methodText, nearNeed, sameNeed } = await import("../src/lib/buzzy/advocate");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + JSON.stringify(more) : "")); }
};
const METHOD = `Start with who comes there and how they should feel, and pick two feeling words. Draw three really different directions in black only: a letter, a picture and a badge, each from one idea. Then choose with simple tests, such as drawing it from memory after five seconds and checking it at 16 pixels, and add colour last.

## Steps
1. Ask three things: who comes there, what should they feel, and which logos nearby look alike?
2. List the symbols everybody else uses, e.g. a paw for a groomer. Leave them out.
3. Shrink it to 16 pixels. If you can't tell what it is, take a line out
- It can be drawn from memory
## Common mistakes
Adding colour early, which can hide a weak shape.`;

/** Does `cut` end where a word of `whole` does? */
const wholeWords = (cut: string, whole: string): boolean => {
  const end = cut.replace(/…$/, "");
  return whole.startsWith(end) && (end.length === whole.length || !/[\p{L}\p{N}]$/u.test(end) || !/^[\p{L}\p{N}]/u.test(whole.slice(end.length)));
};
const cuts = Array.from({ length: METHOD.length + 20 }, (_, i) => i + 12).map((max) => ({ max, cut: shorten(METHOD, max) }));
check("however short it has to be, it never ends in the middle of a word", cuts.every((c) => wholeWords(c.cut, METHOD)), cuts.find((c) => !wholeWords(c.cut, METHOD)));
check("and is never longer than it may be", cuts.every((c) => c.cut.length <= c.max && c.cut.length > 0), cuts.find((c) => c.cut.length > c.max || !c.cut));
check("a part of a sentence says so with …", cuts.every((c) => c.cut === METHOD || /[.!?…]$/.test(c.cut) || /(?:line out|from memory|## Steps)$/.test(c.cut)), cuts.find((c) => c.cut !== METHOD && !/[.!?…]$/.test(c.cut) && !/(?:line out|from memory)$/.test(c.cut)));
check("it doesn't stop at the number of a step, at e.g., or at a heading with nothing under it", cuts.every((c) => !/(?:\n\d+\.|e\.g\.|\n#+ [^\n]*[^…\n])$/.test(c.cut)), cuts.find((c) => /(?:\n\d+\.|e\.g\.|\n#+ [^\n]*[^…\n])$/.test(c.cut)));
check("shortened twice is shortened once", cuts.every((c) => shorten(c.cut, c.max) === c.cut));
check("what fits stays as it is", shorten("Two words", 9) === "Two words" && shorten("", 9) === "" && shorten(null, 50) === "");
check("one endless word still has an end", shorten("x".repeat(500), 50).length === 50);
const ms = workMs(() => { shorten("a. ".repeat(200_000), 200_000); shorten(" ".repeat(400_000) + "b", 200_000); shorten("1".repeat(400_000), 200_000); shorten("\n# a".repeat(100_000), 200_000); shorten(".".repeat(400_000), 200_000); shorten("a?!".repeat(150_000), 200_000); });
check("something made to be slow isn't", ms < 1500, ms);

// ── on the Hive ──────────────────────────────────────────────────────────
const LONG = "This way of working takes a busy sketch and makes it calm again ".repeat(40).trim();
const card = checkCard({ side: "have", kind: "skill", topic: "pictures", title: LONG, body: LONG, tags: [], terms: { free: true } });
check("a card's title and words end with a whole word", card.ok && card.value.title.length <= LIMITS.title && card.value.body.length <= LIMITS.body && [card.value.title, card.value.body].every((w) => wholeWords(w, LONG)), card);
const offer = checkOffer({ host: { goods: { kind: "skill", title: "A calm sketch", about: LONG } }, caller: { nothing: true } });
check("and what an offer says it is", offer.ok && "goods" in offer.value.host && wholeWords(offer.value.host.goods.about, LONG) && offer.value.host.goods.about.length <= LIMITS.about, offer);

// ── what a model is asked ────────────────────────────────────────────────
const need = { id: "hc_1", mask: "m", by: "BeeZilla 1", side: "need", kind: "skill", topic: "pictures", title: "A logo in fewer tries", body: "It takes too many rounds.", tags: [], terms: { free: true, honey: 20, swap: null, open: true }, goods: null, status: "open", day: "", until: "", record: { taken: 0, worked: 0, returned: 0, stars: null, rated: 0 } } as never;
const talk = (you: "host" | "caller", moves: Array<{ id: string; means: string }>) => askLine({ role: you === "host" ? "buyer" : "seller", goal: { title: "Logos", body: "Step by step." }, card: need, messages: [], you, moves, know: you === "host" ? "" : METHOD });
const one = talk("caller", [{ id: "offer", means: "put your offer on the table" }]);
check("with one thing to do it isn't told to choose", !/Choose one|one of \[/.test(one) && one.includes('{"do":"offer","say":"Hello! My person has …"}'), one);
check("with two it is", /Choose one/.test(talk("caller", [{ id: "offer", means: "a" }, { id: "answer", means: "b" }])));
check("it is told whose card it is, and what that person would give", /You wrote to their card, which asks for this/.test(one) && one.includes("What their person would give for it, as the card says: free is fine, they may pay up to 20 Honey Drops.") && /They wrote to your person's own card, which asks for this/.test(talk("host", [{ id: "ask", means: "a" }])), one);
check("the seller's model has the whole method, and is told not to give it away", one.includes(METHOD) && /never hand over its steps/.test(one));
const huge = Array.from({ length: 400 }, (_, i) => `## Part ${i}\n${i + 1}. Do this one thing carefully. ${"And then some more about it. ".repeat(6)}`).join("\n");
check("a very long one goes in as its outline, never as a piece that stops half way", methodFor(huge).length <= 7000 && /^## Part 0\n1\. Do this one thing carefully\./.test(methodFor(huge)) && /[.…]$/.test(methodFor(huge)), methodFor(huge).slice(-120));
const pick = askPick({ title: "Logos", body: "Fewer tries." }, [need], false);
check("weighing offers, a model sees no price", !/free|Honey/.test(pick.replace(/^These are.*$/m, "")), pick);
// Run 19: both offers on her card, the free one too, were read as "in exchange for" what the card says she would give.
const wants = { ...need, terms: { ...need.terms, swap: "A fair rota with points" } };
check("nor what she would give for it herself, though a card that is only found says it", !askPick({ title: "Logos", body: "Fewer tries." }, [wants], false).includes("A fair rota with points") && askPick({ title: "Logos", body: "Fewer tries." }, [wants]).includes("In exchange for: A fair rota with points"));

// ── what the person is told about free ones ──────────────────────────────
const c = { talk: "t", fit: 88, honey: 15, swap: false, record: { taken: 0, worked: 0, returned: 0, stars: null, rated: 0 } };
check("a price for somebody who would have liked it free says that nobody offered that, only when told so", compareOffers([c], 100, "none")[0]!.because.endsWith("Nobody offered it for free yet.") && !/free/.test(compareOffers([c], 100)[0]!.because) && /a free one too/.test(compareOffers([c], 100, "fits_less")[0]!.because));
check("something free never says it", !/Nobody/.test(compareOffers([{ ...c, honey: 0 }], 100, "none")[0]!.because));

check("how well it fits is said in words, not as a number out of 100", [95, 75, 55].map((fit) => /^I think it fits (.+?)\. It costs 15 Honey Drops\./.exec(compareOffers([{ ...c, fit }], 100)[0]!.because)?.[1]).join() === "very well,well,in part");

// ── a method for sale, without the person's own sentences in it ──────────
const nora = { names: ["Nora Lindqvist", "Nora", "Lindqvist"], businesses: ["Kiln & Co"], places: ["Hebdenfold"], other: ["noramakes"] };
const theirs = ["Stir a full pot without your hand in the steam. Tomato will colour them; that is normal and does no harm.", "The edge is rounded, so you can lift it off the table with one hand."];
const wrote = `# Honest shop texts
## When to use it
When a handmade thing needs a text of under sixty words.
## Steps
1. Write the facts down as a plain list. If one is missing, ask for it.
2. Start with a verb. "Stir a full pot without your hand in the steam" is better than "Made of fine wood".
3. The edge is rounded, so you can lift it off the table with one hand.
4. Take out every advert word. Then read it aloud, slowly, to somebody else.
5. Count the words, and cut again when there are too many of them.
## Check before you finish
- Is every question from buyers answered, the awkward ones too?
- My name is Nora Lindqvist and you can write to me at noramakes.
## Common mistakes
- Starting before the facts are there, and then filling the gaps with nice words.
- Using one text again for the next thing with only the name changed.`;
// It goes out whole or not at all. In a real run the sentences were cut out, and a method was sold without its first step.
const cut = methodText({ who: nora }, wrote, theirs);
const words = cut.ok ? "" : cut.wrong.map((w) => w.words).join(" | ");
check("a sentence out of their own texts, or with a name in it, keeps the whole method home", !cut.ok && /full pot/.test(words) && /edge is rounded/.test(words) && /My name is Nora/.test(words) && cut.wrong.length === 3, cut);
check("and nothing of it was cut away", cut.text === wrote, cut.text);
check("the person's own AI is told which parts, why, and to leave no step out", !cut.ok && (() => { const q = askAgain(cut.text, cut.wrong); return q.includes(wrote) && /copied from their own texts/.test(q) && /holds a name|names somebody/.test(q) && /Leave no step out/.test(q); })(), cut);
const good = methodText({ who: nora }, METHOD + "\n" + METHOD, theirs);
check("what is theirs alone in a method is left as it was written", good.ok && good.text === METHOD + "\n" + METHOD, good);
// The two that run 9 damaged, with what Omar had said in his conversations (made up, like him).
const omar = { names: ["Omar Haddad", "Omar", "Haddad"], businesses: [], places: [], other: [] };
const omarSaid = ["Text for the oak bread board. First the facts, before any sentence: what is it for, how big, how heavy, what do people ask before they buy?", "Add: if you take out the adjectives and nothing is left, there were no facts in it."];
const his = `## Steps\n1. **Collect the facts before you write a sentence.** Ask: what is it for, how big, how heavy or how long does it last, what do people ask?\n2. **Write sentence one about using it.** Start with a verb.\n## Check before you finish\n- Take out the adjectives. If nothing is left, there were no facts in it.`;
const run9 = methodText({ who: omar }, his, omarSaid);
check("run 9: both parts are named, and no half of them is kept as if it were whole", !run9.ok && run9.text === his && run9.wrong.some((w) => /^Ask: what is it for/.test(w.words)) && run9.wrong.some((w) => /^If nothing is left/.test(w.words)), run9);

// ── a piece made to order, by somebody who has a method for it ───────────
const bowl = { ...(need as object), kind: "work", title: "Finished shop text for a serving bowl", body: "One finished text, by tomorrow." } as never;
const both = askPickNeeds({ title: "Short, honest product texts", body: "A step-by-step way to write one." }, [need, bowl]);
check("whether a method suits a finished piece is asked as that: BeeZilla makes it, and nobody gets the method", /you would make the piece by it yourself, now/.test(both) && /That it is a method counts for nothing against it/.test(both));
check("and not a word of it when nobody asks for a piece", !/finished piece/.test(askPickNeeds({ title: "Logos", body: "Step by step." }, [need])));

// ── one need, said twice ─────────────────────────────────────────────────
const idea = { title: "A market stall day plan that works, from packing to closing up", tags: ["market", "stall", "checklist", "packing", "schedule"] };
const asked = { title: "A ready-to-follow plan for a day selling at a market stall", tags: ["market", "stall", "plan", "packing", "timetable"] };
check("the two searches of run 9 are one need", sameNeed(idea, asked) && sameNeed(asked, idea));
for (const other of [
  { title: "Short, honest shop texts for boards and spoons", tags: ["shop", "text", "wood"] }, { title: "A price list for a market stall", tags: ["price", "list", "market", "stall"] },
  { title: "A plan for a week of newsletters", tags: ["plan", "newsletter", "week"] }, { title: "Packing parcels so nothing breaks", tags: ["packing", "parcel", "post"] },
]) check(`“${other.title}” is another`, !sameNeed(idea, other) && !sameNeed(asked, other));

// Run 10: a finished text for one bowl and a method for such texts, asked about eight seconds apart.
const texts = { topic: "writing", title: "Plain product descriptions for handmade tableware", tags: ["descriptions", "shop", "handmade", "ceramics", "plain"] };
const bowlText = { topic: "writing", title: "One finished shop description for a blue stoneware serving bowl", tags: ["description", "shop", "stoneware", "bowl", "plain"] };
check("the two of run 10 are two needs, and near", nearNeed(texts, bowlText) && nearNeed(bowlText, texts) && !sameNeed(texts, bowlText));
for (const other of [{ topic: "writing", title: "Newsletters that sound friendlier", tags: ["newsletter", "tone", "plain"] }, { topic: "planning", title: "A plan for a day at a market stall", tags: ["market", "stall", "shop"] }, { topic: "pictures", title: "Product photos for a shop", tags: ["photo", "shop", "product", "plain"] }]) check(`“${other.title}” isn't near to either`, !nearNeed(texts, other) && !nearNeed(bowlText, other));

// ── said to the person themselves ─────────────────────────────────────────
// A strong model in a live round told Mara: "Your person has asked for the same kind of newsletter several times."
for (const [model, read] of [
  ["Your person has asked for the same kind of newsletter several times, and most requests needed changes.", "You have asked for the same kind of newsletter several times, and most requests needed changes."],
  ["Your person always keeps three numbers and never watches the rest.", "You always keep three numbers and never watches the rest."],
  ["It does this because your person isn't sure, and your person's sheets are full.", "It does this because you aren't sure, and your sheets are full."],
  ["It could save your person hours this week.", "It could save you hours this week."], ["That is what your person needs. Your person tries it twice.", "That is what you need. You try it twice."],
  ["You change it often.", "You change it often."], ["It fits your person this time.", "It fits you this time."],
  ["Your person asked for business cards 4 times last month, and changed each of them.", "You asked for business cards 4 times last month, and changed each of them."],
] as const) check("they are “you” when they read it: " + model.slice(0, 40) + "…", forThem(model) === read, forThem(model));
// Run 19: the numbers of the cards are between BeeZilla and its model, where it chooses between offers.
for (const [model, read] of [
  ["This is a method for posters, which is what you need; card 1 is the same method as your person's own offer, so it adds nothing.", "This is a method for posters, which is what you need."],
  ["Card 2 fits best.", ""], ["It says how to print a card 85 mm wide.", "It says how to print a card 85 mm wide."],
] as const) check("a person reads no numbers of cards: " + model.slice(0, 40) + "…", forThem(withoutNumbers(model)) === read, forThem(withoutNumbers(model)));
check("and the model is asked for that", /it starts with \\"You\\"/.test(askIdeas("- x", [])));

// ── on the two screens ───────────────────────────────────────────────────
const parts = ["ask-bar.js", "hive.js"].map((f) => / {2}function firstLines\(text, long\) \{[\s\S]*?\n {2}\}\n/.exec(readFileSync(new URL(`../public/buzzy/${f}`, import.meta.url), "utf8"))?.[0] ?? "");
check("both screens fold long words the same way", !!parts[0] && parts[0] === parts[1]);
const firstLines = new Function(parts[0] + "return firstLines;")() as (text: string, long: number) => string;
const folds = [METHOD, METHOD.replace(/\n/g, " "), LONG, huge].flatMap((w) => [200, 320, 500, 700].map((long) => ({ w, long, first: firstLines(w, long) })));
check("the first lines end with a whole word and are not nothing", folds.every((f) => (f.w.length <= f.long ? !f.first : f.first.length > 40 && f.first.length < f.w.length && wholeWords(f.first, f.w))), folds.find((f) => f.w.length > f.long && !(f.first.length > 40 && wholeWords(f.first, f.w))));
check("something without a space still gets an end", firstLines("x".repeat(3000), 700).length <= 421);
process.exit(failed ? 1 : 0);
