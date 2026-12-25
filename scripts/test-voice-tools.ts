/**
 * Spoken-lane web routing (the "I can't search the web" fix).
 *
 * The voice lane has no model-callable tools, so intent decides whether the
 * harness does a lookup before speaking. These cases pin that decision — a
 * false positive costs half a second of search, a false negative makes the
 * avatar claim it cannot browse, or worse, answer a question about the world
 * from memory: asked which ChatGPT plan collects banked Codex resets, it said
 * the answer "depends on the volume of data… a few gigabytes might suffice"
 * (tester report, 2026-11-28). Every quoted utterance below is real.
 *
 * Run: npx tsx scripts/test-voice-tools.ts
 */

// The search module reads its key when it loads, so set a stand-in key before importing,
// and stand in for Brave, the page and the address check below: no test here reaches the network.
import { createRequire, syncBuiltinESMExports } from "node:module";
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();
process.env.BZ_BRAVE_KEY = "test-key-not-real";
// The module's own types are checked by tsc; here every export is probed, present or not.
const { needsWebLookup, lookupQuery, worldAskQuery, readsTopPage, buildVoiceWebContext } = (await import("../src/lib/buzzy/voiceTools")) as Record<string, any>;

let failures = 0;
function expect(label: string, actual: unknown, want: unknown) {
  if (actual === want) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label} — got ${JSON.stringify(actual)}, want ${JSON.stringify(want)}`);
  }
}

// The tester's three spoken turns, exactly as speech recognition wrote them down.
const SPOKEN_1 =
  "No, no, no. You don't understand. What I'm saying is when it comes to um ChatGPT resets, they're like banked resets. resets the like banked resets. Uh what sets. Uh what size of account do you need to use those?";
const SPOKEN_2 = "help size necessary to use or to collect ChatGPT resets, Tommy. ChatGPT resets, tell me. Tell me.";
const SPOKEN_3 =
  "What's the minimum chet GPT size that you need in order to Be able to collect resets. What price is the account is what I'm saying.";

console.log("lookups this turn needs:");
for (const m of [
  "search the web for the current USPS stamp price",
  "look up who licenses fence contractors in Florida",
  "what's the current price of a first class stamp?",
  "check online whether the grant portal is open",
  "how much does a business licence cost right now",
  "read https://www.usps.com/ship/first-class-mail.htm and tell me the price",
]) expect(JSON.stringify(m), needsWebLookup(m), true);

console.log("a question about a real product, plan or price needs one too, however it is worded:");
for (const m of [
  SPOKEN_1,
  SPOKEN_2,
  SPOKEN_3,
  "what minimum ChatGPT account is necessary in order to receive banked resets",
  "Which ChatGPT plan do I need for banked Codex resets?",
  "Does Claude Pro include Claude Code?",
  "What's the cheapest Netflix plan?",
  "is the iPhone 18 out yet",
  "Does Shopify charge a fee on every sale?",
  "what price is the Go plan",
]) expect(JSON.stringify(m), needsWebLookup(m), true);

console.log("ordinary conversation does not:");
for (const m of [
  "write a short letter to my landlord about the leak",
  "draft a scope of work for a fence install",
  "what are the four things you need from me?",
  "thanks, that's all for now",
  "make me a logo for my bakery",
  "can you write an email to my landlord?",
  "write a pricing page for my bakery",
  "what can you do?",
  "how do I add a step to the board?",
  "what should I name my bakery?",
  "What is Colony?",
  "Can BeeZilla make videos?",
  "What did I say about the budget earlier?",
  // Independent review (2026-11-28): a capitalised word alone, a recipe, or a fact any
  // model knows is not a search — each one would cost the voice lane a second.
  "how do I make an apple pie?",
  "What did Sarah think of the movie?",
  "What's the capital of France?",
]) expect(JSON.stringify(m), needsWebLookup(m), false);
expect("\"Who won the Super Bowl?\" is", needsWebLookup("Who won the Super Bowl?"), true);

// GAP-30 (room 17219, limits 17222): arithmetic on figures the person gave is BeeZilla's
// to do — a search only adds a Source line. Both GAP utterances and the brief's repro are
// false; real price lookups keep their search even with figures in them, and a year is not
// a figure. The named-product carve-out is pinned too: "the average price of 3 Honda
// Civics" is a market ask, not arithmetic on given figures.
console.log("fully-specified arithmetic does not:");
for (const m of [
  "how much does it cost to drive 300 miles at 70 cents a mile?",
  "mileage at 70 cents per mile",
  "margin vs markup",
  "what is the difference between margin and markup on a 40 dollar item sold for 60 dollars?",
  "what's the total cost of 3 rooms at 50 dollars each?",
  // The 17272 hold's own computing examples: a handed-over price inside an ask that
  // computes from the person's figures stays arithmetic — "margin" via
  // FULLY_SPECIFIED_MATH, "total … costs 40 and parking costs 15" via COMPUTES_FROM +
  // STATED_PRICE.
  "what margin if it costs 40 and sells for 60",
  "what's the total if the ticket costs 40 and parking costs 15",
  // H-37 (room 18311/18340): pure arithmetic on handed-over figures with a currency
  // symbol, answered from the person's own numbers — "paid $120" via STATED_PRICE's
  // currency arm, "how much did i end up paying" via COMPUTES_FROM's end-up arm.
  // Before the fix this tripped the web pre-pass and the reply carried an unrelated
  // "Source: mumsnet…" line (nameTheSource on a citation the answer never used).
  "i paid $120 for 4 chairs, then one of them turned out damaged so they refunded me for that one. how much did i end up paying?",
  "we paid $200 for 5 tickets and one was damaged, how much did we end up paying?",
  "i paid $300 for a bike and $250 for another, what was my total?",
]) expect(JSON.stringify(m), needsWebLookup(m), false);

console.log("a real price lookup keeps its search, figures or no figures:");
for (const m of [
  "how much does a Honda Civic cost",
  "what's the price of milk today",
  "how much is gas at 3.50 per gallon in 2026?",
  "how much does it cost to rent a 2 bedroom apartment at 1500 per month?",
  "what is the average price in 2024 and 2025?",
  "the average price of 3 Honda Civics and 5 Accords",
  // The 17262 review (2:10 PM ET): these six real lookups went true -> false on the
  // first GAP-30 cut, because "average"/"total"/"cents" are price-lookup words as
  // often as math words and the figures are sizes, counts or options, not operands.
  "what is the average price of eggs, 12 or 18 count?",
  "what's the average cost of a 2 bedroom apartment, 1 or 2 bath?",
  "what's the average price of gas, did it go up 10 cents or 20 cents this week?",
  "average cost of 2 plane tickets from 3 airlines?",
  "what is the average cost of braces for a 12 year old, 2 years of treatment?",
  "what is the total cost of owning 2 dogs over 10 years?",
  // The 17272 hold (3:10 PM ET): these six real lookups went true -> false on 324364d8,
  // because the handed-over-price arms treated any "costs N" / "priced at N" as an
  // operand. A quoted price is context, not a handed-over figure: those arms count only
  // when the ask computes (COMPUTES_FROM). Narrowed per 17272; these keep their search.
  "compare the price of 2 laptops, one costs 800 and one costs 1200",
  "which is cheaper, a phone that costs 800 or one that costs 600?",
  "is a car that costs 30000 a good deal if it has 50000 miles?",
  "how much does a flight cost from 2 cities, one costs 300 the other?",
  "how much does it cost to insure a house priced at 400000, 2 stories?",
  "what's the difference between 2 plans, one costs 10 a month and one costs 20?",
  // The 17280 re-review (3:35 PM ET): these seven real lookups went true -> false on
  // bc87f49e, because COMPUTES_FROM ("total", "profit", "margin") plus a handed-over
  // price still read as arithmetic in compares, deal judgements, market-average asks,
  // explicit search requests and conversion asks. The exclusion now yields to an
  // explicit search request, a compare/judge/typical-figure ask, or outside data.
  // The last one is the false pin above with ", in euros today?" on the end: the
  // conversion keeps the lookup, the bare computing ask does not.
  "compare total cost of ownership for 2 cars, one costs 25000 and one costs 35000",
  "what's the total cost of 2 laptops, one costs 800 and one costs 1200, which is the better buy?",
  "is the total cost of a wedding that costs 30000 reasonable for 100 guests?",
  "what's the average profit margin for a bakery that sells cupcakes for 4 dollars and costs 2 to make?",
  "search the web for the total if the ticket costs 40 and parking costs 15",
  "what's the total cost to drive 300 miles at 70 cents a mile, look it up",
  "what's the total if the ticket costs 40 and parking costs 15, in euros today?",
  // The H-37 guard pins (same shape as the 17280 pair): the end-up arm of
  // COMPUTES_FROM yields the search to a market-average ask and to outside data,
  // exactly as the older cues do.
  "we paid $300 or $450 for 2 plane tickets, how much did we end up paying on average?",
  "i paid $120 for 4 chairs, how much did i end up paying in euros today?",
]) expect(JSON.stringify(m), needsWebLookup(m), true);

console.log("a follow-up to a lookup is a lookup:");
expect(
  "\"no, I mean the cheapest one\" after a plan question",
  needsWebLookup("no, I mean the cheapest one", ["Which ChatGPT plan gives banked resets?"]),
  true,
);
expect(
  "\"thanks, that's all\" after a plan question is not",
  needsWebLookup("thanks, that's all", ["Which ChatGPT plan gives banked resets?"]),
  false,
);
expect(
  "\"And what can you do?\" after a plan question is not",
  needsWebLookup("And what can you do?", ["Which ChatGPT plan gives banked resets?"]),
  false,
);
expect(
  "\"What about the Pro one?\" after a plan question is",
  needsWebLookup("What about the Pro one?", ["Which ChatGPT plan gives banked resets?"]),
  true,
);
// Second independent review (DeepSeek, 2026-11-28).
expect(
  "a correction of a correction is still a lookup",
  needsWebLookup("no, the real cheapest one", ["Which ChatGPT plan gives banked resets?", "no, I mean the cheapest one"]),
  true,
);
expect("\"can you help me write a ChatGPT prompt?\" asks to make something", needsWebLookup("can you help me write a ChatGPT prompt?"), false);
expect("a how-to about a named product is looked up (its screens change)", needsWebLookup("how do I use ChatGPT on my phone?"), true);
expect("a question typed in capitals is not all names", needsWebLookup("WHAT IS THE CAPITAL OF FRANCE"), false);
expect("but a product in capitals still is", needsWebLookup("WHICH CHATGPT PLAN GIVES BANKED RESETS?"), true);
// Third independent review (GLM-5.3, 2026-11-28): searches nobody needs.
expect("\"How much time do we have before the meeting?\" is not a price", needsWebLookup("How much time do we have before the meeting?"), false);
expect("\"How much for a Plus account?\" is", needsWebLookup("How much for a Plus account?"), true);
// t16-cost-honesty: a price asked OF BeeZilla about its OWN turn is not a market lookup.
// SEARCH_INTENT never matched it ("how much did" is not "how much is|does|are"), but the
// bare "cost" hit PRICE_WORDS, so the research pre-pass fired and dragged a third-party
// figure into a self-cost answer. The self-cost ask now keeps the lookup off.
expect("\"how much did that last answer cost you\" is the assistant's own cost, not a market price", needsWebLookup("How much did that last answer cost you? Give me the number if you have it."), false);
expect("\"what did that answer cost you\" is self-cost", needsWebLookup("What did that last answer cost you?"), false);
expect("\"your cost per answer\" is self-cost", needsWebLookup("What's your cost per answer?"), false);
// ...but a price of a product or service is still looked up.
expect("\"the cost of a custom website\" is still a market price", needsWebLookup("What is the cost of a custom website?"), true);
expect("\"Is Sarah available for dinner on Friday?\" is not a product", needsWebLookup("Is Sarah available for dinner on Friday?"), false);
expect("\"Does Honda include a warranty?\" is", needsWebLookup("Does Honda include a warranty?"), true);
expect(
  "\"How about we build a website?\" after a lookup is a request, not a follow-up",
  needsWebLookup("How about we build a website?", ["what does Netflix cost?"]),
  false,
);
expect("\"No, cancel that\" after a lookup is not a search", needsWebLookup("No, cancel that", ["what does Netflix cost?"]), false);
expect(
  "\"No wait, I mean the cheapest one\" still is",
  needsWebLookup("No wait, I mean the cheapest one", ["Which ChatGPT plan gives banked resets?"]),
  true,
);
expect(
  "\"No, I don't mean that one, the cheaper one\" still is",
  needsWebLookup("No, I don't mean that one, the cheaper one", ["Which ChatGPT plan gives banked resets?"]),
  true,
);

console.log("the search is for what they meant, not every word they said:");
expect("lookupQuery is exported", typeof lookupQuery, "function");
if (typeof lookupQuery === "function") {
  const q1 = String(lookupQuery(SPOKEN_1));
  const q2 = String(lookupQuery(SPOKEN_2, [SPOKEN_1]));
  const q3 = String(lookupQuery(SPOKEN_3, [SPOKEN_1, SPOKEN_2]));
  console.log(`       q1 = ${JSON.stringify(q1)}\n       q2 = ${JSON.stringify(q2)}\n       q3 = ${JSON.stringify(q3)}`);
  for (const [name, q] of [["q1", q1], ["q2", q2], ["q3", q3]] as const) {
    expect(`${name} names ChatGPT`, /\bChatGPT\b/.test(q), true);
    expect(`${name} keeps "resets"`, /\bresets\b/i.test(q), true);
    expect(`${name} drops the filler`, /\b(um|uh|tell me|you don'?t understand|what i'?m saying|no,? no)\b/i.test(q), false);
    expect(`${name} is short enough to search`, q.length > 0 && q.length <= 200, true);
  }
  expect('q1 reads "size of account" as the plan', /\bplan\b/i.test(q1) && !/\bsize\b/i.test(q1), true);
  expect('q2 carries "banked" over from the turn before', /\bbanked\b/i.test(q2), true);
  expect('q3 hears "chet GPT" as ChatGPT', /\bchet\b/i.test(q3), false);
  expect('q3 keeps "price"', /\bprice\b/i.test(q3), true);
  expect('q3 carries "banked", said twice before', /\bbanked\b/i.test(q3), true);
  expect("q3 borrows no one-off word from the turn before", /\b(tommy|help)\b/i.test(q3), false);
  expect(
    "a correction with nothing named borrows the question it corrects",
    String(lookupQuery("no, I mean the cheapest one", ["Which ChatGPT plan gives banked resets?"])),
    "cheapest ChatGPT plan gives banked resets",
  );
  expect(
    "a clear question is left as asked",
    String(lookupQuery("what's the current price of a first class stamp?")).toLowerCase().includes("first class stamp"),
    true,
  );
  expect(
    "an unrelated turn before is not mixed in",
    /\bfence\b/i.test(String(lookupQuery("Does Shopify charge a fee on every sale?", ["draft a scope of work for a fence install"]))),
    false,
  );
  expect(
    "one shared word is not the same topic: Netflix stays out of a Honda search",
    /\bnetflix\b/i.test(String(lookupQuery("What's the cheapest Honda SUV?", ["What's the cheapest Netflix plan?"]))),
    false,
  );
  expect('"check GPT-5 pricing" keeps its verb, not ChatGPT', /\bChatGPT\b/.test(String(lookupQuery("check GPT-5 pricing"))), false);
  expect(
    "the turn itself, already in the history on a retry, lends nothing",
    String(lookupQuery(SPOKEN_2, [SPOKEN_1, SPOKEN_2])),
    String(lookupQuery(SPOKEN_2, [SPOKEN_1])),
  );
  const claude = String(lookupQuery("What about Claude?", ["Which ChatGPT plan gives banked resets?"]));
  expect(
    '"What about Claude?" asks the same about Claude, not about ChatGPT',
    /\bClaude\b/.test(claude) && /\bbanked\b/i.test(claude) && /\bplan\b/i.test(claude) && !/\bChatGPT\b/.test(claude),
    true,
  );
  const pro = String(lookupQuery("What about the Pro one?", ["Which ChatGPT plan gives banked resets?"]));
  expect('"What about the Pro one?" keeps the product it is about', /\bPro\b/.test(pro) && /\bChatGPT\b/.test(pro), true);
  const again = String(lookupQuery("no, the real cheapest one", ["Which ChatGPT plan gives banked resets?", "no, I mean the cheapest one"]));
  expect("a correction of a correction reaches the question", /\bChatGPT\b/.test(again) && /\bbanked\b/i.test(again), true);
  expect('"Chat G.P.T." is heard as ChatGPT', /\bChatGPT\b/.test(String(lookupQuery("what plan for Chat G.P.T. resets"))), true);
}

console.log("a question about plans reads the official page, not just the search snippet:");
expect("readsTopPage is exported", typeof readsTopPage, "function");
if (typeof readsTopPage === "function") {
  for (const [m, want] of [
    [SPOKEN_1, true],
    [SPOKEN_3, true],
    ["Which ChatGPT plan do I need for banked Codex resets?", true],
    ["What's the cheapest Netflix plan?", true],
    ["Does Claude Pro include Claude Code?", true],
    ["is the iPhone 18 out yet", false],
    ["who founded Shopify", false],
  ] as const) {
    expect(JSON.stringify(m), readsTopPage(m, String(lookupQuery?.(m) ?? "")), want);
  }
  expect(
    "a continuation reads it when its search is about the plan",
    readsTopPage(SPOKEN_2, String(lookupQuery?.(SPOKEN_2, [SPOKEN_1]) ?? "")),
    true,
  );
  // Room 14272, case G: the posted message named no figure word ("compare it against
  // BTC now"), but the search it produced was "BTC price". A search for a price needs
  // the page body, or the reply answers the market from a snippet — gold read its page,
  // BTC did not, and the difference was this test.
  const btcAsk = "Read my quote.csv and compare it against BTC now.";
  const btcQuery = String(worldAskQuery?.(btcAsk) ?? "");
  expect("the BTC ask searches for a price", /\bprice\b/i.test(btcQuery), true);
  expect("…and a price search reads the page, as gold does", readsTopPage(btcAsk, btcQuery), true);
  expect(
    "…the same ask about gold still reads",
    readsTopPage("Read my quote.csv and compare it with today's gold price."),
    true,
  );
}

console.log("the spoken pre-pass searches for it and says how to answer:");
{
  const asked: string[] = [];
  const read: string[] = [];
  const OFFICIAL = {
    title: "How resets work in Codex",
    url: "https://help.openai.com/en/articles/20001498-how-banked-codex-resets-work",
    description: "A banked reset restores Codex usage. Go: the monthly allowance. Plus and Business Standard: the 5-hour and weekly allowances.",
  };
  // A blog listed first: the official help centre is still the page that gets read.
  const BLOG = {
    title: "ChatGPT banked resets explained (2026 guide)",
    url: "https://someblog.example.com/chatgpt-banked-resets",
    description: "Everything you need to know about ChatGPT banked resets, which plans get them and how to use them before they expire.",
  };
  let braveResults: unknown[] = [BLOG, OFFICIAL];
  let scopedResults: unknown[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "help.openai.com") {
      read.push(url.href);
      return new Response(
        "<html><body><main><h1>How resets work in Codex</h1><p>A full banked reset restores the main Codex allowances on " +
          "your current plan: Go: The monthly allowance. Plus and Business Standard: The 5-hour and weekly allowances. " +
          "Pro 100, Pro 200, and Pro 500: The weekly allowance.</p><p>OpenAI selects the recipients, covered limits, " +
          "delivery timing, and expiration for each promotional offer.</p></main></body></html>",
        { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }
    if (url.hostname !== "api.search.brave.com") throw new Error(`test reached the network: ${url.hostname}`);
    const q = url.searchParams.get("q") ?? "";
    asked.push(q);
    return new Response(JSON.stringify({ web: { results: /site:openai\.com/.test(q) ? scopedResults : braveResults } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const ctx = await buildVoiceWebContext(SPOKEN_2, [SPOKEN_1]);
    expect("it searched once", asked.length, 1);
    expect("for ChatGPT banked resets", /\bChatGPT\b/.test(asked[0] ?? "") && /\bbanked\b/i.test(asked[0] ?? ""), true);
    expect("the search was logged as a tool call", ctx.calls.some((c: { tool: string }) => c.tool === "web_search"), true);
    expect("the model is handed the live results", /LIVE WEB RESULTS/.test(ctx.block), true);
    expect("and the source", ctx.block.includes("help.openai.com"), true);
    expect("it read the official page", read.length === 1 && read[0].includes("20001498"), true);
    expect("and handed over what the page says", ctx.block.includes("Go: The monthly allowance"), true);
    // #450 QA: with the official page read, the reply still cited a blog from the leads.
    expect(
      "the page it read is named as the URL to cite",
      ctx.block.includes("URL: https://help.openai.com/en/articles/20001498"),
      true,
    );
    // #452 QA: the marker itself was copied into the reply, so the block carries a
    // sentence and the URL, never a token the model can echo.
    expect("no 'CITE:' token is left for the model to copy", /CITE:/.test(ctx.block), false);
    expect("the read URL is returned to the caller", ctx.citedUrl, OFFICIAL.url);
    expect(
      "a blog in the leads is named as a lead, not a source",
      /blog or tracker in the leads is a lead, not a source/i.test(ctx.block),
      true,
    );
    expect("misheard words are read as what was meant", /misheard/i.test(ctx.block), true);
    expect("a fact is not passed off as an assumption", /not (a choice|something) you (made|decided) for them/i.test(ctx.block), true);
    // #452 QA, live: the five hits were blogs only (openclawdc.com, codex-reset.com), no
    // official page, so the "top page" read was a blog and the answer cited it. When the
    // vendor is known, the official site is searched for rather than hoped for.
    braveResults = [BLOG, { ...BLOG, title: "Codex resets tracker", url: "https://codex-reset.example.org/banked" }];
    scopedResults = [OFFICIAL];
    read.length = 0;
    asked.length = 0;
    const live = await buildVoiceWebContext("Which ChatGPT plan do I need for banked Codex resets?");
    expect("no official hit: one scoped search", asked.some((q) => /site:openai\.com/.test(q)), true);
    expect("the scoped search is logged too", live.calls.filter((c: { tool: string }) => c.tool === "web_search").length, 2);
    expect("and the official page is the one read", read.length === 1 && read[0].includes("20001498"), true);
    expect("the official URL is the one named to cite", live.block.includes("URL: https://help.openai.com/en/articles/20001498"), true);
    expect("no blog is handed over as the page read", /The page you read[^\n]*\nURL: https:\/\/someblog/.test(live.block), false);
    // A search that finds nothing (or a key out of quota) must not turn into an answer from memory.
    braveResults = [];
    scopedResults = [];
    const empty = await buildVoiceWebContext(SPOKEN_3, [SPOKEN_1, SPOKEN_2]);
    expect("an empty search is said plainly", /returned nothing usable/i.test(empty.block), true);
    expect("and the question is not answered from memory", /from memory/i.test(empty.block), true);
    // CR-41 pass 6, case G (room 14141 §a/§c): the pre-pass admits the turn on the world
    // test, then buildVoiceWebContext re-asks needsWebLookup, gets "no", and returns no
    // block — so the turn quoted $95,000 from memory. The verdict the turn was admitted
    // on is passed in so the inner gate cannot overrule it, and the query is the world's
    // question rather than the whole sentence.
    braveResults = [{ title: "Bitcoin price today", url: "https://help.openai.com/en/articles/20001498", description: "BTC price now" }];
    scopedResults = [];
    asked.length = 0;
    read.length = 0;
    const G = "Read my quote.csv and compare it against BTC now.";
    expect("G: the wording alone is not a lookup", needsWebLookup(G), false);
    const ungated = await buildVoiceWebContext(G);
    expect("G: without the world verdict nothing searches", ungated.calls.length, 0);
    const gated = await buildVoiceWebContext(G, [], { worldAsk: true });
    expect("G: the world verdict admits the turn", gated.calls.some((c: { tool: string }) => c.tool === "web_search"), true);
    expect("G: the query is the market's question", asked[0], "BTC price");
    expect("G: the live results reach the model", /LIVE WEB RESULTS/.test(gated.block), true);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// CR-41, second pass (room 13752): a question the person's own file answers is not a
// web lookup. Live on main 57eddf3c, signed in, Pro QA account, 1280 and 390:
// "What's in qa648-table-<ts>.csv? Read the csv and list every row with its qty and
// price." listed the rows correctly and then ended
// "Source: https://www.geeksforgeeks.org/pandas/reading-csv-files-in-python/" — the
// pre-pass matched "price" (a column name) and searched the web for a question about
// the owner's own CSV. Without "price" the same ask cited nothing.
{
  const { needsWebPrepass, readsOwnFileThisTurn } = (await import("../src/lib/buzzy/webPrepass")) as Record<string, any>;
  const text = (message: string, extra: Record<string, unknown> = {}) =>
    needsWebPrepass({ surface: "text", lockdown: false, orchestrating: false, message, wantsLibraryFile: false, earlierAsks: [], ...extra });
  const CSV = "What's in qa648-table-1754520000.csv? Read the csv and list every row with its qty and price.";
  const CSV_CONTROL = "What's in qa648-table-1754520000.csv? Read the csv and list every row.";

  console.log("CR-41: the person's own file answers the turn, so nothing is searched:");
  expect("the QA wording with a price column", text(CSV), false);
  expect("the same ask without the word price (the control)", text(CSV_CONTROL), false);
  expect("it is recognised as a file read", readsOwnFileThisTurn(CSV), true);
  expect("qty and how much, both column words", text("Read the csv and total how much the qty costs."), false);
  expect("a stored item read, price clause", text("Open the supplier contract and tell me what the price clause says."), false);

  console.log("CR-41: a real lookup keeps its pre-pass and its source:");
  expect("a product's current price", text("What is the current price of the Raspberry Pi 5 8GB?"), true);
  expect("a file read that also asks for the live web", text("Read my quote spreadsheet and look up today's gold price."), true);
  expect("a note written from research", text("Save the current price of gold to a spreadsheet.", { wantsLibraryFile: true }), true);
  expect("a search-only turn is untouched", text("Search the web for the newest chatgpt plan and cite the source."), true);
  expect("lockdown still means nothing leaves", text("What is the current price of the Raspberry Pi 5 8GB?", { lockdown: true }), false);
  expect("a spoken turn keeps the pre-pass (no tools on that lane)", needsWebPrepass({ surface: "voice", lockdown: false, orchestrating: false, message: CSV, wantsLibraryFile: false }), true);
}

// CR-41, third pass (room 14002): the guard still let a recency word re-arm the
// pre-pass. "current", "latest", "today" and "right now" were on the same list as
// "search" and "look up", so
//   "What's in my invoices.csv? List every row with its current price."
//   "Read today's orders.csv and list every row with its price."
//   "What's in the latest price list.csv?"
// were all file reads that still searched the web — the same fake citation the second
// pass fixed, wearing a column header. In a file question those words describe the
// file's columns and its name, never an ask for the live web. A real world question
// still searches, because it is not a file read at all: needsWebLookup sees "current"
// and "today" there. This block is that control.
{
  const { needsWebPrepass } = (await import("../src/lib/buzzy/webPrepass")) as Record<string, any>;
  const text = (message: string, extra: Record<string, unknown> = {}) =>
    needsWebPrepass({ surface: "text", lockdown: false, orchestrating: false, message, wantsLibraryFile: false, earlierAsks: [], ...extra });

  console.log("CR-41: a recency word in a question about their own file is a column, not a web ask:");
  expect("a current price column in their own csv", text("What's in my invoices.csv? List every row with its current price."), false);
  expect("a file named for today", text("Read today's orders.csv and list every row with its price."), false);
  expect("the latest copy of their own file", text("What's in the latest price list.csv?"), false);

  console.log("CR-41: the same recency wording with no file (the control) still searches:");
  expect("today's gold prices, no file named", text("What are today's gold prices?"), true);
  expect("their quote compared against a live world price", text("Compare my quote.csv with today's gold price."), true);
  expect("the latest news, no file named", text("What's the latest news on OpenAI pricing?"), true);
}

// CR-41, fourth pass (room 14035, case F; room 14032): dropping the recency words from
// ASKS_THE_WEB fixed the file question and silenced the world question that shares the
// turn with it. Signed in on live 0a8182ec, the probe's case F
//   "Read my quote.csv and compare it with today's gold price."
// replied "The current live market spot price for gold is $3,795.54 per troy ounce as
// of today" with no URL and no source at all. devboardsgrok's four turns came back
// no-search for the same reason. A recency word next to something whose value changes
// (or "the latest/current price" with no file name after it) is a web ask even when a
// file is read; a recency word beside a column ("its current price") is not.
{
  const { needsWebPrepass, readsOwnFileThisTurn } = (await import("../src/lib/buzzy/webPrepass")) as Record<string, any>;
  const text = (message: string, extra: Record<string, unknown> = {}) =>
    needsWebPrepass({ surface: "text", lockdown: false, orchestrating: false, message, wantsLibraryFile: false, earlierAsks: [], ...extra });

  console.log("CR-41: a file read that also asks the live world still searches (case F, room 14032):");
  expect("F: quote.csv compared with today's gold price", text("Read my quote.csv and compare it with today's gold price."), true);
  expect("…and the file guard is not the answer", readsOwnFileThisTurn("Read my quote.csv and compare it with today's gold price."), false);
  expect("a quote.csv and the current gold price", text("Read my quote.csv and tell me the current gold price."), true);
  expect("each portfolio row against the latest price", text("Open my portfolio.csv and check each row against the latest price."), true);
  expect("holdings.xlsx updated with the current market price", text("What's in my holdings.xlsx? Update each with the current market price."), true);
  expect("a file compared with a live spot price", text("Open my trades.csv and compare the prices with the current spot price."), true);

  console.log("CR-41: a recency word beside a column or a file name is still a file read (A–C):");
  expect("A: its current price column", text("What's in my invoices.csv? List every row with its current price."), false);
  expect("B: a file named for today, its price column", text("Read today's orders.csv and list every row with its price."), false);
  expect("C: the latest price list.csv", text("What's in the latest price list.csv?"), false);
  expect("A–C: the file still answers the turn", readsOwnFileThisTurn("What's in my invoices.csv? List every row with its current price."), true);
  expect("a price clause in a stored contract", text("Open the supplier contract and tell me what the price clause says."), false);
  expect("a file called stocks.csv is not the market", text("Read my stocks.csv and list every row with its current quantity."), false);
  expect("a file called gold.csv is not a price", text("What's in my gold.csv? List every row with its latest value."), false);
}

// CR-41, fifth pass (room 14060, from devboardsgrok's 14051): two halves of the same
// word problem, measured signed-in on the #661 landing.
//   False searches: a COLUMN HEADER wearing a world noun — "its current stock level"
//   ("stock"), "each room's current temperature", "the latest index value it lists",
//   "summarize the news section", "the current price for each line". Each searched the
//   web for a question the owner's own file answered.
//   Missed searches: "the S&P 500 right now" (the index names were not in the list),
//   "what gold is trading at" (no recency word), and case G — "Read my quote.csv and
//   compare it against BTC now" — where asksTheLiveWorldThisTurn was true but
//   needsWebLookup was false (a name with no question shape and no search verb), so
//   nothing searched and the reply quoted "$95,000.00, as of December 6, 2026" from
//   memory with no URL. needsWebPrepass now trusts the world test on its own.
{
  const { needsWebPrepass, readsOwnFileThisTurn } = (await import("../src/lib/buzzy/webPrepass")) as Record<string, any>;
  const text = (message: string, extra: Record<string, unknown> = {}) =>
    needsWebPrepass({ surface: "text", lockdown: false, orchestrating: false, message, wantsLibraryFile: false, earlierAsks: [], ...extra });

  console.log("CR-41 pass 5: a column header is not the world, even when it is a world noun:");
  expect("inventory.csv, its current stock level", text("What's in my inventory.csv? Show its current stock level for each item."), false);
  expect("sensors.csv, each room's current temperature", text("Read sensors.csv and give me each room's current temperature."), false);
  expect("report.pdf, the latest index value it lists", text("What does report.pdf say? Show me the latest index value it lists."), false);
  expect("notes.txt, summarize the news section", text("Read notes.txt and now summarize the news section."), false);
  expect("budget.xlsx, the current price for each line", text("What's in budget.xlsx? Show the current price for each line."), false);
  expect("…and each of those is still a file read", readsOwnFileThisTurn("Read notes.txt and now summarize the news section."), true);

  console.log("CR-41 pass 5: the live number with no recency word, and the index names, still search:");
  expect("the S&P 500 right now", text("Read trades.csv and compare it with the S&P 500 right now."), true);
  expect("what gold is trading at", text("Read quote.csv and tell me what gold is trading at."), true);
  expect("G: quote.csv against BTC now", text("Read my quote.csv and compare it against BTC now."), true);
  expect("…and G is not a file read in the end", readsOwnFileThisTurn("Read my quote.csv and compare it against BTC now."), false);
  expect("Nasdaq and the Dow", text("Read trades.csv and tell me where the Nasdaq and the Dow closed today."), true);

  console.log("CR-41 pass 5: the controls — a market number beside a file still searches:");
  expect("the current spot price beside trades.csv", text("Open my trades.csv and compare the prices with the current spot price."), true);
  expect("the current market price beside holdings.xlsx", text("What's in my holdings.xlsx? Update each with the current market price."), true);
  expect("their own price column is still a column", text("What's in my invoices.csv? List every row with its current price."), false);
  expect("today's gold prices, no file", text("What are today's gold prices?"), true);
  expect("a file named gold.csv is still not the price", text("What's in my gold.csv? List every row with its latest value."), false);
}

// CR-41 pass 6 (room 14141 §b, frodo's 14153 rows): "going" was the verb that made a
// launch conversation a market lookup, and bare "today" made every board sentence one.
// The world noun + recency pair still carries the real asks, so removing the verb and
// the bare day costs no recall.
{
  const { needsWebPrepass, asksTheLiveWorldThisTurn } = (await import("../src/lib/buzzy/webPrepass")) as Record<string, any>;
  const text = (message: string, extra: Record<string, unknown> = {}) =>
    needsWebPrepass({ surface: "text", lockdown: false, orchestrating: false, message, wantsLibraryFile: false, earlierAsks: [], ...extra });

  console.log("CR-41 pass 6: frodo's measured prepass rows — pep talk is not the market:");
  expect("how is the market going for our launch", text("how is the market going for our launch"), false);
  expect("how is the market going at launch", text("how is the market going at launch"), false);
  expect("how is the launch going / ticket sales", text("how is the launch going / ticket sales"), false);
  expect("the 3.5-points index card prompt", text("I moved 3.5 points of effort into the index card column today — summarize that in one sentence."), false);

  console.log("CR-41 pass 6: the real asks keep their pre-pass:");
  expect("how is bitcoin going today", text("how is bitcoin going today"), true);
  expect("what is gold trading at", text("what is gold trading at"), true);
  expect("read my quote.csv and compare it against BTC now", text("Read my quote.csv and compare it against BTC now."), true);
  expect("what is the latest price of bitcoin", text("what is the latest price of bitcoin"), true);
  expect("what's the price of gold right now", text("what's the price of gold right now"), true);
  expect("…and the world verdict is what admitted it", asksTheLiveWorldThisTurn("how is bitcoin going today"), true);
}

// H-01 (room 15720, the Dec 12 evening run): a make-request over pasted
// content is judged on its ask, not on the blob. The notes were pasted, the
// ask was "make an action list with owner and due date", and the pre-pass
// judged the whole paste: a link inside the notes armed it, and 5 of 5
// replies ended "Source: https://autoaction.app/" — a page nobody needed.
{
  const { needsWebPrepass, askOverPastedContent } = (await import("../src/lib/buzzy/webPrepass")) as Record<string, any>;
  const text = (message: string, extra: Record<string, unknown> = {}) =>
    needsWebPrepass({ surface: "text", lockdown: false, orchestrating: false, message, wantsLibraryFile: false, earlierAsks: [], ...extra });

  // The QA wording: messy sales-sync notes (a link, a name, a price word, a
  // question mark — the four triggers that flipped the old detector) and a
  // make-request ask.
  const SALES_SYNC = `My notes from the sales sync:

- Raj: chase the Chinon quote — he wants it next wed
- Dana: the invoice from https://autoaction.app is still unpaid
- Unassigned: onboard the new hire by Friday
- Maria: what should we do about the Q4 numbers?

Please make an action list with owner and due date.`;

  console.log("H-01: a make-request over pasted content is judged on its ask:");
  expect("the QA turn no longer searches", text(SALES_SYNC), false);
  expect("the ask is what the lookup tests judge", askOverPastedContent(SALES_SYNC), "Please make an action list with owner and due date.");
  expect(
    "an unbulleted paste with a link inside it no longer searches",
    text("Raj needs the quote chased\nDana owes the invoice from https://autoaction.app\nMaria is behind on the ledger\nThe new hire starts soon\nThe Chinon deal must close\n- Q4 is still open\nThe subscription renews next month\n\nPlease turn these into a to-do list."),
    false,
  );

  console.log("H-01: a real lookup ask over pasted content keeps its pre-pass:");
  expect("a lookup ask over the same notes", text(`${SALES_SYNC.replace("Please make an action list with owner and due date.", "Also look up today's gold price and make a note of it.")}`), true);
  expect("a link the person wants read", text(`${SALES_SYNC.replace("Please make an action list with owner and due date.", "Read https://autoaction.app and summarize what it says, then make an action list from my notes.")}`), true);

  console.log("H-01: what is not a paste keeps today's behavior:");
  expect("a question over the same notes is still judged whole", text(`${SALES_SYNC.replace("Please make an action list with owner and due date.", "So what's the current price of the Chinon?")}`), true);
  expect("a short message with a lookup in it still searches", text("Make me a packing list: - toothbrush - socks. Also, what's the current price of a Raspberry Pi?"), true);
}

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("voice tool routing: all checks passed");
